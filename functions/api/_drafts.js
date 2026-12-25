// Drafts, not-yet-published photos and the activity log live in a Cloudflare
// KV namespace (binding: DRAFTS) — private, instant to save, and never in the
// public GitHub repo. Only publishing writes to the repo.
//
//   a:draft:<id>  JSON { id, doc, version, createdAt, createdBy, updatedAt, updatedBy, origin? }
//                 metadata { title, updatedAt, updatedBy, originSlug } (so the list needs no reads)
//   a:req:<id>    marker for a draft handed to the desk for formatting (metadata { title, at, by })
//   a:zlog:<key>  activity entries (metadata only), newest first, kept 180 days
//   img:<path>    base64 text of an uploaded photo (and its -800 sibling), until published
//
// Everything the front page lists shares the "a:" prefix, and the log sorts
// last, so one list call returns all of it: Cloudflare's free plan allows
// 1,000 list calls a day, and this keeps a front-page load to exactly one.
import { HttpError } from "./_lib.js";

export const kv = (env) => {
  if (!env.DRAFTS) throw new HttpError(503, "The editor's draft storage isn't connected yet (KV binding DRAFTS).");
  return env.DRAFTS;
};

const DRAFT = "a:draft:", REQ = "a:req:", TRASH = "a:trash:", LOG = "a:zlog:";
// Earlier versions of drafts. Not under "a:" so they never crowd the dashboard's one listing.
const REV = "rev:";
export const KEEP_DAYS = 30; // how long the trash and a draft's earlier versions are kept

// The site's GitHub connection, when the owner set it from /admin instead of
// as a Cloudflare secret: { token, at, by, expires }. Never sent to a browser.
const GITHUB = "cfg:github";
export const getGithubConnection = async (env) => (await kv(env).get(GITHUB, "json")) || null;
export const putGithubConnection = (env, record) => kv(env).put(GITHUB, JSON.stringify(record));

/** Drafts, desk requests and recent activity, from a single list call. */
export async function overview(env, activityLimit = 30) {
  const page = await kv(env).list({ prefix: "a:", limit: 1000 });
  const drafts = [], requests = [], trash = [], activity = [];
  for (const k of page.keys) {
    if (k.name.startsWith(DRAFT)) drafts.push({ id: k.name.slice(DRAFT.length), ...(k.metadata || {}) });
    else if (k.name.startsWith(REQ)) requests.push({ id: k.name.slice(REQ.length), ...(k.metadata || {}) });
    else if (k.name.startsWith(TRASH)) trash.push({ id: k.name.slice(TRASH.length), ...(k.metadata || {}) });
    else if (k.name.startsWith(LOG) && k.metadata && activity.length < activityLimit) activity.push(k.metadata);
  }
  drafts.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  trash.sort((a, b) => String(b.deletedAt || "").localeCompare(String(a.deletedAt || "")));
  return { drafts, requests, trash, activity };
}

export const getDraft = async (env, id) => (id ? await kv(env).get(DRAFT + id, "json") : null);

export async function putDraft(env, draft) {
  await kv(env).put(DRAFT + draft.id, JSON.stringify(draft), {
    metadata: {
      title: (draft.doc.title || "").slice(0, 200),
      updatedAt: draft.updatedAt,
      updatedBy: draft.updatedBy,
      originSlug: draft.origin?.slug || undefined,
    },
  });
}

export const deleteDraft = (env, id) => kv(env).delete(DRAFT + id);

// ---- the trash: a deleted draft can be brought back for KEEP_DAYS, then storage drops it by itself
export async function trashDraft(env, draft, by) {
  const deletedAt = new Date().toISOString();
  await kv(env).put(TRASH + draft.id, JSON.stringify({ ...draft, deletedAt, deletedBy: by }), {
    metadata: { title: (draft.doc.title || "").slice(0, 200), deletedAt, deletedBy: by, updatedBy: draft.updatedBy },
    expirationTtl: KEEP_DAYS * 86400,
  });
  await deleteDraft(env, draft.id);
}
export const getTrashed = async (env, id) => (id ? await kv(env).get(TRASH + id, "json") : null);
export const dropTrashed = (env, id) => kv(env).delete(TRASH + id);

// ---- earlier versions of a draft (kept KEEP_DAYS). Newest first: the key carries an inverted timestamp.
const words = (html) => String(html || "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
export async function putRevision(env, draft) {
  const key = `${REV}${draft.id}:${String(1e13 - Date.now()).padStart(14, "0")}${Math.random().toString(36).slice(2, 4)}`;
  await kv(env).put(key, JSON.stringify({ doc: draft.doc, at: draft.updatedAt, by: draft.updatedBy }), {
    metadata: { at: draft.updatedAt, by: draft.updatedBy, title: (draft.doc.title || "").slice(0, 120), words: words(draft.doc.content) },
    expirationTtl: KEEP_DAYS * 86400,
  });
}
export async function listRevisions(env, id) {
  const page = await kv(env).list({ prefix: `${REV}${id}:`, limit: 200 });
  return page.keys.map((k) => ({ v: k.name.slice(REV.length + id.length + 1), ...(k.metadata || {}) }));
}
export const getRevision = async (env, id, v) => (/^[0-9a-z]{14,18}$/.test(v || "") ? await kv(env).get(`${REV}${id}:${v}`, "json") : null);

/** Who made which commit (the public repo's commits carry no names): { sha: user }. */
export async function whoBySha(env) {
  const page = await kv(env).list({ prefix: LOG, limit: 1000 });
  const out = {};
  for (const k of page.keys) if (k.metadata?.sha) out[k.metadata.sha] = k.metadata.user;
  return out;
}

export const getImage = (env, rel) => kv(env).get(`img:${rel}`, "text");
export const putImage = (env, rel, base64, by) => kv(env).put(`img:${rel}`, base64, { metadata: { at: new Date().toISOString(), by } });
export const deleteImage = (env, rel) => kv(env).delete(`img:${rel}`);

export const putRequest = (env, id, meta) => kv(env).put(REQ + id, "1", { metadata: meta });
export const deleteRequest = (env, id) => kv(env).delete(REQ + id);

/** Who did what — the repo's commit messages carry no names (it's a public repo). */
export async function logActivity(env, user, action, title, sha) {
  try {
    const at = new Date();
    // Inverted timestamp so a plain prefix listing returns newest first.
    const key = `${LOG}${String(1e13 - at.getTime()).padStart(14, "0")}${Math.random().toString(36).slice(2, 5)}`;
    await kv(env).put(key, "1", { metadata: { at: at.toISOString(), user, action, title: (title || "").slice(0, 160), ...(sha ? { sha } : {}) }, expirationTtl: 180 * 86400 });
  } catch (e) {
    console.error("activity log failed", e);
  }
}
