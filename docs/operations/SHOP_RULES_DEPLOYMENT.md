# Shop redesign: Firestore rules deployment (staging only)

**Status:** procedure only. Nothing has been deployed. Production rules must not change until the
Shop redesign code is released to production with owner approval.

## Why this needs care

`firebase.json` maps **both** databases of project `gen-lang-client-0004191483` to the same
`firestore.rules`:

| Database | Used by |
|---|---|
| `ai-studio-cae01507-23c3-4ee4-92c8-848c4cf7d412` | **Production** (`main`, play.kavachcricket.com) |
| `kavach-play-db-ext` | **Staging** (`mig-mov`, `amplify.yml` sets it for `AWS_BRANCH=mig-mov`) |

The new rules make `merchOrders` server-write-only (no client create / delete, no client
payment / fulfilment / price changes). Production (`main`, e.g. `f573972`) still calls
`updateMerchOrder` / `deleteMerchOrder` from the browser, so the new rules on the production
database would break production Shop order management immediately.

## Which command deploys where (firebase-tools 15.18.0)

Verified against the CLI's own resolver (`node_modules/firebase-tools/lib/firestore/fsConfig.js`
`getFirestoreConfig`) with this repository's `firebase.json`, offline:

| Command | Databases deployed |
|---|---|
| `firebase deploy` | production **and** staging |
| `firebase deploy --only firestore` | production **and** staging |
| `firebase deploy --only firestore:rules` | production **and** staging ⚠️ |
| `firebase deploy --only firestore:kavach-play-db-ext,firestore:rules` | production **and** staging ⚠️ |
| `firebase deploy --only firestore:kavach-play-db-ext` | **staging only** ✅ |

`firestore:rules` is treated as "rules for every database", and adding it to a list re-enables all
databases. The staging entry in `firebase.json` has rules and no indexes file, so the staging-only
command deploys rules only.

This document is the authoritative procedure for Firestore rules deployments in this repository.
`docs/qa/PHASE_1_PRODUCTION_MIGRATION_PLAN.md`, `docs/secrets-migration.md` and `cloud.md` point
here. The first two previously gave `firebase deploy --only firestore:rules`, which deploys to
production too (corrected 2026-11-30).

## Staging procedure

1. Check out the exact commit being tested on staging (`git rev-parse HEAD` = the Amplify
   `mig-mov` build).
2. Confirm the CLI and project:
   ```bash
   npx firebase --version
   ```
   ```bash
   npx firebase use gen-lang-client-0004191483
   ```
3. Deploy rules to the staging database only:
   ```bash
   npx firebase deploy --only firestore:kavach-play-db-ext --project gen-lang-client-0004191483
   ```
   The output must list only `kavach-play-db-ext` ("released rules ... to cloud.firestore" for
   that database). If `ai-studio-cae01507-…` appears anywhere, stop.
4. Confirm production is unchanged: Firebase console → Firestore → database
   `ai-studio-cae01507-23c3-4ee4-92c8-848c4cf7d412` → Rules → the latest release time is from
   before step 3.

## Production (later, with owner approval)

Deploy the rules to the production database **in the same release** as the Shop code reaching
`main`, not before:
```bash
npx firebase deploy --only firestore:ai-studio-cae01507-23c3-4ee4-92c8-848c4cf7d412 --project gen-lang-client-0004191483
```
Older open browser tabs / installed PWAs keep the old Shop screens until refreshed; their admin
order buttons fail with a permission error rather than changing data.

## Firebase Storage (product images)

**Status (checked 2026-11-30): Storage is NOT enabled for project `gen-lang-client-0004191483`.**
Google Cloud Storage reports "The specified bucket does not exist." for both
`gen-lang-client-0004191483.firebasestorage.app` and `gen-lang-client-0004191483.appspot.com`, so
every product-image upload fails. The upload route now says so ("Image storage isn't set up…",
code `STORAGE_NOT_SET_UP`) instead of a generic "Try again".

One bucket serves **both** environments (staging `mig-mov` and production `main` are the same
Firebase project). Objects are kept apart by database id:
`merchandise/kavach-play-db-ext/...` (staging) and `merchandise/ai-studio-cae01507-.../...`
(production).

One-time setup (project owner, Firebase console; no code or deploy step):
1. Firebase console → project `gen-lang-client-0004191483` → **Build → Storage → Get started**.
2. Choose **production mode** (deny all client access). The app writes through the server with
   the Admin SDK, and saved image URLs carry a download token, so no client Storage rules are
   needed.
3. Choose a location close to the Firestore data. Firebase may require the **Blaze** plan for a
   new default bucket.
4. Confirm the bucket name is `gen-lang-client-0004191483.firebasestorage.app` (the value in
   `firebase-applet-config.json`). If it differs, set `FIREBASE_STORAGE_BUCKET=<name>` in the
   Amplify environment variables of each app and redeploy.

How the upload works: `POST /api/admin/shop/product-image` (Club / Super Admin) uses the Admin SDK
(`lib/shop-image-server.ts`); credentials come from `FIREBASE_SERVICE_ACCOUNT_KEY` (forwarded to the
server by `amplify.yml`). The Firebase Admin service account normally has Storage access; if not,
uploads report `STORAGE_PERMISSION`. After enabling, verify on staging: upload, replace and remove
an image, and confirm the image shows in the Store for a signed-in player.
