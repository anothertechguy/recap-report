// POST /api/save — save a draft (new or existing). Drafts are private and
// never touch the live site. { id?, doc, baseVersion?, force? } -> { id, version }
import { handler, HttpError, readBody, cleanDoc, newId, isId, plainText } from "./_lib.js";
import { getDraft, putDraft, putRevision } from "./_drafts.js";

const SNAPSHOT_EVERY = 10 * 60_000;

/**
 * Before a draft is overwritten, should the version being replaced be kept?
 * Always when it's someone else's work, when "use mine" overrides a conflict,
 * or when most of the text is about to disappear; otherwise at most every ten
 * minutes, so an afternoon of typing leaves a handful of versions, not hundreds.
 */
function worthKeeping(prev, doc, { user, force, now = Date.now() } = {}) {
  const was = plainText(prev.doc.content), will = plainText(doc.content);
  if (!prev.doc.title.trim() && !was) return false; // nothing there yet
  if (JSON.stringify(prev.doc) === JSON.stringify(doc)) return false;
  if (force || prev.updatedBy !== user) return true;
  if (was.length > 200 && will.length < was.length / 2) return true;
  return !(now - Date.parse(prev.snapAt || "") < SNAPSHOT_EVERY);
}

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
    const keep = worthKeeping(draft, doc, { user: data.user, force: !!body.force });
    if (keep) await putRevision(env, draft);
    draft = { ...draft, doc, version: draft.version + 1, updatedAt: now, updatedBy: data.user, ...(keep ? { snapAt: now } : {}) };
  } else {
    draft = { id: newId(), doc, version: 1, createdAt: now, createdBy: data.user, updatedAt: now, updatedBy: data.user };
  }
  await putDraft(env, draft);
  return { id: draft.id, version: draft.version, updatedAt: now };
});
