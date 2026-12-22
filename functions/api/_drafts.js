// Drafts, not-yet-published photos and the activity log live in a Cloudflare
// KV namespace (binding: DRAFTS) — private, instant to save, and never in the
// public GitHub repo. Only publishing writes to the repo.
//
//   draft:<id>  JSON { id, doc, version, createdAt, createdBy, updatedAt, updatedBy, origin? }
//               metadata { title, updatedAt, updatedBy, originSlug } (so the list needs no reads)
//   img:<path>  base64 text of an uploaded photo (and its -800 sibling), until published
//   req:<id>    marker for a draft handed to the desk for formatting (metadata { title, at, by })
//   log:<key>   activity entries (metadata only), newest first, kept 180 days
import { HttpError } from "./_lib.js";

export const kv = (env) => {
  if (!env.DRAFTS) throw new HttpError(503, "The editor's draft storage isn't connected yet (KV binding DRAFTS).");
  return env.DRAFTS;
};

async function listAll(store, prefix, max = 1000) {
  const keys = [];
  let cursor;
  do {
    const page = await store.list({ prefix, cursor, limit: 1000 });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && keys.length < max);
  return keys;
}

export async function listDrafts(env) {
  const keys = await listAll(kv(env), "draft:");
  return keys
    .map((k) => ({ id: k.name.slice(6), ...(k.metadata || {}) }))
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

export const getDraft = async (env, id) => (id ? await kv(env).get(`draft:${id}`, "json") : null);

export async function putDraft(env, draft) {
  await kv(env).put(`draft:${draft.id}`, JSON.stringify(draft), {
    metadata: {
      title: (draft.doc.title || "").slice(0, 200),
      updatedAt: draft.updatedAt,
      updatedBy: draft.updatedBy,
      originSlug: draft.origin?.slug || undefined,
    },
  });
}

export const deleteDraft = (env, id) => kv(env).delete(`draft:${id}`);

export const getImage = (env, rel) => kv(env).get(`img:${rel}`, "text");
export const putImage = (env, rel, base64, by) => kv(env).put(`img:${rel}`, base64, { metadata: { at: new Date().toISOString(), by } });
export const deleteImage = (env, rel) => kv(env).delete(`img:${rel}`);

export async function listRequests(env) {
  const keys = await listAll(kv(env), "req:");
  return keys.map((k) => ({ id: k.name.slice(4), ...(k.metadata || {}) }));
}
export const putRequest = (env, id, meta) => kv(env).put(`req:${id}`, "1", { metadata: meta });
export const deleteRequest = (env, id) => kv(env).delete(`req:${id}`);

/** Who did what — the repo's commit messages carry no names (it's a public repo). */
export async function logActivity(env, user, action, title) {
  try {
    const at = new Date();
    // Inverted timestamp so a plain prefix listing returns newest first.
    const key = `log:${String(1e13 - at.getTime()).padStart(14, "0")}${Math.random().toString(36).slice(2, 5)}`;
    await kv(env).put(key, "1", { metadata: { at: at.toISOString(), user, action, title: (title || "").slice(0, 160) }, expirationTtl: 180 * 86400 });
  } catch (e) {
    console.error("activity log failed", e);
  }
}
export async function recentActivity(env, limit = 30) {
  const page = await kv(env).list({ prefix: "log:", limit });
  return page.keys.map((k) => k.metadata).filter(Boolean);
}
