// POST /api/unpublish { slug } — take an article off the live site and turn
// it back into a draft (nothing is lost; publishing it again restores its
// original address). -> { draftId, sha }
import { handler, HttpError, readBody, docFromArticle, articleFile, newId, isSlug } from "./_lib.js";
import { repoFor } from "./_github.js";
import { putDraft, deleteDraft, logActivity } from "./_drafts.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const { slug } = await readBody(request);
  if (!isSlug(slug)) throw new HttpError(400, "Bad request.");
  const repo = repoFor(env, data);
  const file = await repo.readJson(articleFile(slug));
  if (!file) throw new HttpError(404, "That article is already unpublished.");

  const { content, ...origin } = file.data;
  const now = new Date().toISOString();
  const draft = { id: newId(), doc: docFromArticle(file.data), version: 1, createdAt: now, createdBy: data.user, updatedAt: now, updatedBy: data.user, origin };
  await putDraft(env, draft); // keep the text safe first, then remove it from the site
  try {
    const { sha } = await repo.transact(async () => ({ message: `Unpublish: ${file.data.title}`, del: [articleFile(slug)] }));
    await logActivity(env, data.user, "unpublished", file.data.title, sha);
    return { draftId: draft.id, sha };
  } catch (e) {
    await deleteDraft(env, draft.id).catch(() => {});
    throw e;
  }
});
