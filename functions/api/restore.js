// POST /api/restore — put something back.
//   { slug, v, baseVersion? }  a published article goes back to an earlier version (one commit;
//                              the version being replaced stays in the history, so it can be undone)
//   { draft, v }               a draft goes back to an earlier version (the current one is kept too)
//   { trash }                  a deleted draft comes out of the trash
import { handler, HttpError, readBody, docFromArticle, articleFile, serialize, blobSha, imageRefs, variant800, hasVariant, isSlug, isId, isSha } from "./_lib.js";
import { repoFor } from "./_github.js";
import { getDraft, putDraft, putRevision, getRevision, getTrashed, dropTrashed, logActivity } from "./_drafts.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readBody(request);
  const now = new Date().toISOString();

  // ---- out of the trash
  if (body.trash !== undefined) {
    if (!isId(body.trash)) throw new HttpError(400, "Bad request.");
    const t = await getTrashed(env, body.trash);
    if (!t) throw new HttpError(404, "That draft isn't in the trash any more.");
    const { deletedAt, deletedBy, ...draft } = t;
    await putDraft(env, { ...draft, version: (draft.version || 1) + 1 });
    await dropTrashed(env, draft.id);
    await logActivity(env, data.user, "restored from the trash:", draft.doc.title || "Untitled");
    return { id: draft.id };
  }

  // ---- a draft, back to an earlier version
  if (body.draft !== undefined) {
    if (!isId(body.draft)) throw new HttpError(400, "Bad request.");
    const [draft, rev] = await Promise.all([getDraft(env, body.draft), getRevision(env, body.draft, body.v)]);
    if (!draft) throw new HttpError(404, "That draft no longer exists — it may have been published or deleted.");
    if (!rev) throw new HttpError(404, "That version isn't kept any more.");
    await putRevision(env, draft); // what's being replaced can always be brought back
    const next = { ...draft, doc: rev.doc, version: draft.version + 1, updatedAt: now, updatedBy: data.user, snapAt: now };
    await putDraft(env, next);
    await logActivity(env, data.user, "went back to an earlier version of the draft", rev.doc.title || "Untitled");
    return { id: next.id, version: next.version, doc: next.doc, updatedAt: now };
  }

  // ---- a published article, back to an earlier version
  if (!isSlug(body.slug) || !isSha(body.v)) throw new HttpError(400, "Bad request.");
  const repo = repoFor(env, data);
  const path = articleFile(body.slug);
  if (!(await repo.history(path)).some((c) => c.sha === body.v)) throw new HttpError(404, "That version isn't in this article's history.");
  const old = await repo.readJson(path, body.v);
  if (!old) throw new HttpError(404, "The article was off the site at that point, so there is nothing to put back.");

  // The file goes back exactly as it was (nothing is re-formatted); only "last updated" moves.
  const article = { ...old.data, slug: body.slug, updatedAt: now };
  const text = serialize(article);
  const { sha } = await repo.transact(async (files) => {
    const current = files.get(path);
    if (!current) throw new HttpError(404, "This article isn't published any more — someone unpublished it. Open its draft and publish that instead.", { gone: true });
    if (!body.force && body.baseVersion && current !== body.baseVersion) throw new HttpError(409, "Someone else updated this article after you opened it.", { conflict: {} });
    for (const rel of imageRefs(article.image, article.content)) {
      for (const r of hasVariant(rel) ? [rel, variant800(rel)] : [rel]) {
        if (!files.has(`public/images/${r}`)) throw new HttpError(409, `That version can't be put back: one of its photos is no longer on the site (${rel.split("/").pop()}). Ask Sean to restore it.`);
      }
    }
    return { message: `Restore: ${article.title}`, put: [{ path, text }] };
  });
  await logActivity(env, data.user, "put back an earlier version of", article.title, sha);
  return { slug: body.slug, sha, version: await blobSha(text), doc: docFromArticle(article) };
});
