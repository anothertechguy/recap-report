// POST /api/delete { id } — delete a draft for good (published articles can't
// be deleted from here; unpublish first, then delete the draft).
import { handler, HttpError, readBody, imageRefs, variant800, isId } from "./_lib.js";
import { getDraft, deleteDraft, deleteImage, logActivity } from "./_drafts.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const { id } = await readBody(request);
  if (!isId(id)) throw new HttpError(400, "Bad request.");
  const draft = await getDraft(env, id);
  if (!draft) return { ok: true };
  // Photos that were only ever uploaded for this draft go with it.
  const rels = imageRefs(draft.doc.image, draft.doc.content);
  await Promise.all(rels.flatMap((r) => [deleteImage(env, r), deleteImage(env, variant800(r))]).map((p) => p.catch(() => {})));
  await deleteDraft(env, id);
  await logActivity(env, data.user, "deleted the draft", draft.doc.title || "Untitled");
  return { ok: true };
});
