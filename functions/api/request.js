// POST /api/request { draftId?, doc, note } — "Send to the desk": hand a draft
// over for formatting (photo placement, subheads, category). The draft and its
// photos are committed to content/requests/ in the repo, where Sean's Claude
// Code session picks them up (see .claude/skills/desk-requests). It leaves the
// drafts list and reappears under Published when the desk is done.
import { handler, HttpError, readBody, cleanDoc, plainText, requestFile, serialize, newId, isId, DEFAULT_BYLINE } from "./_lib.js";
import { repoFor } from "./_github.js";
import { getDraft, deleteDraft, putRequest, logActivity } from "./_drafts.js";
import { planImages, forgetImages } from "./_images.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readBody(request);
  if (body.draftId !== undefined && !isId(body.draftId)) throw new HttpError(400, "Bad request.");
  const doc = cleanDoc(body.doc);
  if (!doc.title) throw new HttpError(400, "Add a headline first, so the desk knows what this is.");
  if (!plainText(doc.content)) throw new HttpError(400, "Add the article text first.");
  const note = String(body.note || "").trim().slice(0, 2000);
  const draft = body.draftId ? await getDraft(env, body.draftId) : null;
  const id = draft?.id || newId();
  const at = new Date().toISOString();

  const repo = repoFor(env, data);
  const cache = new Map();
  let committed = [];
  await repo.transact(async (files) => {
    const images = await planImages(env, files, doc, cache);
    committed = images.committed;
    const payload = { id, title: doc.title, requestedAt: at, byline: doc.byline || DEFAULT_BYLINE, note, origin: draft?.origin, doc };
    return { message: `Desk request: ${doc.title}`, put: [{ path: requestFile(id), text: serialize(payload) }, ...images.put] };
  });

  await forgetImages(env, committed);
  await putRequest(env, id, { title: doc.title.slice(0, 200), at, by: data.user });
  if (draft) await deleteDraft(env, draft.id);
  await logActivity(env, data.user, "sent to the desk", doc.title);
  return { ok: true, id };
});
