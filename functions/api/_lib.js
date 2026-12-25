// Shared helpers for the admin editor's API (Cloudflare Pages Functions).
// Pure logic only — no network — so it runs unchanged in the local dev server
// (scripts/admin-dev-plugin.mjs) and in tests.

export const CATEGORIES = ["Entertainment", "Lifestyle", "Business", "Health And Beauty", "Top 10", "Food", "Fashion"];
export const UPLOADS = "https://therecapreport.com/wp-content/uploads/";
// Shown wherever an article has no cover photo yet ("text now, pictures later").
export const PLACEHOLDER_COVER = `${UPLOADS}site/cover-placeholder.jpg`;
export const DEFAULT_BYLINE = "The Recap Report";

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** An error whose message is safe and useful to show a journalist. */
export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** Wrap a handler: JSON in/out, HttpError -> its status, anything else -> 502 with a plain message. */
export const handler = (fn) => async (context) => {
  try {
    const out = await fn(context);
    return out instanceof Response ? out : json(out);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra, ...(e.extra?.github ? { canConnect: context.data?.role === "owner" } : {}) }, e.status);
    console.error(e);
    return json({ error: "Something went wrong on our side. Your work is still in the editor — try again in a moment.", detail: String(e?.message || e).slice(0, 300) }, 502);
  }
};

export async function readBody(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Bad request.");
  }
}

// ---------------------------------------------------------------- text utils

const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
export const plainText = (html) =>
  String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITY[m])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/\s+/g, " ")
    .trim();

export const readTime = (html) => `${Math.max(1, Math.round(plainText(html).split(" ").filter(Boolean).length / 200))} min read`;

export function slugify(title) {
  let s = String(title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’‘`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length > 110) s = s.slice(0, 110).replace(/-[^-]*$/, "");
  return s || "article";
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Calendar date in US Eastern time (the newsroom's clock), as { y, m, d }. */
export function easternToday(now = new Date()) {
  const [m, d, y] = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" })
    .format(now)
    .split("/")
    .map(Number);
  return { y, m, d };
}
export const longDate = ({ y, m, d }) => `${MONTHS[m - 1]} ${d}, ${y}`;
/** Accepts "2026-12-22" (date picker) or "December 22, 2026"; returns the site's long form, or null. */
export function normalizeDate(input) {
  const s = String(input || "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 ? longDate({ y: +m[1], m: +m[2], d: +m[3] }) : null;
  m = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const i = MONTHS.findIndex((x) => x.toLowerCase() === m[1].toLowerCase());
    return i >= 0 && +m[2] >= 1 && +m[2] <= 31 ? longDate({ y: +m[3], m: i + 1, d: +m[2] }) : null;
  }
  return null;
}

// ------------------------------------------------------------ HTML sanitizer
// Journalists are signed-in and trusted, but article HTML is baked into the
// pre-rendered pages untouched, so the server only ever stores an allowlist:
// tags and attributes are rebuilt from scratch, never passed through.

const TAGS = new Set("p h2 h3 h4 strong b em i u s a ul ol li blockquote br hr img figure figcaption span div sub sup".split(" "));
const VOID = new Set(["br", "hr", "img"]);
const GLOBAL_ATTRS = new Set(["class", "style", "id", "aria-describedby"]);
const TAG_ATTRS = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "srcset", "sizes", "loading", "decoding", "fetchpriority", "title"]),
};
const SAFE_URL = /^(https?:\/\/|mailto:|tel:|\/|#)/i;
const escAttr = (v) => v.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function cleanAttrs(tag, raw) {
  let out = "";
  const seen = new Set();
  for (const m of raw.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (seen.has(name)) continue;
    const ok = GLOBAL_ATTRS.has(name) || TAG_ATTRS[tag]?.has(name) || /^data-[a-z0-9-]+$/.test(name);
    if (!ok) continue;
    if ((name === "href" || name === "src") && !SAFE_URL.test(value.trim())) continue;
    if (name === "style" && /url\s*\(|expression|javascript:|@import|behavior\s*:/i.test(value)) continue;
    seen.add(name);
    out += ` ${name}="${escAttr(value)}"`;
  }
  if (tag === "a" && /target="_blank"/.test(out) && !seen.has("rel")) out += ' rel="noopener noreferrer"';
  return out;
}

export function sanitizeHtml(input) {
  const html = String(input || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[^>]*>/gi, "");
  const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  const text = (t) => t.replace(/</g, "&lt;");
  let out = "", last = 0, m;
  while ((m = TAG.exec(html))) {
    out += text(html.slice(last, m.index));
    last = TAG.lastIndex;
    const tag = m[2].toLowerCase();
    if (!TAGS.has(tag)) continue; // unknown tag: drop the tag, keep its text
    if (m[1]) { if (!VOID.has(tag)) out += `</${tag}>`; continue; }
    out += `<${tag}${cleanAttrs(tag, m[3].replace(/\/\s*$/, ""))}>`;
  }
  // Blank spacer paragraphs (Enter pressed twice, or pasted from Word) would
  // show as uneven gaps on the article page.
  return (out + text(html.slice(last))).replace(EMPTY_BLOCK, "").trim();
}
const EMPTY_BLOCK = /<(p|h[1-6])(?:\s[^>]*)?>(?:\s|&nbsp;|\u00a0|<br\s*\/?>)*<\/\1>/gi;

/** Site-relative image paths ("2026/12/photo.jpg") referenced by cover + body. */
export function imageRefs(...htmlOrUrls) {
  const refs = new Set();
  for (const s of htmlOrUrls) {
    for (const m of String(s || "").matchAll(/https:\/\/therecapreport\.com\/wp-content\/uploads\/([^\s"'\\<>)]+)/g)) {
      try { refs.add(decodeURIComponent(m[1])); } catch { refs.add(m[1]); }
    }
  }
  return [...refs];
}
export const variant800 = (rel) => rel.replace(/\.(png|jpe?g)$/i, "-800.$1");
export const hasVariant = (rel) => /\.(png|jpe?g)$/i.test(rel);

// ------------------------------------------------------------ the doc model
// A "doc" is what the editor edits; drafts store it as-is, and publishing
// turns it into the article JSON the site reads (content/articles/<slug>.json).

export function cleanDoc(input, { sanitize = true } = {}) {
  const d = input && typeof input === "object" ? input : {};
  const str = (v, max) => String(v ?? "").trim().slice(0, max);
  const cats = [...new Set((Array.isArray(d.categories) ? d.categories : []).filter((c) => CATEGORIES.includes(c)))];
  const category = CATEGORIES.includes(d.category) ? d.category : "";
  const content = String(d.content ?? "");
  if (content.length > 600_000) throw new HttpError(413, "This article is too long to save (over 600,000 characters).");
  const image = str(d.image, 500);
  return {
    title: str(d.title, 250),
    category,
    categories: category ? [category, ...cats.filter((c) => c !== category)] : cats,
    byline: str(d.byline, 80),
    date: str(d.date, 40),
    image: image.startsWith(UPLOADS) ? image : "",
    content: sanitize ? sanitizeHtml(content) : content,
  };
}

/** Editor doc for an existing article file. */
export const docFromArticle = (a) => ({
  title: a.title || "",
  category: a.category || "",
  categories: a.categories || [],
  byline: a.author?.name || "",
  date: a.date || "",
  image: a.image === PLACEHOLDER_COVER ? "" : a.image || "",
  content: a.content || "",
});

/** Reasons an article can't go live yet (empty list = good to publish). */
export function publishProblems(doc) {
  const p = [];
  if (!doc.title) p.push("Add a headline.");
  if (!doc.category) p.push("Choose a category.");
  if (!plainText(doc.content)) p.push("Write the article text.");
  if (doc.date && !normalizeDate(doc.date)) p.push("The date isn't valid.");
  return p;
}

/** Build the article JSON for the site. `prev` is the existing file when updating. */
export function articleFromDoc(doc, { prev, slug, id, now = new Date() }) {
  // An existing article keeps its date unless the editor changed it (even an
  // empty one — re-dating an old story would jump it to the top of the homepage).
  const date = normalizeDate(doc.date) || (prev ? prev.date ?? "" : longDate(easternToday(now)));
  const byline = doc.byline && doc.byline !== DEFAULT_BYLINE ? doc.byline : "";
  const a = {
    ...(prev || {}),
    id: prev?.id || id,
    title: doc.title,
    excerpt: prev?.excerpt ?? "...",
    category: doc.category,
    categories: doc.categories,
    // No cover yet -> the branded placeholder (an old article that never had one keeps what it had).
    image: doc.image || (prev && !prev.image ? "" : PLACEHOLDER_COVER),
    slug,
    date,
    readTime: readTime(doc.content),
    publishedAt: prev ? prev.publishedAt : now.toISOString(),
    updatedAt: prev ? now.toISOString() : undefined,
    content: doc.content,
  };
  if (byline) a.author = { name: byline };
  else delete a.author;
  // Stable key order (content last) keeps the files readable and diffs small.
  const order = ["id", "title", "excerpt", "category", "categories", "image", "slug", "date", "readTime", "author", "publishedAt", "updatedAt"];
  const out = {};
  for (const k of order) if (a[k] !== undefined) out[k] = a[k];
  for (const k of Object.keys(a)) if (!(k in out) && k !== "content" && a[k] !== undefined) out[k] = a[k];
  out.content = a.content;
  return out;
}

export const articleFile = (slug) => `content/articles/${slug}.json`;
export const requestFile = (id) => `content/requests/${id}.json`;
export const serialize = (obj) => JSON.stringify(obj, null, 2) + "\n";
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Git's blob id for a text file — lets us hand back the new version without another request. */
export async function blobSha(text) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const digest = await crypto.subtle.digest("SHA-1", all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isSlug = (s) => typeof s === "string" && /^[a-z0-9-]{1,160}$/.test(s);
export const isSha = (s) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
export const isId = (s) => typeof s === "string" && /^[a-z0-9]{6,24}$/.test(s);
export const isImagePath = (s) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._ ()\/-]{0,200}$/.test(s) && !s.includes("..");
