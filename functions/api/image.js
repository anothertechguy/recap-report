// GET /api/image?p=2026/12/photo-ab12c.jpg — a photo that has been uploaded
// but not published yet, for showing inside the editor. (Published photos are
// ordinary files on the site and never come through here.)
import { handler, HttpError, isImagePath, variant800, hasVariant } from "./_lib.js";
import { getImage } from "./_drafts.js";

export const onRequestGet = handler(async ({ request, env }) => {
  const rel = new URL(request.url).searchParams.get("p");
  if (!isImagePath(rel)) throw new HttpError(400, "Bad request.");
  // The 800px copy is plenty for the editor and several times smaller.
  const base64 = (hasVariant(rel) && (await getImage(env, variant800(rel)))) || (await getImage(env, rel));
  if (!base64) throw new HttpError(404, "Not found.");
  return { dataUrl: `data:image/jpeg;base64,${base64}` };
});
