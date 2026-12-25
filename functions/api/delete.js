// POST /api/delete { id } — move a draft to the trash. It can be restored from
// the dashboard for 30 days (restore.js); after that storage drops it for good.
// Published articles can't be deleted from here: unpublish first.
import { handler, HttpError, readBody, isId } from "./_lib.js";
import { getDraft, trashDraft, logActivity, KEEP_DAYS } from "./_drafts.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const { id } = await readBody(request);
  if (!isId(id)) throw new HttpError(400, "Bad request.");
  const draft = await getDraft(env, id);
  if (!draft) return { ok: true, days: KEEP_DAYS };
  // Its unpublished photos are left alone on purpose: the draft may come back, and a copy of it
  // ("Save as a new draft") may still be using them. A stray photo costs nothing but a little storage.
  await trashDraft(env, draft, data.user);
  await logActivity(env, data.user, "moved to the trash:", draft.doc.title || "Untitled");
  return { ok: true, days: KEEP_DAYS };
});
