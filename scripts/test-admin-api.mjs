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
for (const n of ["articles", "article", "save", "upload", "image", "publish", "unpublish", "delete", "request", "status"]) ep[n] = await api(`${n}.js`);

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
    async put(k, value, o = {}) { m.set(k, { value: String(value), metadata: o.metadata }); },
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
  const addCommit = (tree, parents, message) => { const sha = sha1("commit" + tree + parents.join() + message + commits.size); commits.set(sha, { tree, parents, message }); return sha; };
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
    if ((m = p.match(/^\/contents\/(.+)$/))) {
      const files = trees.get(commits.get(refs.get(u.searchParams.get("ref"))).tree);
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
  ok(![...kv.m.keys()].some((k) => k.startsWith("a:draft:")), "draft storage is empty again");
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

section("login check");
{
  const { onRequest } = await api("_middleware.js");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sign = (payload, key = privateKey, header = { alg: "RS256", kid: "k1" }) => {
    const head = `${b64(header)}.${b64(payload)}`;
    return `${head}.${crypto.sign("RSA-SHA256", Buffer.from(head), key).toString("base64url")}`;
  };
  const env = { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud123", GITHUB_TOKEN: "t", DRAFTS: {} };
  const soon = Math.floor(Date.now() / 1000) + 600;
  const good = { aud: ["aud123"], iss: "https://team.cloudflareaccess.com", exp: soon, email: "Ann@X.test" };
  const realFetch = globalThis.fetch;
  let certFetches = 0;
  globalThis.fetch = async (url) => { certFetches++; return String(url) === "https://team.cloudflareaccess.com/cdn-cgi/access/certs" ? new Response(JSON.stringify({ keys: [jwk] })) : new Response("", { status: 404 }); };
  const run = async ({ token, method = "GET", origin, e = env } = {}) => {
    const headers = {};
    if (token) headers["Cf-Access-Jwt-Assertion"] = token;
    if (origin) headers.Origin = origin;
    const context = { request: new Request("https://therecapreport.com/api/save", { method, headers, body: method === "POST" ? "{}" : undefined }), env: e, data: {}, next: async () => new Response("through") };
    const res = await onRequest(context);
    return { status: res.status, user: context.data.user, passed: res.status === 200 && (await res.text()) === "through" };
  };
  for (const missing of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "GITHUB_TOKEN", "DRAFTS"]) {
    eq((await run({ token: sign(good), e: { ...env, [missing]: undefined } })).status, 503, `not configured (${missing} missing) -> locked, even with a valid login`);
  }
  eq((await run()).status, 401, "no login -> refused");
  const okRun = await run({ token: sign(good) });
  ok(okRun.passed && okRun.user === "ann@x.test", "a valid Cloudflare Access login gets through; email is lower-cased");
  eq((await run({ token: sign({ ...good, exp: soon - 1200 }) })).status, 401, "expired login -> refused");
  eq((await run({ token: sign({ ...good, aud: ["someone-else"] }) })).status, 401, "login for a different app -> refused");
  eq((await run({ token: sign({ ...good, iss: "https://evil.cloudflareaccess.com" }) })).status, 401, "login from a different team -> refused");
  eq((await run({ token: sign(good, other.privateKey) })).status, 401, "forged signature -> refused");
  eq((await run({ token: sign({ ...good, email: undefined }) })).status, 401, "login without an email (service token) -> refused");
  eq((await run({ token: `${b64({ alg: "none", kid: "k1" })}.${b64(good)}.` })).status, 401, "unsigned token -> refused");
  eq((await run({ token: "garbage" })).status, 401, "garbage token -> refused");
  const tampered = sign(good).split(".");
  tampered[1] = b64({ ...good, email: "boss@x.test" });
  eq((await run({ token: tampered.join(".") })).status, 401, "edited token -> refused");
  eq((await run({ token: sign(good), method: "POST" })).status, 403, "a change without an Origin header -> refused");
  eq((await run({ token: sign(good), method: "POST", origin: "https://evil.example" })).status, 403, "a change posted from another website -> refused");
  ok((await run({ token: sign(good), method: "POST", origin: "https://therecapreport.com" })).passed, "a change from the editor's own page gets through");
  const before = certFetches;
  eq((await run({ token: sign(good, privateKey, { alg: "RS256", kid: "unknown" }) })).status, 401, "unknown signing key -> refused");
  ok(certFetches === before, "…without re-downloading keys on every bad request");
  globalThis.fetch = realFetch;
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
