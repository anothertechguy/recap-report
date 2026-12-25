// Thin client for the editor's API (functions/api/*). Every failure becomes an
// ApiError whose message is written for a journalist, not a developer.

export const CATEGORIES = ["Entertainment", "Lifestyle", "Business", "Health And Beauty", "Top 10", "Food", "Fashion"];
export const UPLOADS = "https://therecapreport.com/wp-content/uploads/";

export interface Doc {
  title: string;
  category: string;
  categories: string[];
  byline: string;
  date: string;
  image: string;
  content: string;
}
export const emptyDoc = (): Doc => ({ title: "", category: "", categories: [], byline: "", date: "", image: "", content: "" });

export interface PublishedRow { slug: string; title: string; date: string; category: string; byline: string; updatedAt: string }
export interface DraftRow { id: string; title?: string; updatedAt?: string; updatedBy?: string; originSlug?: string }
export interface RequestRow { id: string; title?: string; at?: string; by?: string }
export interface TrashRow { id: string; title?: string; deletedAt?: string; deletedBy?: string }
/** One earlier version of an article or draft (see History.tsx). */
export interface Version { v: string; at: string; what: string; by: string; current: boolean; gone?: boolean; words?: number | null }
export interface ActivityRow { at: string; user: string; action: string; title: string }
export interface Overview { me: string; role: "owner" | "writer"; githubExpires?: string; published: PublishedRow[]; drafts: DraftRow[]; requests: RequestRow[]; trash: TrashRow[]; trashDays: number; activity: ActivityRow[] }
export interface Person { id: string; name: string; role: "owner" | "writer"; createdAt: string; you: boolean }
export interface GitHubLink { connected: boolean; source: "" | "editor" | "cloudflare"; expires: string; at: string; overridden?: boolean }
export interface Team { me: string; role: "owner" | "writer"; people: Person[]; linkDays: number }

export type Loaded =
  | { kind: "published"; slug: string; doc: Doc; version: string; meta: { date: string; publishedAt: string; updatedAt: string } }
  | { kind: "draft"; id: string; doc: Doc; version: number; meta: { updatedAt: string; updatedBy: string; originSlug: string } };

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any = {}) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown, opts: { keepalive?: boolean } = {}): Promise<T> {
  let res: Response;
  try {
    const text = body === undefined ? "" : JSON.stringify(body);
    // keepalive lets a save finish after the page is closed; browsers only allow it for small requests.
    const keepalive = !!opts.keepalive && text.length < 60_000;
    res = await fetch(path, body === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: text, keepalive });
  } catch {
    throw new ApiError(0, "Couldn't reach the site. Check your internet connection and try again. Your work on this page is safe.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !data) {
    if (res.status === 401 && data?.signedOut) throw new ApiError(401, "You're signed out on this browser. Ask for a new sign-in link, open it in another tab, then come back here and save again — your work on this page is safe.", data);
    throw new ApiError(res.status, data?.error || "Something went wrong. Please try again.", data || {});
  }
  return data as T;
}

export const api = {
  overview: () => call<Overview>("/api/articles"),
  load: (target: { slug: string } | { draft: string }) =>
    call<Loaded>("slug" in target ? `/api/article?slug=${encodeURIComponent(target.slug)}` : `/api/article?draft=${encodeURIComponent(target.draft)}`),
  save: (body: { id?: string; doc: Doc; baseVersion?: number; force?: boolean }, opts?: { keepalive?: boolean }) => call<{ id: string; version: number; updatedAt: string }>("/api/save", body, opts),
  publish: (body: { draftId?: string; slug?: string; doc: Doc; baseVersion?: string; force?: boolean }) => call<{ slug: string; sha: string; version: string }>("/api/publish", body),
  unpublish: (slug: string) => call<{ draftId: string; sha: string }>("/api/unpublish", { slug }),
  remove: (id: string) => call<{ ok: true; days: number }>("/api/delete", { id }),
  untrash: (id: string) => call<{ id: string }>("/api/restore", { trash: id }),
  history: (t: { slug: string } | { draft: string }) =>
    call<{ kind: "published" | "draft"; versions: Version[]; days?: number }>("slug" in t ? `/api/history?slug=${encodeURIComponent(t.slug)}` : `/api/history?draft=${encodeURIComponent(t.draft)}`),
  version: (t: { slug: string } | { draft: string }, v: string) =>
    call<{ doc: Doc; words: number }>(("slug" in t ? `/api/history?slug=${encodeURIComponent(t.slug)}` : `/api/history?draft=${encodeURIComponent(t.draft)}`) + `&v=${encodeURIComponent(v)}`),
  restoreArticle: (body: { slug: string; v: string; baseVersion?: string; force?: boolean }) => call<{ slug: string; sha: string; version: string; doc: Doc }>("/api/restore", body),
  restoreDraft: (id: string, v: string) => call<{ id: string; version: number; doc: Doc; updatedAt: string }>("/api/restore", { draft: id, v }),
  request: (body: { draftId?: string; doc: Doc; note: string }) => call<{ ok: true; id: string }>("/api/request", body),
  upload: (body: { name: string; full: string; small: string }) => call<{ url: string; rel: string }>("/api/upload", body),
  image: (rel: string) => call<{ dataUrl: string }>(`/api/image?p=${encodeURIComponent(rel)}`),
  login: (body: { token: string } | { ownerKey: string; name: string }) => call<{ ok: true; me: string; role: string }>("/api/login", body),
  logout: () => call<{ ok: true }>("/api/logout", {}),
  team: () => call<Team>("/api/people"),
  github: () => call<GitHubLink>("/api/github"),
  connectGithub: (token: string) => call<GitHubLink>("/api/github", { token }),
  addPerson: (name: string, owner: boolean) => call<{ person: Person; token: string }>("/api/people", { action: "add", name, owner }),
  signInLink: (id?: string) => call<{ person: { id: string; name: string }; token: string }>("/api/people", { action: "link", id }),
  removePerson: (id: string) => call<{ ok: true }>("/api/people", { action: "remove", id }),
  status: (sha: string) => call<{ state: "live" | "building" | "failed" | "unknown" }>(`/api/status?sha=${sha}`),
};

// ---- dates: the site stores "December 22, 2026"; <input type="date"> wants 2026-12-22
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function toIsoDate(long: string): string {
  const m = long.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (!m) return "";
  const i = MONTHS.findIndex((x) => x.toLowerCase() === m[1].toLowerCase());
  return i < 0 ? "" : `${m[3]}-${String(i + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}
export function toLongDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : "";
}
export function ago(iso?: string): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} day${s >= 2 * 86400 ? "s" : ""} ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
export const who = (name?: string) => (name ? name.split("@")[0] : "");
/** The address a sign-in link token is opened at. The token sits after the #, which browsers never send to any server or log. */
export const joinUrl = (token: string) => `${location.origin}${location.pathname}#/join/${token}`;

// ---- Draft storage can take up to a minute to show a change in its listing.
// The dashboard overlays what this browser just did so a draft you saved is
// there when you go back, and one you published or deleted is not.
const RECENT_KEY = "rr-recent-drafts";
const RECENT_MS = 120_000;
type Recent = { saved: Record<string, DraftRow & { t: number }>; removed: Record<string, number>; trashed: Record<string, TrashRow & { t: number }>; untrashed: Record<string, number> };
const readRecent = (): Recent => {
  try {
    const r = JSON.parse(sessionStorage.getItem(RECENT_KEY) || "null") as Recent | null;
    if (r?.saved && r?.removed) return { ...r, trashed: r.trashed || {}, untrashed: r.untrashed || {} };
  } catch { /* fall through */ }
  return { saved: {}, removed: {}, trashed: {}, untrashed: {} };
};
const writeRecent = (r: Recent) => { try { sessionStorage.setItem(RECENT_KEY, JSON.stringify(r)); } catch { /* fine */ } };
// Who made a change is read from the activity log, whose listing can run a minute behind. A change
// made from this browser is known at once, so "Earlier versions" can say "you" straight away.
const MINE_KEY = "rr-my-changes";
const readMine = (): Record<string, number> => { try { return JSON.parse(sessionStorage.getItem(MINE_KEY) || "{}") || {}; } catch { return {}; } };
export function noteMyChange(sha: string) {
  const now = Date.now(), m = readMine();
  for (const k of Object.keys(m)) if (now - m[k] > 600_000) delete m[k];
  m[sha] = now;
  try { sessionStorage.setItem(MINE_KEY, JSON.stringify(m)); } catch { /* fine */ }
}
export const madeHere = (sha: string) => Date.now() - (readMine()[sha] || 0) < 600_000;

/** Fired when the lists above change after the front page has already loaded (a save that finished late). */
export const DRAFTS_CHANGED = "rr:drafts-changed";
export function noteDraftSaved(row: DraftRow) {
  const r = readRecent();
  r.saved[row.id] = { ...row, t: Date.now() };
  delete r.removed[row.id];
  writeRecent(r);
}
export function noteDraftRemoved(id: string) {
  const r = readRecent();
  delete r.saved[id];
  r.removed[id] = Date.now();
  writeRecent(r);
}
/** A draft this browser just moved to the trash / took back out of it. */
export function noteDraftTrashed(row: TrashRow) {
  const r = readRecent();
  delete r.saved[row.id]; delete r.untrashed[row.id];
  r.removed[row.id] = Date.now();
  r.trashed[row.id] = { ...row, t: Date.now() };
  writeRecent(r);
}
export function noteDraftUntrashed(row: DraftRow) {
  const r = readRecent();
  delete r.trashed[row.id]; delete r.removed[row.id];
  r.untrashed[row.id] = Date.now();
  r.saved[row.id] = { ...row, t: Date.now() };
  writeRecent(r);
}
export function withRecentTrash(trash: TrashRow[]): TrashRow[] {
  const r = readRecent(), now = Date.now();
  const out = trash.filter((d) => !(r.untrashed[d.id] && now - r.untrashed[d.id] < RECENT_MS));
  for (const { t, ...row } of Object.values(r.trashed)) if (now - t < RECENT_MS && !out.some((d) => d.id === row.id)) out.unshift(row);
  return out;
}
export function withRecentDrafts(drafts: DraftRow[]): DraftRow[] {
  const r = readRecent(), now = Date.now();
  const out = drafts.filter((d) => !(r.removed[d.id] && now - r.removed[d.id] < RECENT_MS));
  for (const s of Object.values(r.saved)) {
    if (now - s.t > RECENT_MS) continue;
    const i = out.findIndex((d) => d.id === s.id);
    const { t, ...row } = s;
    if (i < 0) out.unshift(row);
    else if (String(out[i].updatedAt || "") < String(row.updatedAt || "")) out[i] = row;
  }
  return out;
}

// ---- The same for the Team page: someone you just added (or removed) shows
// correctly even if storage hasn't caught up with its listing yet.
const PEOPLE_KEY = "rr-recent-people";
type RecentPeople = { added: Record<string, Person & { t: number }>; removed: Record<string, number> };
const readPeople = (): RecentPeople => {
  try {
    const r = JSON.parse(sessionStorage.getItem(PEOPLE_KEY) || "null") as RecentPeople | null;
    if (r?.added && r?.removed) return r;
  } catch { /* fall through */ }
  return { added: {}, removed: {} };
};
const writePeople = (r: RecentPeople) => { try { sessionStorage.setItem(PEOPLE_KEY, JSON.stringify(r)); } catch { /* fine */ } };
export function notePersonAdded(person: Person) { const r = readPeople(); r.added[person.id] = { ...person, t: Date.now() }; delete r.removed[person.id]; writePeople(r); }
export function notePersonRemoved(id: string) { const r = readPeople(); delete r.added[id]; r.removed[id] = Date.now(); writePeople(r); }
export function withRecentPeople(people: Person[]): Person[] {
  const r = readPeople(), now = Date.now();
  for (const [id, p] of Object.entries(r.added)) if (now - p.t > RECENT_MS) delete r.added[id];
  for (const [id, t] of Object.entries(r.removed)) if (now - t > RECENT_MS) delete r.removed[id];
  writePeople(r);
  const out = people.filter((p) => !(p.id in r.removed));
  for (const { t: _t, ...p } of Object.values(r.added)) if (!out.some((x) => x.id === p.id)) out.push(p);
  return out;
}
