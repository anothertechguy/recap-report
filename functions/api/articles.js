// GET /api/articles — everything the dashboard shows: published articles,
// drafts, drafts waiting on the desk, and recent activity.
import { handler, DEFAULT_BYLINE } from "./_lib.js";
import { repoFor } from "./_github.js";
import { listDrafts, listRequests, deleteRequest, recentActivity } from "./_drafts.js";

const titleFromSlug = (slug) => slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

export const onRequestGet = handler(async ({ env, data }) => {
  const repo = repoFor(env);
  const [files, waiting, drafts, markers, activity] = await Promise.all([
    repo.readFolder("content/articles"),
    repo.readFolder("content/requests"),
    listDrafts(env),
    listRequests(env),
    recentActivity(env),
  ]);

  const published = files
    .map((f) => {
      const slug = f.name.replace(/\.json$/, "");
      const a = f.data;
      return a
        ? { slug, title: a.title, date: a.date || "", category: a.category, byline: a.author?.name || DEFAULT_BYLINE, updatedAt: a.updatedAt || a.publishedAt || "", publishedAt: a.publishedAt || "" }
        : { slug, title: titleFromSlug(slug), date: "", category: "", byline: "", updatedAt: "", publishedAt: "" };
    })
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0) || String(b.publishedAt).localeCompare(String(a.publishedAt)));

  // A request disappears from the repo once the desk has turned it into an article.
  const open = new Set(waiting.map((f) => f.name.replace(/\.json$/, "")));
  const requests = [];
  for (const m of markers) {
    if (open.has(m.id)) requests.push(m);
    else deleteRequest(env, m.id).catch(() => {});
  }

  return { me: data.user, published, drafts, requests, activity };
});
