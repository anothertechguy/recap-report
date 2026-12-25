#!/usr/bin/env node
/* Tests for the editor's server side (functions/api) — plain Node, no test
   framework:   node scripts/test-admin-api.mjs
   Runs the real endpoint code against an in-memory stand-in for Cloudflare KV
   and an in-memory model of GitHub's Git Data API (same shapes and the same
   "not a fast forward" refusal), so the publish logic — including two people
   publishing at once — is exercised without touching the network. */
import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const api = (f) => import(pathToFileURL(path.resolve("functions/api", f)).href);
const lib = await api("_lib.js");
const { githubRepo, REPO } = await api("_github.js");
const ep = {};
for (const n of ["articles", "article", "save", "upload", "image", "publish", "unpublish", "delete", "request", "status", "login", "logout", "people", "github", "history", "restore"]) ep[n] = await api(`${n}.js`);

let failed = 0, passed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.error("  ✗ " + msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}\n      got:      ${JSON.stringify(a)}\n      expected: ${JSON.stringify(b)}`);
const section = (name) => console.log(name);

// ------------------------------------------------------------ fake services
function fakeKV() {
  const m = new Map();
  return {
    m,
    async get(k, type = "text") { const e = m.get(k); return !e ? null : type === "json" ? JSON.parse(e.value) : e.value; },
    async getWithMetadata(k, type = "text") { return { value: await this.get(k, type), metadata: m.get(k)?.metadata ?? null }; },
    async put(k, value, o = {}) { m.set(k, { value: String(value), metadata: o.metadata, ttl: o.expirationTtl }); },
    async delete(k) { m.delete(k); },
    lists: 0,
    async list({ prefix = "", limit = 1000 } = {}) { this.lists++; const keys = [...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((name) => ({ name, metadata: m.get(name).metadata })); return { keys, list_complete: true }; },
  };
}

function fakeGitHub(initialFiles = {}) {
  const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
  const blobs = new Map(), trees = new Map(), commits = new Map(), refs = new Map();
  const log = [];
  const addBlob = (buf) => { const sha = crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex"); blobs.set(sha, buf); return sha; };
  const addTree = (map) => { const sha = sha1("tree" + JSON.stringify([...map].sort())); trees.set(sha, map); return sha; };
  const addCommit = (tree, parents, message) => { const sha = sha1("commit" + tree + parents.join() + message + commits.size); commits.set(sha, { tree, parents, message, at: new Date(Date.UTC(2026, 0, 1) + commits.size * 3600_000).toISOString() }); return sha; };
  const t0 = new Map(Object.entries(initialFiles).map(([p, text]) => [p, addBlob(Buffer.from(text))]));
  refs.set("main", addCommit(addTree(t0), [], "initial"));
  const isAncestor = (a, of) => { for (let c = of; c; c = commits.get(c).parents[0]) if (c === a) return true; return false; };
  const j = (data, status = 200) => new Response(JSON.stringify(data), { status });

  async function fetchImpl(url, init = {}) {
    const u = new URL(url), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
    const p = u.pathname.replace(`/repos/${REPO}`, "");
    log.push(`${method} ${p}`);
    let m;
    if (u.pathname === "/graphql") {
      const [branch, dir] = body.variables.expr.split(":");
      const files = trees.get(commits.get(refs.get(branch)).tree);
      const entries = [...files].filter(([f]) => f.startsWith(dir + "/")).map(([f, oid]) => ({ name: f.slice(dir.length + 1), oid, object: { text: blobs.get(oid).toString("utf8"), isTruncated: false } }));
      return j({ data: { repository: { object: entries.length ? { entries } : null } } });
    }
    if ((m = p.match(/^\/git\/ref\/heads\/(.+)$/))) return refs.has(decodeURIComponent(m[1])) ? j({ object: { sha: refs.get(decodeURIComponent(m[1])) } }) : j({ message: "Not Found" }, 404);
    if ((m = p.match(/^\/git\/trees\/([0-9a-f]+)$/))) { const c = commits.get(m[1]); return j({ sha: c.tree, tree: [...trees.get(c.tree)].map(([path, sha]) => ({ path, sha, type: "blob", mode: "100644" })) }); }
    if (p === "/git/blobs" && method === "POST") return j({ sha: addBlob(Buffer.from(body.content, body.encoding === "base64" ? "base64" : "utf8")) }, 201);
    if (p === "/git/trees" && method === "POST") {
      const next = new Map(trees.get(body.base_tree));
      for (const e of body.tree) { if (e.sha === null) next.delete(e.path); else next.set(e.path, e.sha ?? addBlob(Buffer.from(e.content, "utf8"))); }
      return j({ sha: addTree(next) }, 201);
    }
    if (p === "/git/commits" && method === "POST") return j({ sha: addCommit(body.tree, body.parents, body.message) }, 201);
    if ((m = p.match(/^\/git\/refs\/heads\/(.+)$/)) && method === "PATCH") {
      const b = decodeURIComponent(m[1]);
      if (!isAncestor(refs.get(b), body.sha)) return j({ message: "Update is not a fast forward" }, 422);
      refs.set(b, body.sha);
      return j({ object: { sha: body.sha } });
    }
    if (p === "/commits") { // the commits that changed one file, newest first
      const file = u.searchParams.get("path"), out = [];
      for (let c = refs.get(u.searchParams.get("sha")); c; c = commits.get(c).parents[0]) {
        const { tree, parents, message, at } = commits.get(c);
        const before = parents[0] ? trees.get(commits.get(parents[0]).tree).get(file) : undefined;
        if (trees.get(tree).get(file) !== before) out.push({ sha: c, commit: { message, committer: { date: at } } });
      }
      return j(out.slice(0, +u.searchParams.get("per_page") || 30));
    }
    if ((m = p.match(/^\/contents\/(.+)$/))) {
      const ref = u.searchParams.get("ref");
      const files = trees.get(commits.get(commits.has(ref) ? ref : refs.get(ref)).tree);
      const sha = files.get(decodeURIComponent(m[1]));
      return sha ? j({ sha, content: blobs.get(sha).toString("base64").replace(/(.{60})/g, "$1\n") }) : j({ message: "Not Found" }, 404);
    }
    if ((m = p.match(/^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/))) return j({ status: m[1] === m[2] ? "identical" : isAncestor(m[1], m[2]) ? "ahead" : "behind" });
    if (/\/check-runs/.test(p)) return j({ check_runs: [] });
    return j({ message: "unhandled " + method + " " + p }, 500);
  }
  const files = () => trees.get(commits.get(refs.get("main")).tree);
  const read = (p) => { const sha = files().get(p); return sha ? blobs.get(sha).toString("utf8") : null; };
  return { fetchImpl, log, files, read, head: () => refs.get("main"), commits, history: () => { const out = []; for (let c = refs.get("main"); c; c = commits.get(c).parents[0]) out.push(commits.get(c).message); return out; } };
}

const JPEG = "/9j/4AAQSkZJRgABAQ" + "A".repeat(200);
const seed = {
  "content/articles/old-story.json": lib.serialize({ id: "7", title: "Old Story", excerpt: "...", category: "Business", categories: ["Business"], image: `${lib.UPLOADS}2025/05/old.jpg`, slug: "old-story", date: "May 2, 2025", readTime: "3 min read", publishedAt: "2025-05-02T12:00:00.000Z", content: '<p class="x" data-start="1">Legacy <b>text</b></p>' }),
  "public/images/2025/05/old.jpg": "x", "public/images/2025/05/old-800.jpg": "x",
  "public/images/site/cover-placeholder.jpg": "x", "public/images/site/cover-placeholder-800.jpg": "x",
};
function world() {
  const gh = fakeGitHub(seed), kv = fakeKV();
  const env = { DRAFTS: kv, GITHUB_TOKEN: "t", ASSETS: { fetch: async () => new Response(JSON.stringify({ commit: gh.head() })) } };
  env.__REPO = githubRepo(env, gh.fetchImpl);
  const call = async (name, user, { body, query = "" } = {}) => {
    const request = new Request(`https://x.test/api/${name}${query}`, body ? { method: "POST", body: JSON.stringify(body) } : {});
    const res = await (body ? ep[name].onRequestPost : ep[name].onRequestGet)({ request, env, data: { user } });
    return { status: res.status, ...(await res.json()) };
  };
  return { gh, kv, env, call };
}
const doc = (over = {}) => ({ title: "A New Story", category: "Lifestyle", categories: ["Lifestyle"], byline: "", date: "", image: "", content: "<p>Hello world.</p>", ...over });

// ------------------------------------------------------------------- tests
section("sanitizer");
{
  const s = lib.sanitizeHtml;
  eq(s('<p>Hi<script>alert(1)</script> there</p>'), "<p>Hi there</p>", "script and its contents are removed");
  eq(s('<p onclick="x()" class="a">t</p>'), '<p class="a">t</p>', "event handlers are dropped");
  eq(s('<a href="javascript:alert(1)">x</a>'), "<a>x</a>", "javascript: links lose their href");
  eq(s('<a href="https://a.com" target="_blank">x</a>'), '<a href="https://a.com" target="_blank" rel="noopener noreferrer">x</a>', "new-tab links get rel=noopener");
  eq(s('<img src="data:image/png;base64,AAA" alt="a">'), '<img alt="a">', "data: image sources are dropped");
  eq(s('<img src=x onerror=alert(1)>'), "<img>", "unquoted handler on an img is dropped");
  eq(s('<p style="background:url(http://e/x)">t</p>'), "<p>t</p>", "styles that load URLs are dropped");
  eq(s('<iframe src="https://e"></iframe><p>t</p>'), "<p>t</p>", "iframes are removed");
  eq(s('<font color="red">red</font> <marquee>m</marquee>'), "red m", "unknown tags are unwrapped, text kept");
  eq(s("<p>1 < 2 and <3</p>"), "<p>1 &lt; 2 and &lt;3</p>", "stray < is escaped");
  eq(s("<p>a</p><!-- c --><p>b</p>"), "<p>a</p><p>b</p>", "comments are removed");
  eq(s("<p>a</p><p></p><p>&nbsp;</p><p> <br> </p><p><br/></p><h2>\u00a0</h2><p>b</p>"), "<p>a</p><p>b</p>", "blank spacer paragraphs (Enter pressed twice, Word pastes) are removed");
  eq(s('<p><img src="https://therecapreport.com/wp-content/uploads/2026/12/a.jpg" alt=""></p><p>0</p><p>&amp;</p><ul><li><p>x</p></li></ul>'), '<p><img src="https://therecapreport.com/wp-content/uploads/2026/12/a.jpg" alt=""></p><p>0</p><p>&amp;</p><ul><li><p>x</p></li></ul>', "…but a paragraph holding only a photo, a digit or a symbol is not blank");
  const good = '<figure class="rr-photo"><img class="inline-figure" loading="lazy" decoding="async" src="https://therecapreport.com/wp-content/uploads/2026/12/a-b1c2d.jpg" alt="A &amp; B"><figcaption>Cap</figcaption></figure><h2>S</h2><p><strong>b</strong> <em>i</em> <u>u</u><br></p><ul><li>x</li></ul><blockquote><p>q</p></blockquote>';
  eq(s(good), good, "everything the editor produces passes through unchanged");
  eq(s(s('<p class="a" data-x="1" style="width: 285px">t</p>')), '<p class="a" data-x="1" style="width: 285px">t</p>', "sanitizing is stable when repeated");
  eq(s('<IMG SRC="https://a/b.jpg"><SCRIPT>x</SCRIPT>'), '<img src="https://a/b.jpg">', "upper-case tags are handled");
  eq(s('<svg><script>x</script></svg><p>t</p>'), "<p>t</p>", "svg is removed");
}

section("text helpers");
{
  eq(lib.slugify("“They Didn’t Listen”: Why So Many Black Patients Leave"), "they-didnt-listen-why-so-many-black-patients-leave", "slugify matches the site's existing slugs");
  eq(lib.slugify("Café & Crème — 100%!"), "cafe-and-creme-100", "slugify handles accents and symbols");
  eq(lib.slugify("   "), "article", "empty titles still get a slug");
  ok(lib.slugify("word ".repeat(60)).length <= 110, "long slugs are capped");
  eq(lib.normalizeDate("2026-12-05"), "December 5, 2026", "date picker value -> site format");
  eq(lib.normalizeDate("december 5 2026"), "December 5, 2026", "long dates are normalized");
  eq(lib.normalizeDate("2026-13-40"), null, "impossible dates are rejected");
  eq(lib.readTime("<p>" + "word ".repeat(900) + "</p>"), "5 min read", "read time = words / 200");
  eq(lib.readTime("<p>short</p>"), "1 min read", "read time is at least 1 minute");
  eq(lib.imageRefs(`${lib.UPLOADS}2026/12/a.jpg`, `<img src="${lib.UPLOADS}2026/12/b%20c.jpg"> <img src="https://other.com/x.jpg">`), ["2026/12/a.jpg", "2026/12/b c.jpg"], "image refs: only this site's uploads, decoded");
  eq(lib.easternToday(new Date("2026-12-22T03:00:00Z")), { y: 2026, m: 12, d: 21 }, "'today' is the US Eastern date, not UTC");
}

section("article files");
{
  const now = new Date("2026-12-22T15:00:00Z");
  const a = lib.articleFromDoc(lib.cleanDoc(doc({ byline: "Jordan Ellis" })), { slug: "a-new-story", id: "abc123", now });
  eq(Object.keys(a), ["id", "title", "excerpt", "category", "categories", "image", "slug", "date", "readTime", "author", "publishedAt", "content"], "new article: fields in the house order, content last");
  eq([a.date, a.image, a.author, a.excerpt], ["December 22, 2026", lib.PLACEHOLDER_COVER, { name: "Jordan Ellis" }, "..."], "new article: today's date, placeholder cover, byline");
  const prev = JSON.parse(seed["content/articles/old-story.json"]);
  const b = lib.articleFromDoc(lib.cleanDoc({ ...lib.docFromArticle(prev), title: "Old Story, Corrected" }), { prev, slug: prev.slug, id: "zzz", now });
  eq([b.id, b.slug, b.date, b.publishedAt, b.image], ["7", "old-story", "May 2, 2025", prev.publishedAt, prev.image], "update keeps id, address, date, first-published time and cover");
  ok(b.updatedAt === now.toISOString() && !b.author, "update stamps updatedAt; default byline is not stored");
  const undated = lib.articleFromDoc(lib.cleanDoc(doc()), { prev: { id: "23", date: "", image: "", publishedAt: undefined }, slug: "s", id: "x", now });
  eq([undated.date, undated.image], ["", ""], "an old article with no date/cover is not silently re-dated or re-covered");
  eq(lib.publishProblems(lib.cleanDoc(doc({ title: " ", category: "Sports", content: "<p> </p>" }))), ["Add a headline.", "Choose a category.", "Write the article text."], "publish checklist");
  eq(lib.cleanDoc(doc({ category: "Food", categories: ["Fashion", "Food", "Nope", "Fashion"] })).categories, ["Food", "Fashion"], "categories: primary first, valid, de-duplicated");
  eq(lib.cleanDoc(doc({ image: "https://evil.example/x.jpg" })).image, "", "cover must be one of this site's uploads");
}

section("GitHub transactions");
{
  const gh = fakeGitHub(seed);
  const repo = githubRepo({ GITHUB_TOKEN: "t" }, gh.fetchImpl);
  const r1 = await repo.transact(async (files) => ({ message: "one", put: [{ path: "a.txt", text: "héllo ✓\n" }, { path: "img.jpg", base64: Buffer.from("binary").toString("base64") }], result: files.size }));
  eq([gh.read("a.txt"), gh.read("img.jpg"), r1.result, gh.head()], ["héllo ✓\n", "binary", 5, r1.sha], "one commit carries text + binary files");
  eq(await lib.blobSha("héllo ✓\n"), gh.files().get("a.txt"), "blobSha() equals git's blob id");
  eq((await repo.readJson("content/articles/old-story.json")).version, gh.files().get("content/articles/old-story.json"), "readJson version is the blob id");
  eq((await repo.readFolder("content/articles")).map((f) => [f.name, f.data.title]), [["old-story.json", "Old Story"]], "readFolder returns parsed files");
  eq(await repo.readFolder("content/requests"), [], "a folder that doesn't exist yet lists as empty");

  // Two people publish at the same moment.
  let attempts = 0;
  gh.log.length = 0;
  const r2 = await repo.transact(async (files) => {
    if (++attempts === 1) await githubRepo({ GITHUB_TOKEN: "t" }, gh.fetchImpl).transact(async () => ({ message: "rival", put: [{ path: "rival.txt", text: "r" }] }));
    return { message: "mine", put: [{ path: "mine.txt", text: "m" }, { path: "big.jpg", base64: "QUJD" }], result: files.has("rival.txt") };
  });
  eq([attempts, r2.result, gh.read("rival.txt"), gh.read("mine.txt")], [2, true, "r", "m"], "a publish that lands mid-way is kept; ours re-plans on top of it");
  eq(gh.log.filter((l) => l === "POST /git/blobs").length, 1, "the photo is uploaded once, not again on the retry");
  eq(gh.history().slice(0, 3), ["mine", "rival", "one"], "history is linear, nothing overwritten");

  const before = gh.head();
  let err;
  try { await repo.transact(async () => { throw new lib.HttpError(409, "no"); }); } catch (e) { err = e; }
  ok(err?.status === 409 && gh.head() === before, "a plan that refuses writes nothing");
  await repo.transact(async () => ({ message: "del", del: ["a.txt", "never-existed.txt"] }));
  ok(gh.read("a.txt") === null && gh.read("mine.txt") === "m", "deletes work; deleting a missing file is harmless");
  const idle = gh.head();
  await repo.transact(async () => ({ message: "noop", del: ["never-existed.txt"] }));
  eq(gh.head(), idle, "nothing to change -> no empty commit");

  // Someone keeps winning the race: give up politely after 3 tries.
  let hammer = 0, stuck;
  try { await repo.transact(async () => { hammer++; await githubRepo({ GITHUB_TOKEN: "t" }, gh.fetchImpl).transact(async () => ({ message: "r" + hammer, put: [{ path: "r.txt", text: String(hammer) }] })); return { message: "never", put: [{ path: "n.txt", text: "n" }] }; }); } catch (e) { stuck = e; }
  ok(hammer === 3 && stuck?.status === 409 && gh.read("n.txt") === null, "gives up after 3 lost races with a 'press again' message");
  eq([(await repo.isLive(before, gh.head())).state, (await repo.isLive(gh.head(), before)).state, (await repo.isLive(before, "")).state], ["live", "building", "unknown"], "isLive: live once the live build contains the commit");
}

section("drafts");
{
  const { call, kv } = world();
  const a = await call("save", "ann@x.test", { body: { doc: doc({ content: "<p>v1</p><script>x</script>" }) } });
  ok(a.status === 200 && a.version === 1 && lib.isId(a.id), "first save creates the draft");
  eq((await call("article", "bob@x.test", { query: `?draft=${a.id}` })).doc.content, "<p>v1</p>", "a colleague can open it; stored HTML is sanitized");
  const b = await call("save", "bob@x.test", { body: { id: a.id, baseVersion: 1, doc: doc({ content: "<p>bob</p>" }) } });
  eq(b.version, 2, "the colleague saves version 2");
  const c = await call("save", "ann@x.test", { body: { id: a.id, baseVersion: 1, doc: doc({ content: "<p>ann</p>" }) } });
  ok(c.status === 409 && c.conflict.by === "bob@x.test", "saving over a newer version is refused, naming who saved");
  eq((await call("article", "ann@x.test", { query: `?draft=${a.id}` })).doc.content, "<p>bob</p>", "…and the newer version is untouched");
  const d = await call("save", "ann@x.test", { body: { id: a.id, baseVersion: 1, force: true, doc: doc({ content: "<p>ann</p>" }) } });
  eq(d.version, 3, "'Use mine' overrides on purpose");
  kv.lists = 0;
  const list = await call("articles", "ann@x.test");
  eq([list.me, list.drafts.length, list.drafts[0].title, list.drafts[0].updatedBy, list.published.length], ["ann@x.test", 1, "A New Story", "ann@x.test", 1], "dashboard lists drafts and published");
  eq(kv.lists, 1, "a front-page load costs exactly one storage list call (free plan allows 1,000 a day)");
  ok(kv.m.has(`a:draft:${a.id}`), "drafts are stored under the listing prefix");
  eq((await call("save", "ann@x.test", { body: { id: "zzzzzzzz", doc: doc() } })).gone, true, "saving a draft someone deleted says so (text stays in the editor)");
  eq((await call("delete", "ann@x.test", { body: { id: a.id } })).ok, true, "delete");
  ok(![...kv.m.keys()].some((k) => k.startsWith("a:draft:")), "the drafts list is empty again");
  eq((await call("save", "a@x.test", { body: { doc: { ...doc(), content: "x".repeat(600_001) } } })).status, 413, "absurdly large bodies are refused");
  eq((await call("article", "a@x.test", { query: "?draft=../../etc" })).status, 400, "ids are validated");
}

section("photos");
{
  const { call, kv } = world();
  const up = await call("upload", "ann@x.test", { body: { name: "My Big Photo (1).JPG", full: JPEG, small: JPEG } });
  ok(/\/wp-content\/uploads\/\d{4}\/\d{2}\/my-big-photo-1-[a-z0-9]{5}\.jpg$/.test(up.url), "upload gets a clean, unique name: " + up.rel);
  ok(kv.m.has(`img:${up.rel}`) && kv.m.has(`img:${lib.variant800(up.rel)}`), "full-size and 800px copies are held until publish");
  ok((await call("image", "bob@x.test", { query: `?p=${encodeURIComponent(up.rel)}` })).dataUrl.startsWith("data:image/jpeg;base64,/9j/"), "the editor can show an unpublished photo");
  eq((await call("upload", "a@x.test", { body: { name: "x.jpg", full: "PHN2Zz4=", small: JPEG } })).status, 400, "non-JPEG data is refused");
  eq((await call("upload", "a@x.test", { body: { name: "x.jpg", full: JPEG + "A".repeat(4_500_000), small: JPEG } })).status, 413, "oversized uploads are refused");
  eq((await call("image", "a@x.test", { query: "?p=../../secret" })).status, 400, "image paths are validated");
  ok(!(await call("upload", "a@x.test", { body: { name: "sunset-800.jpg", full: JPEG, small: JPEG } })).rel.endsWith("-800.jpg"), "a file named …-800 can't be mistaken for a phone-size copy");
}

section("publish, update, unpublish");
{
  const { call, kv, gh } = world();
  const up = await call("upload", "ann@x.test", { body: { name: "cover.jpg", full: JPEG, small: JPEG } });
  const body = await call("upload", "ann@x.test", { body: { name: "inline.jpg", full: JPEG, small: JPEG } });
  const draft = await call("save", "ann@x.test", { body: { doc: doc() } });

  eq((await call("publish", "ann@x.test", { body: { draftId: draft.id, doc: doc({ title: "", category: "" }) } })).problems, ["Add a headline.", "Choose a category."], "can't publish an unfinished article");
  const head0 = gh.head();
  const miss = await call("publish", "ann@x.test", { body: { draftId: draft.id, doc: doc({ content: `<p>Text.</p><img src="${lib.UPLOADS}2026/12/ghost-abcde.jpg">` }) } });
  ok(miss.status === 400 && /ghost-abcde\.jpg/.test(miss.error) && gh.head() === head0, "a photo that exists nowhere blocks the publish, and nothing is written");

  // text first…
  const p1 = await call("publish", "ann@x.test", { body: { draftId: draft.id, doc: doc() } });
  const file = "content/articles/a-new-story.json";
  let art = JSON.parse(gh.read(file));
  eq([p1.status, p1.slug, art.image, art.title, art.category], [200, "a-new-story", lib.PLACEHOLDER_COVER, "A New Story", "Lifestyle"], "text-only publish goes live with the placeholder cover");
  eq(p1.version, gh.files().get(file), "publish returns the new version");
  ok(!kv.m.has(`a:draft:${draft.id}`), "the draft is gone once published");
  eq(gh.history()[0], "Publish: A New Story", "commit message names the article, not the person");
  ok(!gh.read(file).includes("@"), "no email address is written to the public repo");

  // …pictures later, by a colleague
  const loaded = await call("article", "bob@x.test", { query: "?slug=a-new-story" });
  eq([loaded.kind, loaded.doc.image, loaded.version], ["published", "", p1.version], "opening a live article: placeholder cover reads as 'no cover yet'");
  const withPhotos = { ...loaded.doc, image: up.url, content: `<p>Hello world.</p><img class="inline-figure" src="${body.url}" alt="x">` };
  const p2 = await call("publish", "bob@x.test", { body: { slug: "a-new-story", baseVersion: loaded.version, doc: withPhotos } });
  art = JSON.parse(gh.read(file));
  ok(p2.status === 200 && art.image === up.url && art.content.includes(body.url) && art.publishedAt && art.updatedAt, "update adds cover + body photo, keeps publishedAt, sets updatedAt");
  ok([up.rel, lib.variant800(up.rel), body.rel, lib.variant800(body.rel)].every((r) => gh.files().has(`public/images/${r}`)), "all four image files (2 photos × 2 sizes) are in the same commit");
  ok(![...kv.m.keys()].some((k) => k.startsWith("img:")), "temporary copies are removed after the commit");
  eq(gh.history()[0], "Update: A New Story", "update commit message");

  // Ann still has the pre-photo version open.
  const stale = await call("publish", "ann@x.test", { body: { slug: "a-new-story", baseVersion: p1.version, doc: doc({ title: "Ann's edit" }) } });
  ok(stale.status === 409 && stale.conflict && JSON.parse(gh.read(file)).title === "A New Story", "updating from a stale copy is refused instead of wiping the photos");
  const forced = await call("publish", "ann@x.test", { body: { slug: "a-new-story", baseVersion: p1.version, force: true, doc: { ...withPhotos, title: "Ann's edit" } } });
  ok(forced.status === 200 && JSON.parse(gh.read(file)).title === "Ann's edit" && forced.slug === "a-new-story", "'Use mine' updates; the address doesn't change with the headline");

  // same headline again -> a different address
  const dup = await call("publish", "cy@x.test", { body: { doc: doc() } });
  eq(dup.slug, "a-new-story-2", "a second article with the same headline gets its own address");

  // legacy article: body untouched -> stored byte-for-byte
  const old = await call("article", "ann@x.test", { query: "?slug=old-story" });
  await call("publish", "ann@x.test", { body: { slug: "old-story", baseVersion: old.version, doc: { ...old.doc, title: "Old Story (updated)" } } });
  const oldNow = JSON.parse(gh.read("content/articles/old-story.json"));
  eq([oldNow.content, oldNow.id, oldNow.date, oldNow.title], ['<p class="x" data-start="1">Legacy <b>text</b></p>', "7", "May 2, 2025", "Old Story (updated)"], "editing only the headline of an old article leaves its body exactly as it was");

  // unpublish -> draft -> republish
  const un = await call("unpublish", "bob@x.test", { body: { slug: "a-new-story" } });
  ok(un.status === 200 && gh.read(file) === null, "unpublish removes the article from the site");
  const asDraft = await call("article", "bob@x.test", { query: `?draft=${un.draftId}` });
  eq([asDraft.doc.title, asDraft.doc.image, asDraft.meta.originSlug], ["Ann's edit", up.url, "a-new-story"], "…and keeps everything as a draft");
  eq((await call("article", "bob@x.test", { query: "?slug=a-new-story" })).status, 404, "the live copy is gone");
  eq((await call("publish", "x@x.test", { body: { slug: "a-new-story", baseVersion: p2.version, doc: doc() } })).gone, true, "someone still editing the live copy is told it was unpublished");
  const re = await call("publish", "bob@x.test", { body: { draftId: un.draftId, doc: { ...asDraft.doc, title: "Back Again" } } });
  const back = JSON.parse(gh.read(file));
  eq([re.slug, back.id, back.publishedAt, back.date, back.title], ["a-new-story", art.id, art.publishedAt, art.date, "Back Again"], "republishing restores the same address, id and dates");
  eq((await call("unpublish", "a@x.test", { body: { slug: "nope" } })).status, 404, "unpublishing something that isn't live is a clean 404");

  const st = await call("status", "a@x.test", { query: `?sha=${re.sha}` });
  eq(st.state, "live", "status reports live when the live build is at that commit");
  const acts = (await call("articles", "a@x.test")).activity.map((a) => `${a.user} ${a.action}`);
  ok(acts.includes("bob@x.test unpublished") && acts.includes("ann@x.test published") && acts.includes("bob@x.test updated"), "the activity log records who did what (kept private, outside the repo)");
}

section("fail-safes: earlier versions, putting one back, the trash");
{
  const { call, kv, gh } = world();
  const LONG = "<p>" + "A long and careful paragraph of reporting. ".repeat(30) + "</p>";
  const file = "content/articles/a-new-story.json";

  // ---- a published article: every version is kept, any of them can be put back
  const v1 = await call("publish", "ann@x.test", { body: { doc: doc({ content: LONG }) } });
  const fileV1 = gh.read(file);
  const v2 = await call("publish", "bob@x.test", { body: { slug: v1.slug, baseVersion: v1.version, doc: doc({ title: "A New Story, Ruined", content: "<p>oops</p>" }) } });
  eq(v2.status, 200, "a colleague overwrites the live article with almost nothing");
  let h = await call("history", "ann@x.test", { query: `?slug=${v1.slug}` });
  eq(h.versions.map((v) => [v.what, v.by, v.current]), [["Updated", "bob@x.test", true], ["Published", "ann@x.test", false]], "history lists both versions, newest first, with who did what");
  ok(h.versions.every((v) => /^[0-9a-f]{40}$/.test(v.v) && v.at), "each version has an id and a time");
  const old = await call("history", "ann@x.test", { query: `?slug=${v1.slug}&v=${h.versions[1].v}` });
  eq([old.doc.title, old.doc.content, old.words > 100], ["A New Story", LONG, true], "an earlier version can be read in full before deciding");

  const headBefore = gh.head();
  const stale = await call("restore", "ann@x.test", { body: { slug: v1.slug, v: h.versions[1].v, baseVersion: v1.version } });
  ok(stale.status === 409 && gh.head() === headBefore, "restoring from a stale page is refused like any other edit (someone changed it since)");
  const back = await call("restore", "ann@x.test", { body: { slug: v1.slug, v: h.versions[1].v, baseVersion: v2.version } });
  const now = JSON.parse(gh.read(file)), was = JSON.parse(fileV1);
  eq([back.status, back.doc.title, now.title, now.content, now.id, now.slug, now.publishedAt], [200, "A New Story", was.title, was.content, was.id, was.slug, was.publishedAt], "the earlier version is back on the site, exactly as it was");
  eq(gh.history()[0], "Restore: A New Story", "it is one new commit — nothing is rewritten or deleted");
  eq(back.version, gh.files().get(file), "the editor is told the new version, so the next edit doesn't hit a false conflict");
  h = await call("history", "ann@x.test", { query: `?slug=${v1.slug}` });
  eq(h.versions.map((v) => v.what), ["Earlier version put back", "Updated", "Published"], "the restore is itself a version, and the bad one is still listed");
  const undo = await call("restore", "bob@x.test", { body: { slug: v1.slug, v: h.versions[1].v, baseVersion: back.version } });
  eq([undo.status, JSON.parse(gh.read(file)).title], [200, "A New Story, Ruined"], "…so a restore can be undone the same way");
  await call("restore", "ann@x.test", { body: { slug: v1.slug, v: h.versions[2].v } });

  eq((await call("restore", "ann@x.test", { body: { slug: v1.slug, v: "0".repeat(40) } })).status, 404, "a version that isn't in this article's history is refused");
  const other = (await call("history", "ann@x.test", { query: "?slug=old-story" })).versions;
  eq([other.length, other[0].what, other[0].current], [1, "Changed by the desk", true], "an article the editor never touched shows its one version");
  eq((await call("restore", "ann@x.test", { body: { slug: v1.slug, v: other[0].v } })).status, 404, "another article's version can't be put into this one");
  eq((await call("history", "ann@x.test", { query: "?slug=../x" })).status, 400, "addresses are validated");
  eq((await call("history", "ann@x.test", { query: `?slug=${v1.slug}&v=main` })).status, 400, "…and so are version ids");

  // a version whose photo has since left the site can't be put back half-broken
  const pic = await call("upload", "ann@x.test", { body: { name: "p.jpg", full: JPEG, small: JPEG } });
  const cur = await call("article", "ann@x.test", { query: `?slug=${v1.slug}` });
  const withPic = await call("publish", "ann@x.test", { body: { slug: v1.slug, baseVersion: cur.version, doc: doc({ content: LONG, image: pic.url }) } });
  const without = await call("publish", "ann@x.test", { body: { slug: v1.slug, baseVersion: withPic.version, doc: doc({ content: LONG }) } });
  h = await call("history", "ann@x.test", { query: `?slug=${v1.slug}` });
  const picVersion = h.versions[1].v;
  eq((await call("restore", "ann@x.test", { body: { slug: v1.slug, v: picVersion, baseVersion: without.version } })).status, 200, "a version with a photo goes back with its photo (photos stay in the repo)");
  await call("unpublish", "ann@x.test", { body: { slug: v1.slug } });
  h = await call("history", "ann@x.test", { query: `?slug=${v1.slug}` });
  eq([h.versions[0].what, h.versions[0].gone], ["Taken off the site", true], "taking it off the site shows in the history");
  const gone = await call("restore", "ann@x.test", { body: { slug: v1.slug, v: picVersion } });
  ok(gone.status === 404 && gone.gone, "an article that's off the site is restored by publishing its draft, not from here");

  // ---- drafts: earlier versions
  const d1 = await call("save", "ann@x.test", { body: { doc: doc({ content: LONG }) } });
  const d2 = await call("save", "ann@x.test", { body: { id: d1.id, baseVersion: 1, doc: doc({ content: LONG + "<p>More.</p>" }) } });
  let dh = await call("history", "ann@x.test", { query: `?draft=${d1.id}` });
  eq(dh.versions.length, 2, "the first re-save keeps the version before it");
  const d3 = await call("save", "ann@x.test", { body: { id: d1.id, baseVersion: d2.version, doc: doc({ content: LONG + "<p>More still.</p>" }) } });
  dh = await call("history", "ann@x.test", { query: `?draft=${d1.id}` });
  eq(dh.versions.length, 2, "…but autosaves minutes apart don't pile up versions (free storage allows 1,000 writes a day)");
  const d4 = await call("save", "ann@x.test", { body: { id: d1.id, baseVersion: d3.version, doc: doc({ content: "<p>x</p>" }) } });
  dh = await call("history", "ann@x.test", { query: `?draft=${d1.id}` });
  eq([dh.versions.length, dh.versions[0].current, dh.versions[1].words > 100], [3, true, true], "wiping most of the text always keeps the version before it");
  const d5 = await call("save", "bob@x.test", { body: { id: d1.id, baseVersion: d4.version, doc: doc({ content: "<p>bob was here</p>" }) } });
  dh = await call("history", "ann@x.test", { query: `?draft=${d1.id}` });
  eq([dh.versions.length, dh.versions[0].by, dh.versions[1].by], [4, "bob@x.test", "ann@x.test"], "a colleague saving over your draft always keeps yours");
  const lost = dh.versions.find((v) => v.words > 100 && !v.current);
  eq((await call("history", "ann@x.test", { query: `?draft=${d1.id}&v=${lost.v}` })).doc.content, LONG + "<p>More still.</p>", "the lost text can be read");
  const dr = await call("restore", "ann@x.test", { body: { draft: d1.id, v: lost.v } });
  eq([dr.status, dr.version, dr.doc.content], [200, d5.version + 1, LONG + "<p>More still.</p>"], "…and the draft taken back to it");
  dh = await call("history", "ann@x.test", { query: `?draft=${d1.id}` });
  ok(dh.versions.some((v) => !v.current && v.by === "bob@x.test"), "what was replaced is kept too, so going back can be undone");
  ok([...kv.m].filter(([k]) => k.startsWith("rev:")).every(([, e]) => e.ttl === 30 * 86400), "earlier versions of drafts leave storage by themselves after 30 days");
  ok(![...kv.m.keys()].some((k) => k.startsWith("a:rev")), "…and never crowd the dashboard's one listing");
  eq((await call("restore", "ann@x.test", { body: { draft: d1.id, v: "nope" } })).status, 404, "a made-up version id is refused");

  // ---- the trash
  const shot = await call("upload", "ann@x.test", { body: { name: "shot.jpg", full: JPEG, small: JPEG } });
  const t = await call("save", "ann@x.test", { body: { doc: doc({ title: "Half Written", content: `<p>Text.</p><img src="${shot.url}">` }) } });
  eq((await call("delete", "bob@x.test", { body: { id: t.id } })).days, 30, "deleting a draft says how long it is kept");
  let list = await call("articles", "ann@x.test");
  eq([list.drafts.some((d) => d.id === t.id), list.trash.map((x) => [x.id, x.title, x.deletedBy])], [false, [[t.id, "Half Written", "bob@x.test"]]], "it leaves the drafts and shows in the trash, with who deleted it");
  eq(kv.m.get(`a:trash:${t.id}`).ttl, 30 * 86400, "the trash empties itself after 30 days");
  ok(kv.m.has(`img:${shot.rel}`) && kv.m.get(`img:${shot.rel}`).ttl === undefined, "its unpublished photos are left alone (the draft may come back, or a copy may be using them)");
  eq((await call("article", "ann@x.test", { query: `?draft=${t.id}` })).status, 404, "a trashed draft can't be opened by its old link");
  const rb = await call("restore", "ann@x.test", { body: { trash: t.id } });
  list = await call("articles", "ann@x.test");
  eq([rb.id, list.trash.length, list.drafts.some((d) => d.id === t.id)], [t.id, 0, true], "bringing it back returns it to the drafts under the same link");
  eq((await call("article", "ann@x.test", { query: `?draft=${t.id}` })).doc.title, "Half Written", "…with its text");
  ok(kv.m.has(`img:${shot.rel}`) && kv.m.has(`img:${lib.variant800(shot.rel)}`), "…and its photos");
  eq((await call("publish", "ann@x.test", { body: { draftId: t.id, doc: doc({ title: "Half Written", content: `<p>Text.</p><img src="${shot.url}">` }) } })).status, 200, "a draft back from the trash publishes with its photo");
  eq((await call("restore", "ann@x.test", { body: { trash: t.id } })).status, 404, "restoring twice is refused");
  ok(list.activity.some((a) => /trash/.test(a.action)), "trash and restore show under recent activity");
  ok(![...gh.commits.values()].some((c) => /@|ann|bob/.test(c.message)), "none of this writes a person's name into the public repo");
}

section("send to the desk");
{
  const { call, kv, gh } = world();
  const up = await call("upload", "ann@x.test", { body: { name: "p.jpg", full: JPEG, small: JPEG } });
  const d = await call("save", "ann@x.test", { body: { doc: doc({ category: "", image: up.url }) } });
  eq((await call("request", "ann@x.test", { body: { draftId: d.id, doc: doc({ title: "" }), note: "" } })).status, 400, "needs a headline");
  const r = await call("request", "ann@x.test", { body: { draftId: d.id, doc: doc({ category: "", image: up.url, byline: "Ann Lee" }), note: "Mayor is in photo 2" } });
  const req = JSON.parse(gh.read(`content/requests/${d.id}.json`));
  eq([r.status, req.note, req.byline, req.doc.title, req.doc.image], [200, "Mayor is in photo 2", "Ann Lee", "A New Story", up.url], "request file carries the text, note and photos");
  ok(gh.files().has(`public/images/${up.rel}`) && gh.files().has(`public/images/${lib.variant800(up.rel)}`), "its photos are committed alongside");
  ok(!JSON.stringify(req).includes("@"), "no email address in the request file");
  const dash = await call("articles", "bob@x.test");
  eq([dash.drafts.length, dash.requests.length, dash.requests[0].title, dash.requests[0].by], [0, 1, "A New Story", "ann@x.test"], "it moves from Drafts to 'with the desk'");
  // The desk (a Claude Code session) turns it into an article and removes the request file.
  await githubRepo({ GITHUB_TOKEN: "t" }, gh.fetchImpl).transact(async () => ({ message: "Add article", del: [`content/requests/${d.id}.json`] }));
  eq((await call("articles", "bob@x.test")).requests.length, 0, "once the desk has handled it, it leaves the list");
  await new Promise((r) => setTimeout(r, 0));
  ok(!kv.m.has(`a:req:${d.id}`), "…and its marker is cleaned up");
}

section("signing in (built-in, no outside service)");
{
  const { onRequest } = await api("_middleware.js");
  const OWNER_KEY = "k".repeat(10) + "-owner-key-for-tests-0123456789";
  const SITE = "https://therecapreport.com";
  const gh = fakeGitHub(seed), kv = fakeKV();
  const env = { DRAFTS: kv, GITHUB_TOKEN: "t", OWNER_KEY, ASSETS: { fetch: async () => new Response("{}") } };
  env.__REPO = githubRepo(env, gh.fetchImpl);
  // A browser: keeps its cookie between calls, like the real thing.
  const browser = () => {
    let cookie = "";
    const go = async (name, { body, query = "", origin = SITE, e = env, rawCookie } = {}) => {
      const headers = {};
      if (rawCookie ?? cookie) headers.Cookie = rawCookie ?? cookie;
      if (body && origin) headers.Origin = origin;
      const request = new Request(`${SITE}/api/${name}${query}`, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
      const context = { request, env: e, data: {}, next: async () => (body ? ep[name].onRequestPost : ep[name].onRequestGet)(context) };
      const res = await onRequest(context);
      const set = res.headers.get("Set-Cookie");
      if (set) cookie = set.startsWith("__Host-rr_session=;") ? "" : set.split(";")[0];
      let data = {}; try { data = await res.json(); } catch { /* no body */ }
      return { status: res.status, set, ...data };
    };
    return { go, cookie: () => cookie, setCookie: (c) => { cookie = c; } };
  };

  // locked until set up
  const anon = browser();
  {
    const r = await anon.go("articles", { e: { ...env, DRAFTS: undefined } });
    ok(r.status === 503 && r.missing.join() === "DRAFTS", "not set up (draft storage missing) -> locked, and it says which setting is missing");
    const l = await anon.go("login", { body: { ownerKey: OWNER_KEY, name: "Sean" }, e: { ...env, DRAFTS: undefined } });
    eq(l.status, 503, "…and nobody can sign in either");
  }
  eq((await anon.go("login", { body: { ownerKey: "short" }, e: { ...env, OWNER_KEY: "short" } })).status, 503, "an owner key that is too short to be safe counts as not set up");
  {
    // The owner key normally isn't a Cloudflare setting at all: only its fingerprint is in the code.
    const auth = await api("_auth.js");
    const { OWNER_KEY_SHA256 } = await api("_owner.js");
    ok(/^[0-9a-f]{64}$/.test(OWNER_KEY_SHA256), "the repo carries an owner-key fingerprint (never the key)");
    const bare = { DRAFTS: fakeKV() };
    eq(await auth.ownerKeyHash(bare), OWNER_KEY_SHA256, "with no OWNER_KEY setting, the committed fingerprint is what counts");
    eq((await anon.go("articles", { e: { ...env, OWNER_KEY: undefined } })).status, 401, "…so the editor is set up without an OWNER_KEY setting");
    const key = crypto.randomBytes(32).toString("base64url"), fp = crypto.createHash("sha256").update(key).digest("hex");
    eq((await auth.ownerSignIn(bare, key, "Sean", fp)).role, "owner", "the key that matches the fingerprint signs the owner in");
    let refused = 0;
    for (const bad of ["", " ", fp, key + "x", key.slice(1), "A".repeat(43)]) { try { await auth.ownerSignIn(bare, bad, "Sean", fp); } catch (e) { if (e.status === 401) refused++; } }
    eq(refused, 6, "anything else — including the fingerprint itself — is refused");
    let overridden; try { await auth.ownerSignIn({ ...bare, OWNER_KEY }, key, "Sean", fp); } catch (e) { overridden = e.status; }
    eq(overridden, 401, "an OWNER_KEY setting replaces the committed key (that is how to retire it without a commit)");
    eq(await auth.ownerKeyHash({ OWNER_KEY: "short" }, fp), "", "a too-short OWNER_KEY setting locks the editor rather than falling back");
    eq(await auth.ownerKeyHash({}, ""), "", "no setting and no fingerprint -> not set up");
  }
  eq((await anon.go("articles")).status, 401, "no cookie -> not signed in");
  const reads = () => kv.reads;
  kv.reads = 0; const realGet = kv.get.bind(kv); kv.get = async (...a) => { kv.reads++; return realGet(...a); };
  eq((await anon.go("articles", { rawCookie: "__Host-rr_session=garbage" })).status, 401, "garbage cookie -> not signed in");
  eq((await anon.go("articles", { rawCookie: "__Host-rr_session=abc.def; other=1" })).status, 401, "malformed cookie -> not signed in");
  eq(reads(), 0, "…and malformed cookies cost no storage reads");
  eq((await anon.go("save", { body: { doc: doc() } })).status, 401, "can't save without signing in");
  eq((await anon.go("people", { body: { action: "add", name: "Mallory" } })).status, 401, "can't add people without signing in");
  eq((await anon.go("history", { query: "?slug=old-story" })).status, 401, "can't read an article's earlier versions without signing in");
  eq((await anon.go("restore", { body: { slug: "old-story", v: "0".repeat(40) } })).status, 401, "can't put a version back without signing in");
  eq((await anon.go("restore", { body: { trash: "abcdef12" } })).status, 401, "can't empty or restore the trash without signing in");

  // the owner's first sign-in
  eq((await anon.go("login", { body: { ownerKey: "wrong-key-wrong-key-wrong-key-00", name: "Sean" } })).status, 401, "wrong owner key -> refused");
  eq((await anon.go("login", { body: { ownerKey: OWNER_KEY, name: "  " } })).status, 400, "owner sign-in needs a name");
  eq((await anon.go("login", { body: { ownerKey: OWNER_KEY, name: "Sean" }, origin: "https://evil.example" })).status, 403, "sign-in posted from another website -> refused");
  const owner = browser();
  const in1 = await owner.go("login", { body: { ownerKey: OWNER_KEY, name: "Sean" } });
  ok(in1.status === 200 && in1.role === "owner" && in1.me === "Sean", "owner key + name -> signed in as an owner");
  ok(/^__Host-rr_session=[a-z0-9]+\.[A-Za-z0-9_-]{43}; Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Strict$/.test(in1.set), "cookie is HttpOnly, Secure, SameSite=Strict, host-only, 400 days");
  const dash = await owner.go("articles");
  eq([dash.status, dash.me, dash.role, dash.published.length], [200, "Sean", "owner", 1], "the owner's browser can now use the editor");
  eq((await owner.go("restore", { body: { slug: "old-story", v: "0".repeat(40) }, origin: "https://evil.example" })).status, 403, "a restore posted from another website is refused, even with the owner's cookie");
  eq((await owner.go("history", { query: "?slug=old-story" })).versions.length, 1, "signed in, the history opens");
  const again = browser();
  await again.go("login", { body: { ownerKey: OWNER_KEY, name: "sean" } });
  eq((await owner.go("people")).people.length, 1, "signing in again with the owner key reuses the same person (no duplicates)");

  // adding a journalist
  const added = await owner.go("people", { body: { action: "add", name: "  Jordan   Ellis " } });
  ok(added.status === 200 && added.person.name === "Jordan Ellis" && added.person.role === "writer" && /^[A-Za-z0-9_-]{43}$/.test(added.token), "owner adds a journalist and gets a sign-in link for them");
  eq((await owner.go("people", { body: { action: "add", name: "jordan ellis" } })).status, 409, "two people can't have the same name");
  eq((await owner.go("people", { body: { action: "add", name: " " } })).status, 400, "a name is required");
  const stored = [...kv.m.entries()].map(([k, v]) => k + v.value).join("\n");
  ok(!stored.includes(added.token) && !stored.includes(owner.cookie().split(".")[1]) && !stored.includes(OWNER_KEY), "storage holds only hashes — no link, session or owner key that could be used to sign in");
  const inviteKey = [...kv.m.keys()].find((k) => k.startsWith("inv:"));
  eq(kv.m.get(inviteKey).ttl, 7 * 86400, "a sign-in link expires after 7 days");

  const jordan = browser();
  eq((await jordan.go("login", { body: { token: "A".repeat(43) } })).status, 401, "a made-up link -> refused");
  const j1 = await jordan.go("login", { body: { token: added.token } });
  ok(j1.status === 200 && j1.me === "Jordan Ellis" && j1.role === "writer", "the journalist opens the link and is signed in");
  eq((await browser().go("login", { body: { token: added.token } })).status, 401, "the same link can't be used a second time");
  const jd = await jordan.go("save", { body: { doc: doc({ title: "Jordan's story" }) } });
  eq(jd.status, 200, "the journalist can save a draft");
  eq((await owner.go("articles")).drafts[0].updatedBy, "Jordan Ellis", "…and it shows under their name");

  // what a writer can't do
  eq((await jordan.go("people", { body: { action: "add", name: "Friend" } })).status, 403, "a writer can't add people");
  eq((await jordan.go("people", { body: { action: "remove", id: (await owner.go("people")).people[0].id } })).status, 403, "a writer can't remove people");
  eq((await jordan.go("people", { body: { action: "link", id: (await owner.go("people")).people[0].id } })).status, 403, "a writer can't make a sign-in link for someone else");
  eq((await jordan.go("people")).people.map((p) => p.name), ["Jordan Ellis"], "a writer sees only themselves on the Team page");
  const self = await jordan.go("people", { body: { action: "link" } });
  const phone = browser();
  ok(self.status === 200 && (await phone.go("login", { body: { token: self.token } })).me === "Jordan Ellis", "a writer can make a link to sign in on their own second device");

  // sessions
  const sesKey = [...kv.m.keys()].find((k) => k.startsWith("ses:") && k.includes(jordan.cookie().split("=")[1].split(".")[0]));
  eq(kv.m.get(sesKey).ttl, 400 * 86400, "a session lasts 400 days…");
  ok(!(await jordan.go("articles")).set, "…and a fresh one isn't rewritten on every request");
  const old = JSON.parse(kv.m.get(sesKey).value); old.at = new Date(Date.now() - 31 * 86400e3).toISOString();
  for (const k of [...kv.m.keys()].filter((k) => k.startsWith("ses:"))) { const v = JSON.parse(kv.m.get(k).value); v.at = old.at; kv.m.get(k).value = JSON.stringify(v); }
  const renewed = await jordan.go("articles");
  ok(renewed.status === 200 && /Max-Age=34560000/.test(renewed.set || ""), "after a month of use it is extended automatically, so active people are never signed out");
  await phone.go("logout", { body: {} });
  eq((await phone.go("articles")).status, 401, "signing out ends that browser's session");
  eq((await jordan.go("articles")).status, 200, "…without touching the person's other devices");

  // removing someone
  const people = (await owner.go("people")).people;
  const jId = people.find((p) => p.name === "Jordan Ellis").id;
  eq((await owner.go("people", { body: { action: "remove", id: people.find((p) => p.you).id } })).status, 400, "an owner can't remove themselves");
  const pending = await owner.go("people", { body: { action: "link", id: jId } });
  eq((await owner.go("people", { body: { action: "remove", id: jId } })).ok, true, "owner removes the journalist");
  eq((await jordan.go("articles")).status, 401, "…their browser is signed out");
  eq((await browser().go("login", { body: { token: pending.token } })).status, 401, "…and a link they hadn't used yet no longer works");
  ok(![...kv.m.keys()].some((k) => k.includes(jId)) && ![...kv.m.keys()].some((k) => k.startsWith("inv:")), "nothing of theirs is left in storage");
  eq((await owner.go("article", { query: `?draft=${jd.id}` })).doc.title, "Jordan's story", "their drafts stay for the team");
  // KV can hand out stale data for up to a minute, so a request from the removed person may still be
  // running and write a session after the removal. It must be worthless.
  const [ghostId, ghostToken] = jordan.cookie().split("=")[1].split(".");
  const ghostHash = crypto.createHash("sha256").update(ghostToken).digest("hex");
  kv.m.set(`ses:${ghostId}:${ghostHash}`, { value: JSON.stringify({ at: new Date().toISOString() }) });
  eq((await jordan.go("articles")).status, 401, "a session without its person is dead, even if one gets written after the removal");
  eq((await jordan.go("people", { body: { action: "link" } })).status, 401, "…so a removed person can't mint themselves a new link either");
  kv.m.delete(`ses:${ghostId}:${ghostHash}`);
  const acts = (await owner.go("articles")).activity.map((a) => `${a.user} ${a.action} ${a.title}`);
  ok(acts.includes("Sean added to the team: Jordan Ellis") && acts.includes("Sean removed from the team: Jordan Ellis"), "adding and removing people is in the activity log");

  // Cloudflare's storage can take up to a minute to list a new record.
  {
    const list = kv.list;
    kv.list = async (o = {}) => (o.prefix === "usr:" ? { keys: [], list_complete: true } : list.call(kv, o));
    const lag = await owner.go("people");
    ok(lag.people.length === 1 && lag.people[0].you && lag.people[0].name === "Sean", "the Team page always lists whoever is looking, even before storage's listing has caught up");
    kv.list = list;
  }

  // a second manager
  const co = await owner.go("people", { body: { action: "add", name: "Editor In Chief", owner: true } });
  const chief = browser();
  await chief.go("login", { body: { token: co.token } });
  eq((await chief.go("people")).people.length, 2, "someone added as a team manager can manage the team too");
  eq((await anon.go("login", { body: { ownerKey: OWNER_KEY, name: "Editor In Chief" } })).role, "owner", "the owner key also works as a way back in for an existing manager");
  const w = await owner.go("people", { body: { action: "add", name: "Staff Writer" } });
  eq((await anon.go("login", { body: { ownerKey: OWNER_KEY, name: "staff writer" } })).status, 409, "…but won't quietly turn a writer into a manager");
  kv.get = realGet;
}

section("connecting the site to GitHub from the editor (no Cloudflare secret)");
{
  const { onRequest } = await api("_middleware.js");
  const SITE = "https://therecapreport.com";
  const OWNER_KEY = "k".repeat(10) + "-owner-key-for-tests-0123456789";
  const pat = (tail) => "github_pat_" + "A".repeat(40) + tail;
  const GOOD = pat("good"), GOOD2 = pat("second"), READONLY = pat("readonly"), NOREPO = pat("norepo"), CF = pat("cloudflare");
  const tokens = { [GOOD]: { repo: true, write: true, exp: "2027-12-23 05:00:00 UTC" }, [GOOD2]: { repo: true, write: true }, [READONLY]: { repo: true }, [NOREPO]: {}, [CF]: { repo: true, write: true } };
  const gh = fakeGitHub(seed), kv = fakeKV(), used = [];
  let offline = false;
  // GitHub, as far as tokens go: who is this, can they see the repo, can they write.
  const __FETCH = async (url, init = {}) => {
    if (offline) throw new TypeError("fetch failed");
    const t = String(init.headers?.Authorization || "").replace("Bearer ", "");
    used.push(t);
    const k = tokens[t];
    if (!k || k.revoked) return new Response('{"message":"Bad credentials"}', { status: 401 });
    if (!k.repo) return new Response("{}", { status: 404 });
    if (init.method && init.method !== "GET" && !k.write) return new Response("{}", { status: k.hiccup ? 500 : 403 });
    if (/\/repos\/[^/]+\/[^/]+$/.test(String(url))) return new Response("{}", { status: 200, headers: k.exp ? { "github-authentication-token-expiration": k.exp } : {} });
    return gh.fetchImpl(url, init);
  };
  const env = { DRAFTS: kv, OWNER_KEY, ASSETS: { fetch: async () => new Response("{}") }, __FETCH };
  const everything = [];
  const browser = () => {
    let cookie = "";
    return async (name, { body, query = "", e = env } = {}) => {
      const headers = cookie ? { Cookie: cookie } : {};
      if (body) headers.Origin = SITE;
      const request = new Request(`${SITE}/api/${name}${query}`, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
      const context = { request, env: e, data: {}, next: async () => (body ? ep[name].onRequestPost : ep[name].onRequestGet)(context) };
      const res = await onRequest(context);
      const set = res.headers.get("Set-Cookie");
      if (set) cookie = set.startsWith("__Host-rr_session=;") ? "" : set.split(";")[0];
      const text = await res.text();
      everything.push(text + (set || ""));
      let data = {}; try { data = JSON.parse(text); } catch { /* no body */ }
      return { status: res.status, ...data };
    };
  };
  const stored = () => kv.m.get("cfg:github");

  // before anything is connected
  const anon = browser();
  const a0 = await anon("articles");
  ok(a0.status === 401 && !a0.setup, "not connected yet: a stranger still just sees “not signed in”");
  const owner = browser();
  eq((await owner("login", { body: { ownerKey: OWNER_KEY, name: "Sean" } })).role, "owner", "the owner can sign in before GitHub is connected");
  const o0 = await owner("articles");
  ok(o0.status === 503 && o0.setup && o0.missing.join() === "GITHUB_TOKEN" && o0.canConnect === true, "the owner is told the one thing left to do, and that they can do it");
  eq((await owner("github")).connected, false, "the connection shows as not made");
  const w = await owner("people", { body: { action: "add", name: "Jordan Ellis" } });
  ok(!!w.token, "the team can be set up in the meantime");
  const writer = browser();
  await writer("login", { body: { token: w.token } });
  const w0 = await writer("articles");
  ok(w0.status === 503 && w0.canConnect === false, "a writer is told to ask the owner");
  eq((await writer("github")).status, 403, "a writer can't see the connection");
  eq((await writer("github", { body: { token: GOOD } })).status, 403, "…or set it");
  ok(!stored(), "…and nothing was stored");
  for (const [name, body] of [["save", { doc: doc() }], ["publish", { doc: doc() }], ["upload", { name: "a.jpg", full: "x", small: "x" }]]) {
    eq((await owner(name, { body })).status, 503, `${name} waits until GitHub is connected`);
  }
  eq(used.length, 0, "GitHub hasn't been contacted at all so far");

  // tokens that must be refused, each with a reason a person can act on
  const junk = await owner("github", { body: { token: "my password 123" } });
  ok(junk.status === 400 && /github_pat_/.test(junk.error) && used.length === 0, "something that isn't a token is refused without bothering GitHub");
  const bad = await owner("github", { body: { token: pat("typo") } });
  ok(bad.status === 400 && /didn't accept/.test(bad.error), "a token GitHub doesn't know -> says it may be incomplete or expired");
  const norepo = await owner("github", { body: { token: NOREPO } });
  ok(norepo.status === 400 && /Only select repositories/.test(norepo.error), "a token for the wrong repository -> says which choice to make");
  const ro = await owner("github", { body: { token: READONLY } });
  ok(ro.status === 400 && /Read and write/.test(ro.error), "a read-only token -> says which permission to change");
  offline = true;
  eq((await owner("github", { body: { token: GOOD } })).status, 502, "GitHub unreachable -> try again later");
  offline = false;
  tokens[GOOD].write = false; tokens[GOOD].hiccup = true;
  const hic = await owner("github", { body: { token: GOOD } });
  ok(hic.status === 502 && /Try again/.test(hic.error), "GitHub having a bad moment isn't blamed on the token");
  tokens[GOOD].write = true; delete tokens[GOOD].hiccup;
  ok(!stored(), "none of those was stored");

  // the real one
  const before = gh.head();
  const done = await owner("github", { body: { token: `  ${GOOD}\n` } });
  ok(done.connected === true && done.source === "editor" && done.expires === "2027-12-23T05:00:00.000Z", "a token that can publish is accepted (pasted with stray spaces), and its end date is read");
  eq(gh.head(), before, "checking a token changes nothing on the site");
  eq(JSON.parse(stored().value).token, GOOD, "it is kept in draft storage");
  const o1 = await owner("articles");
  ok(o1.status === 200 && o1.published.length > 0 && o1.githubExpires === "2027-12-23T05:00:00.000Z", "the dashboard loads, and the owner is told when the token runs out");
  const w1 = await writer("articles");
  ok(w1.status === 200 && !w1.githubExpires, "writers get the dashboard too (without the token's details)");
  used.length = 0;
  const pub = await writer("publish", { body: { doc: { ...doc(), title: "Published with the pasted token" } } });
  ok(!!pub.slug && gh.files().has(`content/articles/${pub.slug}.json`) && used.length > 0 && used.every((t) => t === GOOD), "publishing goes to GitHub with that token");
  eq((await owner("github")).expires, "2027-12-23T05:00:00.000Z", "the Team page shows the connection");
  ok((await owner("articles")).activity.some((a) => a.user === "Sean" && a.action === "connected the site to GitHub"), "connecting is in the activity log");

  // when it runs out
  tokens[GOOD].revoked = true;
  const dead = await owner("articles");
  ok(dead.status === 502 && dead.github === "expired" && dead.canConnect === true && /expired/.test(dead.error), "token expired or revoked -> the owner is told, and can fix it");
  const deadW = await writer("publish", { body: { doc: { ...doc(), title: "While it was down" } } });
  ok(deadW.status === 502 && deadW.github === "expired" && deadW.canConnect === false && /safe/.test(deadW.error), "…a writer's publish fails with a plain explanation");
  eq((await writer("save", { body: { doc: { ...doc(), title: "While it was down" } } })).version, 1, "…but drafts still save");
  eq((await owner("github", { body: { token: GOOD } })).status, 400, "the dead token can't be saved again");
  const again = await owner("github", { body: { token: GOOD2 } });
  ok(again.connected && again.expires === "", "a replacement token is accepted (this one never expires)");
  eq((await owner("articles")).status, 200, "…and everything works again");

  // a secret in Cloudflare still wins
  used.length = 0;
  const cf = { ...env, GITHUB_TOKEN: CF };
  eq((await owner("github", { e: cf })).source, "cloudflare", "a GITHUB_TOKEN secret in Cloudflare, if set, is used instead");
  await owner("articles", { e: cf });
  ok(used.length > 0 && used.every((t) => t === CF), "…for every call");

  ok(!everything.some((t) => [GOOD, GOOD2, CF, READONLY, NOREPO].some((k) => t.includes(k))), `no response ever contains a token (${everything.length} responses checked)`);
  ok(![...kv.m].some(([k, v]) => k !== "cfg:github" && [GOOD, GOOD2].some((t) => JSON.stringify(v).includes(t))), "the token is in exactly one place in storage");
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
