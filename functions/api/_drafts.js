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

const DRAFT = "a:draft:", REQ = "a:req:", LOG = "a:zlog:";

// The site's GitHub connection, when the owner set it from /admin instead of
// as a Cloudflare secret: { token, at, by, expires }. Never sent to a browser.
const GITHUB = "cfg:github";
export const getGithubConnection = async (env) => (await kv(env).get(GITHUB, "json")) || null;
export const putGithubConnection = (env, record) => kv(env).put(GITHUB, JSON.stringify(record));

/** Drafts, desk requests and recent activity, from a single list call. */
export async function overview(env, activityLimit = 30) {
  const page = await kv(env).list({ prefix: "a:", limit: 1000 });
  const drafts = [], requests = [], activity = [];
  for (const k of page.keys) {
    if (k.name.startsWith(DRAFT)) drafts.push({ id: k.name.slice(DRAFT.length), ...(k.metadata || {}) });
    else if (k.name.startsWith(REQ)) requests.push({ id: k.name.slice(REQ.length), ...(k.metadata || {}) });
    else if (k.name.startsWith(LOG) && k.metadata && activity.length < activityLimit) activity.push(k.metadata);
  }
  drafts.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return { drafts, requests, activity };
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

export const getImage = (env, rel) => kv(env).get(`img:${rel}`, "text");
export const putImage = (env, rel, base64, by) => kv(env).put(`img:${rel}`, base64, { metadata: { at: new Date().toISOString(), by } });
export const deleteImage = (env, rel) => kv(env).delete(`img:${rel}`);

export const putRequest = (env, id, meta) => kv(env).put(REQ + id, "1", { metadata: meta });
export const deleteRequest = (env, id) => kv(env).delete(REQ + id);

/** Who did what — the repo's commit messages carry no names (it's a public repo). */
export async function logActivity(env, user, action, title) {
  try {
    const at = new Date();
    // Inverted timestamp so a plain prefix listing returns newest first.
    const key = `${LOG}${String(1e13 - at.getTime()).padStart(14, "0")}${Math.random().toString(36).slice(2, 5)}`;
    await kv(env).put(key, "1", { metadata: { at: at.toISOString(), user, action, title: (title || "").slice(0, 160) }, expirationTtl: 180 * 86400 });
  } catch (e) {
    console.error("activity log failed", e);
  }
}
