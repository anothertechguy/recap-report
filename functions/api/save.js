// POST /api/save — save a draft (new or existing). Drafts are private and
// never touch the live site. { id?, doc, baseVersion?, force? } -> { id, version }
import { handler, HttpError, readBody, cleanDoc, newId, isId } from "./_lib.js";
import { getDraft, putDraft } from "./_drafts.js";

export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readBody(request);
  const doc = cleanDoc(body.doc);
  const now = new Date().toISOString();

  let draft;
  if (body.id) {
    if (!isId(body.id)) throw new HttpError(400, "Bad request.");
    draft = await getDraft(env, body.id);
    if (!draft) throw new HttpError(404, "This draft was published or deleted by someone else while you were working. Your text is still here — use “Save as a new draft” to keep it.", { gone: true });
    if (!body.force && body.baseVersion !== undefined && draft.version !== body.baseVersion) {
      throw new HttpError(409, `${draft.updatedBy} saved this draft after you opened it.`, { conflict: { by: draft.updatedBy, at: draft.updatedAt } });
    }
    draft = { ...draft, doc, version: draft.version + 1, updatedAt: now, updatedBy: data.user };
  } else {
    draft = { id: newId(), doc, version: 1, createdAt: now, createdBy: data.user, updatedAt: now, updatedBy: data.user };
  }
  await putDraft(env, draft);
  return { id: draft.id, version: draft.version, updatedAt: now };
});
