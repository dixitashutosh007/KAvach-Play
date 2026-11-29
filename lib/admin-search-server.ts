import { FieldPath } from "firebase-admin/firestore";
import type { AdminSearchDataset, AdminSearchRoleContext } from "./admin-search.ts";

// Projected (select) scans return a few small fields per document, so large pages are cheap and
// cut sequential round trips (each page waits for the previous cursor).
const PRODUCTION_PAGE_SIZE = 2000;
const CACHE_TTL_MS = 30_000;
/**
 * A dataset older than CACHE_TTL_MS but younger than this is still answered from memory while
 * ONE background reload refreshes it (stale-while-revalidate). Search results can therefore lag
 * the database by up to this long; result links always open the live record.
 */
const CACHE_MAX_STALE_MS = 5 * 60_000;

let testingPageSizeOverride: number | null = null;

interface CacheEntry {
  dataset: AdminSearchDataset;
  expiresAt: number;
  staleUntil: number;
}

const datasetCache = new Map<string, CacheEntry>();
const inFlightLoads = new Map<string, Promise<AdminSearchDataset>>();

/**
 * Test-only override for cursor page size (disabled in production).
 */
export function setSearchPageSizeForTesting(size: number | null) {
  if (process.env.NODE_ENV === "production") return;
  testingPageSizeOverride = size;
}

export function clearAdminSearchCacheForTesting() {
  datasetCache.clear();
  inFlightLoads.clear();
}

export function getEffectiveSearchPageSize(): number {
  if (process.env.NODE_ENV !== "production" && testingPageSizeOverride && testingPageSizeOverride > 0) {
    return testingPageSizeOverride;
  }
  return PRODUCTION_PAGE_SIZE;
}

export function getRoleCacheKey(roles: AdminSearchRoleContext): string {
  if (roles.isSuperAdmin) return "super";
  if (roles.isClubAdmin && roles.isFinanceAdmin) return "club_finance";
  if (roles.isClubAdmin) return "club";
  if (roles.isFinanceAdmin) return "finance";
  return "none";
}

/**
 * Role-scoped short-TTL dataset cache with in-flight promise deduplication.
 * Ensures Club Admin, Finance Admin, and Super Admin never share cached projections.
 */
export async function getOrLoadRoleScopedDataset(
  roles: AdminSearchRoleContext,
  loader: () => Promise<AdminSearchDataset>,
  bypassCache = false,
): Promise<{ dataset: AdminSearchDataset; cacheHit: boolean; stale?: boolean }> {
  const key = getRoleCacheKey(roles);
  const now = Date.now();

  if (!bypassCache) {
    const cached = datasetCache.get(key);
    if (cached && cached.expiresAt > now) {
      return { dataset: cached.dataset, cacheHit: true };
    }
    if (cached && cached.staleUntil > now) {
      // Stale-while-revalidate: answer now, refresh once in the background.
      if (!inFlightLoads.has(key)) startLoad(key, loader).catch(() => {});
      return { dataset: cached.dataset, cacheHit: true, stale: true };
    }

    const pending = inFlightLoads.get(key);
    if (pending) {
      const dataset = await pending;
      return { dataset, cacheHit: true };
    }
  }

  const dataset = await startLoad(key, loader);
  return { dataset, cacheHit: false };
}

function startLoad(key: string, loader: () => Promise<AdminSearchDataset>): Promise<AdminSearchDataset> {
  const loadPromise = loader()
    .then((dataset) => {
      const at = Date.now();
      datasetCache.set(key, { dataset, expiresAt: at + CACHE_TTL_MS, staleUntil: at + CACHE_MAX_STALE_MS });
      inFlightLoads.delete(key);
      return dataset;
    })
    .catch((err) => {
      inFlightLoads.delete(key);
      throw err;
    });

  inFlightLoads.set(key, loadPromise);
  return loadPromise;
}

/**
 * Cursor-paginated Firestore scan with `.select()` projection.
 * Reads all pages via `startAfter(lastDoc)` so records beyond a single batch
 * limit are never silently dropped, and guards against cursor stagnation or
 * duplicate document paths.
 */
export async function fetchAllProjected(
  baseQuery: FirebaseFirestore.Query,
  options?: {
    orderByDocId?: boolean;
    extra?: (doc: FirebaseFirestore.QueryDocumentSnapshot) => Record<string, unknown>;
    pageSize?: number;
  },
): Promise<Array<Record<string, unknown> & { id: string }>> {
  const pageSize = options?.pageSize ?? getEffectiveSearchPageSize();
  const extra = options?.extra;
  const orderedQuery =
    options?.orderByDocId && typeof baseQuery.orderBy === "function"
      ? baseQuery.orderBy(FieldPath.documentId())
      : baseQuery;

  const results: Array<Record<string, unknown> & { id: string }> = [];
  const seenPaths = new Set<string>();
  let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
  let lastDocPath: string | null = null;

  while (true) {
    let pageQuery = orderedQuery.limit(pageSize);
    if (lastDoc && typeof pageQuery.startAfter === "function") {
      pageQuery = pageQuery.startAfter(lastDoc);
    }
    const snap = await pageQuery.get();
    if (!snap || snap.empty || snap.docs.length === 0) break;

    const tailDoc = snap.docs[snap.docs.length - 1];
    const tailPath = tailDoc.ref?.path || tailDoc.id;
    if (lastDocPath && tailPath === lastDocPath) {
      throw new Error(`Cursor stagnation detected while scanning Firestore (${tailPath}).`);
    }

    for (const doc of snap.docs) {
      const docPath = doc.ref?.path || doc.id;
      if (seenPaths.has(docPath)) continue;
      seenPaths.add(docPath);
      results.push({
        id: doc.id,
        ...doc.data(),
        ...(extra ? extra(doc) : {}),
      });
    }

    if (snap.docs.length < pageSize) break;
    lastDoc = tailDoc;
    lastDocPath = tailPath;
  }

  return results;
}

/**
 * Match-payment rows that are real fee records. Every match holds one payment row per eligible
 * player; most are "Not Playing" availability placeholders (no fee, no money). Scanning those
 * made Super / Finance Admin search read players x matches documents per cache miss (the 5-10 s
 * latency). Only these statuses are searched as Finance & Dues results.
 */
export const SEARCHABLE_PAYMENT_STATUSES = ["Paid", "Unpaid", "Waived", "Failed"] as const;

/** Parallel per-match queries in flight at once. */
const PAYMENT_QUERY_CONCURRENCY = 25;

/**
 * Real fee rows only, read match by match: `matches/{id}/payments where status in [...]` is served
 * by Firestore's automatic single-field index, so (unlike a collection-group query) it needs no
 * custom index deployment. Reads = fee rows (+1 per match whose query returns nothing).
 */
export async function fetchSearchablePayments(
  db: FirebaseFirestore.Firestore,
  fields: readonly string[],
  /** Ids of the matches to read, normally from the search dataset's own matches load (no extra reads). */
  matchIdsSource: readonly string[] | Promise<readonly string[]>,
): Promise<Array<Record<string, unknown> & { id: string }>> {
  const matchIds = await matchIdsSource;
  const out: Array<Record<string, unknown> & { id: string }> = [];
  for (let i = 0; i < matchIds.length; i += PAYMENT_QUERY_CONCURRENCY) {
    const chunk = matchIds.slice(i, i + PAYMENT_QUERY_CONCURRENCY);
    const pages = await Promise.all(
      chunk.map((matchId) =>
        fetchAllProjected(
          db.collection("matches").doc(matchId).collection("payments")
            .where("status", "in", [...SEARCHABLE_PAYMENT_STATUSES])
            .select(...fields),
          { extra: () => ({ matchId }) },
        ),
      ),
    );
    for (const rows of pages) out.push(...rows);
  }
  return out;
}
