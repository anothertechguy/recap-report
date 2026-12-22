// POST /api/upload — a photo, already resized to JPEG in the browser (a
// full-size copy up to 1600px and the 800px phone copy the site's srcset
// needs). Held in draft storage until the article is published.
// { name, full, small } (base64 JPEG) -> { url }
import { handler, HttpError, readBody, UPLOADS, easternToday, variant800 } from "./_lib.js";
import { putImage } from "./_drafts.js";

const isJpeg = (b64) => typeof b64 === "string" && b64.startsWith("/9j/") && /^[A-Za-z0-9+/]+=*$/.test(b64.slice(0, 2000));

export const onRequestPost = handler(async ({ request, env, data }) => {
  const { name = "photo", full, small } = await readBody(request);
  if (!isJpeg(full) || !isJpeg(small)) throw new HttpError(400, "That photo didn't come through properly — please try adding it again.");
  if (full.length > 4_500_000 || small.length > 1_500_000) throw new HttpError(413, "That photo is too large even after shrinking. Try a smaller version of it.");

  const base =
    String(name)
      .replace(/\.[a-z0-9]+$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50)
      .replace(/-+$/, "") || "photo";
  const { y, m } = easternToday();
  // The random tail keeps names unique and guarantees the name never ends in "-800".
  const rel = `${y}/${String(m).padStart(2, "0")}/${base}-${Math.random().toString(36).slice(2, 7).padEnd(5, "x")}.jpg`;
  await Promise.all([putImage(env, rel, full, data.user), putImage(env, variant800(rel), small, data.user)]);
  return { url: UPLOADS + rel, rel };
});
