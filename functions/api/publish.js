// POST /api/publish — put an article on the live site, or update one that's
// already there. One atomic commit: the article file plus any new photos.
//   new/draft:  { draftId?, doc }                    -> first publication
//   live:       { slug, doc, baseVersion, force? }   -> update in place
// Returns { slug, sha, version }. The site rebuilds itself (~2 min).
import { handler, HttpError, readBody, cleanDoc, publishProblems, articleFromDoc, articleFile, serialize, slugify, newId, blobSha, isSlug, isId } from "./_lib.js";
import { repoFor } from "./_github.js";
import { getDraft, deleteDraft, logActivity } from "./_drafts.js";
import { planImages, forgetImages } from "./_images.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readBody(request);
  const repo = repoFor(env, data);
  const rawContent = String(body.doc?.content ?? "");
  const doc = cleanDoc(body.doc);
  const problems = publishProblems(doc);
  if (problems.length) throw new HttpError(400, problems.join(" "), { problems });

  const updating = body.slug !== undefined;
  if (updating && !isSlug(body.slug)) throw new HttpError(400, "Bad request.");
  if (body.draftId !== undefined && !isId(body.draftId)) throw new HttpError(400, "Bad request.");
  const draft = !updating && body.draftId ? await getDraft(env, body.draftId) : null;

  const imageCache = new Map();
  let loaded = updating ? await repo.readJson(articleFile(body.slug)) : null;
  let committedImages = [], text = "", wasUpdate = false;

  const { sha, result: slug } = await repo.transact(async (files) => {
    let prev = null, slug;
    if (updating) {
      slug = body.slug;
      const current = files.get(articleFile(slug));
      if (!current) throw new HttpError(404, "This article was unpublished by someone else while you were editing. Your text is still here — save it as a draft to keep it.", { gone: true });
      if (!loaded || loaded.version !== current) loaded = await repo.readJson(articleFile(slug));
      if (!body.force && body.baseVersion && current !== body.baseVersion) {
        throw new HttpError(409, "Someone else updated this article after you opened it.", { conflict: {} });
      }
      prev = loaded.data;
    } else {
      // A draft that was unpublished earlier goes back to its old address if it's still free.
      const origin = draft?.origin;
      if (origin?.slug && !files.has(articleFile(origin.slug))) { slug = origin.slug; prev = origin; }
      else {
        const base = slugify(doc.title);
        slug = base;
        for (let n = 2; files.has(articleFile(slug)); n++) slug = `${base}-${n}`;
      }
    }
    // Untouched body text is stored exactly as it was (no re-formatting of old articles).
    const final = { ...doc, content: prev && rawContent === prev.content ? prev.content : doc.content };
    const images = await planImages(env, files, final, imageCache);
    const article = articleFromDoc(final, { prev, slug, id: newId() });
    text = serialize(article);
    committedImages = images.committed;
    wasUpdate = updating;
    return {
      message: `${updating ? "Update" : "Publish"}: ${doc.title}`,
      put: [{ path: articleFile(slug), text }, ...images.put],
      result: slug,
    };
  });

  await forgetImages(env, committedImages);
  if (draft) await deleteDraft(env, draft.id);
  await logActivity(env, data.user, wasUpdate ? "updated" : "published", doc.title, sha);
  return { slug, sha, version: await blobSha(text) };
});
