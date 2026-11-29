/**
 * Shop product images: Firebase Storage access for /api/admin/shop/product-image.
 * Uses the project's existing bucket (firebase-applet-config.json `storageBucket`, the same one
 * lib/firebase.ts exposes as `storage`) through the Admin SDK.
 */
import { ensureAdminApp } from "./server-db.ts";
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
