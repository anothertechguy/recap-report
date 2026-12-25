// Earlier versions of an article — the safety net for "someone changed it and
// now it's wrong".
//   GET /api/history?slug=<slug>            every published version (from git: kept for good)
//   GET /api/history?slug=<slug>&v=<sha>    that version, ready to read
//   GET /api/history?draft=<id>             a draft's earlier versions (kept 30 days)
//   GET /api/history?draft=<id>&v=<key>     that version
// Putting one back is POST /api/restore.
import { handler, HttpError, docFromArticle, articleFile, plainText, isSlug, isId, isSha } from "./_lib.js";
import { repoFor } from "./_github.js";
import { getDraft, listRevisions, getRevision, whoBySha, KEEP_DAYS } from "./_drafts.js";

const WHAT = { Publish: "Published", Update: "Updated", Unpublish: "Taken off the site", Restore: "Earlier version put back" };
const what = (message) => WHAT[message.split(":")[0]] || "Changed by the desk";
const count = (html) => plainText(html).split(" ").filter(Boolean).length;

export const onRequestGet = handler(async ({ request, env, data }) => {
  const q = new URL(request.url).searchParams;
  const slug = q.get("slug"), id = q.get("draft"), v = q.get("v");

  if (slug) {
    if (!isSlug(slug)) throw new HttpError(400, "Bad request.");
    const repo = repoFor(env, data);
    if (v) {
      if (!isSha(v)) throw new HttpError(400, "Bad request.");
      const file = await repo.readJson(articleFile(slug), v);
      if (!file) throw new HttpError(404, "The article was off the site at that point, so there is nothing to show.");
      const doc = docFromArticle(file.data);
      return { doc, words: count(doc.content) };
    }
    const [commits, who] = await Promise.all([repo.history(articleFile(slug)), whoBySha(env).catch(() => ({}))]);
    return {
      kind: "published",
      versions: commits.map((c, i) => ({ v: c.sha, at: c.at, what: what(c.message), by: who[c.sha] || "", current: i === 0, gone: c.message.startsWith("Unpublish:") })),
    };
  }

  if (!isId(id)) throw new HttpError(400, "Bad request.");
  if (v) {
    const rev = await getRevision(env, id, v);
    if (!rev) throw new HttpError(404, `That version isn't kept any more (earlier versions of drafts are kept for ${KEEP_DAYS} days).`);
    return { doc: rev.doc, words: count(rev.doc.content) };
  }
  const [draft, revs] = await Promise.all([getDraft(env, id), listRevisions(env, id)]);
  if (!draft) throw new HttpError(404, "That draft no longer exists — it may have been published or deleted.");
  return {
    kind: "draft", days: KEEP_DAYS,
    versions: [
      { v: "", at: draft.updatedAt, what: "Saved", by: draft.updatedBy, current: true, words: count(draft.doc.content) },
      ...revs.map((r) => ({ v: r.v, at: r.at || "", what: "Saved", by: r.by || "", current: false, words: r.words ?? null })),
    ],
  };
});
