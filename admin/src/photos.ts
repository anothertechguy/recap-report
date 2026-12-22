// Photos are prepared in the browser before upload: a JPEG up to 1600px (what
// the site shows on desktops) and an 800px copy (what phones get via srcset).
// That keeps multi-megabyte camera files out of the site entirely.
import { api, UPLOADS } from "./api";

/** This session's uploads, so they show instantly without a round trip. */
const localPreviews = new Map<string, string>();

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("unreadable"));
      img.src = URL.createObjectURL(file);
    });
  }
}

function render(src: ImageBitmap | HTMLImageElement, maxSide: number, quality: number): Promise<Blob> {
  const w = "naturalWidth" in src ? src.naturalWidth : src.width;
  const h = "naturalHeight" in src ? src.naturalHeight : src.height;
  const scale = Math.min(1, maxSide / Math.max(w, h)); // never upscale
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", quality));
}

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** Resize, upload, and return the photo's permanent address. Throws a readable Error. */
export async function uploadPhoto(file: File): Promise<string> {
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name)) {
    throw new Error(`“${file.name}” isn't a photo.`);
  }
  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await decode(file);
  } catch {
    throw new Error(`This browser can't open “${file.name}”. If it's an iPhone HEIC photo, export or share it as a JPEG first.`);
  }
  let full = await render(bitmap, 1600, 0.82);
  if (full.size > 700_000) full = await render(bitmap, 1600, 0.74);
  const small = await render(bitmap, 800, 0.72);
  const { url } = await api.upload({ name: file.name, full: await toBase64(full), small: await toBase64(small) });
  localPreviews.set(url, URL.createObjectURL(small));
  return url;
}

const smallOf = (rel: string) => rel.replace(/\.(png|jpe?g)$/i, "-800.$1");

/**
 * Point an <img> at a photo given its permanent address. Published photos are
 * ordinary files on the site; ones uploaded but not yet published are fetched
 * from draft storage; a photo published in the last minute or two may be on
 * neither yet, so GitHub is the last resort.
 */
export function showPhoto(img: HTMLImageElement, url: string) {
  img.onerror = null;
  if (!url) { img.removeAttribute("src"); return; }
  if (!url.startsWith(UPLOADS)) { img.src = url; return; }
  const local = localPreviews.get(url);
  if (local) { img.src = local; return; }
  const rel = url.slice(UPLOADS.length);
  const steps: Array<() => Promise<string> | string> = [
    () => `/images/${smallOf(rel)}`,
    async () => (await api.image(rel)).dataUrl,
    () => `/images/${rel}`,
    () => `https://raw.githubusercontent.com/anothertechguy/recap-report/main/public/images/${rel.split("/").map(encodeURIComponent).join("/")}`,
  ];
  let i = 0;
  const next = async () => {
    if (i >= steps.length) { img.onerror = null; return; }
    try { img.src = await steps[i++](); } catch { next(); }
  };
  img.onerror = () => next();
  next();
}
