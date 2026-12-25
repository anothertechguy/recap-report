// GET /api/article?slug=<slug>   -> a published article, ready for the editor
// GET /api/article?draft=<id>    -> a draft
import { handler, HttpError, docFromArticle, articleFile, isSlug, isId } from "./_lib.js";
import { repoFor } from "./_github.js";
import { getDraft, getTrashed, KEEP_DAYS } from "./_drafts.js";

export const onRequestGet = handler(async ({ request, env, data }) => {
  const q = new URL(request.url).searchParams;
  const slug = q.get("slug"), id = q.get("draft");
  if (slug) {
    if (!isSlug(slug)) throw new HttpError(400, "Bad request.");
    const file = await repoFor(env, data).readJson(articleFile(slug));
    if (!file) throw new HttpError(404, "That article isn't published any more — someone may have unpublished it.");
    return { kind: "published", slug, doc: docFromArticle(file.data), version: file.version, meta: { date: file.data.date || "", publishedAt: file.data.publishedAt || "", updatedAt: file.data.updatedAt || "" } };
  }
  if (!isId(id)) throw new HttpError(400, "Bad request.");
  const draft = await getDraft(env, id);
  if (!draft) {
    const t = await getTrashed(env, id);
    if (t) throw new HttpError(404, `“${t.doc.title || "Untitled draft"}” was moved to the trash${t.deletedBy ? ` by ${t.deletedBy.split("@")[0]}` : ""}. It's kept there for ${KEEP_DAYS} days.`, { trashed: id });
    throw new HttpError(404, "That draft no longer exists — it may have been published or deleted.");
  }
  return { kind: "draft", id, doc: draft.doc, version: draft.version, meta: { updatedAt: draft.updatedAt, updatedBy: draft.updatedBy, originSlug: draft.origin?.slug || "" } };
});
