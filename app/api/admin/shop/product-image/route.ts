/**
 * POST /api/admin/shop/product-image — upload a Shop product image (Club Admin / Super Admin).
 *
 * multipart/form-data: file (JPEG / PNG / WebP, ≤ 5 MB), merchId (optional; "new" for a product
 * that is not saved yet). The image goes to the project's existing Firebase Storage bucket
 * (firebase-applet-config.json `storageBucket`, the same bucket lib/firebase.ts exposes as
 * `storage`) under merchandise/{databaseId}/{merchId}/{random}.{ext} (staging and production share
 * the bucket; the database id keeps them apart), written with the Admin SDK so access
 * is decided here on the server rather than by console-managed Storage rules. Returns the
 * download URL; the product form saves it in the existing `merchandises.imageUrl` field.
 * Uploading never changes a product by itself.
 */
import crypto from "crypto";
import { NextResponse } from "next/server.js";
import { requireClubAdmin } from "../../../../../lib/server-auth.ts";
import { isSafeId } from "../../../../../lib/weekend-ops-server.ts";
import {
  MAX_PRODUCT_IMAGE_BYTES,
  PRODUCT_IMAGE_TYPES as TYPES,
  describeProductImageUploadError,
  productImageFolder,
  productImageUploader as uploader,
  sniffImageType as sniff,
} from "../../../../../lib/shop-image-server.ts";

export async function POST(req: Request) {
  const guard = await requireClubAdmin(req);
  if (!guard.ok) return guard.response;
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Send the image as a form upload." }, { status: 400 });
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return NextResponse.json({ error: "Choose an image to upload." }, { status: 400 });
  const rawId = String(form.get("merchId") || "new").trim();
  const merchId = rawId === "new" || isSafeId(rawId) ? rawId : "";
  if (!merchId) return NextResponse.json({ error: "Invalid product." }, { status: 400 });
  if (file.size > MAX_PRODUCT_IMAGE_BYTES) return NextResponse.json({ error: "Image is larger than 5 MB." }, { status: 413 });
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniff(buf);
  if (!type || !TYPES[type]) return NextResponse.json({ error: "Use a JPEG, PNG or WebP image." }, { status: 415 });

  const path = `${productImageFolder()}/${merchId}/${crypto.randomUUID()}.${TYPES[type]}`;
  try {
    const up = await uploader();
    const ref = up.bucket.file(path);
    await ref.save(buf, { contentType: type, resumable: false, metadata: { cacheControl: "public, max-age=31536000", metadata: { uploadedBy: guard.uid } } });
    const url = await up.downloadUrl(ref);
    return NextResponse.json({ ok: true, url, path });
  } catch (err: any) {
    const out = describeProductImageUploadError(err);
    console.error(`[shop/product-image] upload failed (${out.code}):`, err?.message || err);
    return NextResponse.json({ error: out.error, code: out.code }, { status: out.status });
  }
}
