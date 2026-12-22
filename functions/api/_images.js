// Works out which photos a publish has to carry into the repo.
import { HttpError, imageRefs, variant800, hasVariant, isImagePath } from "./_lib.js";
import { getImage, deleteImage } from "./_drafts.js";

const MAX_NEW = 20; // keeps one publish inside Cloudflare's per-request limits

/**
 * For every photo the doc references: it must already be in the repo, or be a
 * pending upload in draft storage (then it's added to the commit, with its
 * phone-size -800 sibling). `cache` keeps downloaded uploads across retries.
 * Returns { put: [{ path, base64 }], committed: [rel] }.
 */
export async function planImages(env, files, doc, cache) {
  const put = [], committed = [];
  const inRepo = (rel) => files.has(`public/images/${rel}`);
  const pending = async (rel) => {
    if (!cache.has(rel)) cache.set(rel, await getImage(env, rel));
    return cache.get(rel);
  };
  for (const rel of imageRefs(doc.image, doc.content)) {
    if (!isImagePath(rel)) throw new HttpError(400, "One of the photo addresses in this article isn't valid. Remove that photo and add it again.");
    const wanted = hasVariant(rel) ? [rel, variant800(rel)] : [rel];
    for (const r of wanted) {
      if (inRepo(r)) continue;
      const data = await pending(r);
      if (!data) {
        const name = rel.split("/").pop();
        throw new HttpError(400, `A photo in this article can't be found any more (${name}). Remove it from the article and add it again.`);
      }
      put.push({ path: `public/images/${r}`, base64: data });
      committed.push(r);
    }
  }
  if (put.length > MAX_NEW * 2) throw new HttpError(400, `That's more than ${MAX_NEW} new photos at once. Publish with the first ${MAX_NEW}, then add the rest and press Update.`);
  return { put, committed };
}

/** After a successful commit the uploads are in the repo; drop the temporary copies. */
export async function forgetImages(env, rels) {
  await Promise.all(rels.map((r) => deleteImage(env, r).catch(() => {})));
}
