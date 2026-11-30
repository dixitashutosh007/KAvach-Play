/**
 * Shop product images: Firebase Storage access for /api/admin/shop/product-image.
 * Uses the project's existing bucket (firebase-applet-config.json `storageBucket`, the same one
 * lib/firebase.ts exposes as `storage`) through the Admin SDK.
 */
import { ensureAdminApp, resolveFirestoreDatabaseId } from "./server-db.ts";
import firebaseConfig from "../firebase-applet-config.json" with { type: "json" };

export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
export const PRODUCT_IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

type FileLike = { save: (data: Buffer, opts: any) => Promise<unknown> };
export type ProductImageUploader = { bucket: { file: (path: string) => FileLike }; downloadUrl: (file: any) => Promise<string> };

let testUploader: ProductImageUploader | null = null;
/** Tests only: replace the Storage bucket (no network). */
export function setProductImageUploaderForTesting(u: ProductImageUploader | null) {
  if (process.env.NODE_ENV === "production") return;
  testUploader = u;
}

export async function productImageUploader(): Promise<ProductImageUploader> {
  if (testUploader) return testUploader;
  const { getStorage, getDownloadURL } = await import("firebase-admin/storage");
  const bucket = getStorage(ensureAdminApp()).bucket(process.env.FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket);
  return { bucket: bucket as unknown as ProductImageUploader["bucket"], downloadUrl: (file) => getDownloadURL(file) };
}

/** Magic-number check so a renamed file can't pass as an image. */
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

/**
 * Folder for this environment's images. Staging and production share one Firebase project, so
 * one bucket: objects go under the Firestore database id (merchandise/<databaseId>/...), keeping
 * staging uploads apart from production's.
 */
export function productImageFolder(): string {
  let dbId = "";
  try {
    dbId = resolveFirestoreDatabaseId();
  } catch {
    dbId = "";
  }
  const safe = String(dbId || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return `merchandise/${safe || "default"}`;
}

/** Turns a Storage failure into a message an admin can act on (no internal details). */
export function describeProductImageUploadError(err: any): { status: number; error: string; code: string } {
  const code = Number(err?.code ?? err?.status ?? err?.response?.status);
  const text = String(err?.message || "");
  if (code === 404 || /bucket does not exist|notFound|No such object|Not Found/i.test(text)) {
    return {
      status: 503,
      code: "STORAGE_NOT_SET_UP",
      error: "Image storage isn't set up for this Firebase project yet. A Super Admin needs to enable Storage (Firebase console → Storage → Get started). Products can be saved without an image meanwhile.",
    };
  }
  if (code === 401 || code === 403 || /permission|forbidden|does not have storage/i.test(text)) {
    return {
      status: 503,
      code: "STORAGE_PERMISSION",
      error: "The server isn't allowed to save images to Firebase Storage. Check the service account's Storage access.",
    };
  }
  return { status: 502, code: "STORAGE_UPLOAD_FAILED", error: "The image could not be uploaded. Try again." };
}
