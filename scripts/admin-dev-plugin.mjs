// Local stand-in for Cloudflare, so the editor can be run and tested on a
// laptop with no accounts at all:
//
//     npm run admin        →  http://127.0.0.1:8090/admin/
//
// It runs the real API code from functions/api/ but swaps the two outside
// services for folders on disk: "publishing" writes straight into
// content/articles/ and public/images/ in this checkout (the dev site updates
// instantly), and drafts/uploads go to .admin-dev/ (git-ignored). There is no
// sign-in locally — you are ADMIN_DEV_USER, a team manager — unless you start it
// with ADMIN_SIGNIN=1 (real sign-in, the site's real owner key) or
// OWNER_KEY=<24+ characters> (real sign-in, a throwaway key).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// ---- a tiny on-disk KV with the parts of the Cloudflare KV API we use
function diskKV(dir) {
  const file = (key) => (fs.mkdirSync(dir, { recursive: true }), path.join(dir, encodeURIComponent(key)));
  const read = (key) => {
    try {
      const e = JSON.parse(fs.readFileSync(file(key), "utf8"));
      return e.expires && e.expires < Date.now() ? null : e;
    } catch { return null; }
  };
  return {
    async get(key, type = "text") {
      const e = read(key);
      if (!e) return null;
      return type === "json" ? JSON.parse(e.value) : e.value;
    },
    async getWithMetadata(key, type = "text") {
      return { value: await this.get(key, type), metadata: read(key)?.metadata ?? null };
    },
    async put(key, value, opts = {}) {
      const expires = opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : undefined; // like KV: gone after that
      fs.writeFileSync(file(key), JSON.stringify({ value: String(value), metadata: opts.metadata ?? null, expires }));
    },
    async delete(key) {
      fs.rmSync(file(key), { force: true });
    },
    async list({ prefix = "", limit = 1000 } = {}) {
      fs.mkdirSync(dir, { recursive: true });
      const names = fs.readdirSync(dir).map(decodeURIComponent).filter((k) => k.startsWith(prefix) && read(k)).sort();
      return { keys: names.slice(0, limit).map((name) => ({ name, metadata: read(name)?.metadata ?? undefined })), list_complete: names.length <= limit };
    },
  };
}

// ---- the repo backend, against the working tree instead of GitHub
const blobSha = (buf) => crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
function localRepo(root) {
  const walk = (rel, out) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return out;
    for (const f of fs.readdirSync(abs)) {
      const r = `${rel}/${f}`;
      if (fs.statSync(path.join(root, r)).isDirectory()) walk(r, out);
      else out.set(r, null); // sha filled in lazily (only article files are ever compared)
    }
    return out;
  };
  const snapshotFiles = () => {
    const files = walk("public/images", walk("content", new Map()));
    for (const p of files.keys()) if (p.startsWith("content/")) files.set(p, blobSha(fs.readFileSync(path.join(root, p))));
    return files;
  };
  // "Earlier versions" needs a past: every local publish is remembered in .admin-dev/history.json
  // (the real site reads this from git). A file the editor never touched has one version: itself.
  const histFile = path.join(root, ".admin-dev", "history.json");
  const readHist = () => { try { return JSON.parse(fs.readFileSync(histFile, "utf8")); } catch { return {}; } };
  const asItIs = (p) => {
    const abs = path.join(root, p);
    if (!fs.existsSync(abs)) return [];
    const buf = fs.readFileSync(abs);
    return [{ sha: blobSha(buf), at: fs.statSync(abs).mtime.toISOString(), message: "Add article", text: buf.toString("utf8") }];
  };
  const remember = (p, sha, message, text) => {
    const all = readHist();
    all[p] = [{ sha, at: new Date().toISOString(), message, text }, ...(all[p] || asItIs(p))];
    fs.mkdirSync(path.dirname(histFile), { recursive: true });
    fs.writeFileSync(histFile, JSON.stringify(all));
  };
  return {
    branch: "(local files)",
    async readJson(p, ref) {
      if (ref) {
        const hit = (readHist()[p] || asItIs(p)).find((c) => c.sha === ref);
        return hit && hit.text != null ? { data: JSON.parse(hit.text), version: blobSha(Buffer.from(hit.text)) } : null;
      }
      const abs = path.join(root, p);
      if (!fs.existsSync(abs)) return null;
      const buf = fs.readFileSync(abs);
      return { data: JSON.parse(buf.toString("utf8")), version: blobSha(buf) };
    },
    async history(p) {
      return (readHist()[p] || asItIs(p)).map(({ sha, at, message }) => ({ sha, at, message }));
    },
    async readFolder(dir) {
      const abs = path.join(root, dir);
      if (!fs.existsSync(abs)) return [];
      return fs.readdirSync(abs).filter((f) => f.endsWith(".json")).map((name) => {
        const buf = fs.readFileSync(path.join(abs, name));
        let data = null;
        try { data = JSON.parse(buf.toString("utf8")); } catch { /* listed without details */ }
        return { name, version: blobSha(buf), data };
      });
    },
    async transact(plan) {
      const { message = "", put = [], del = [], result } = await plan(snapshotFiles());
      const sha = crypto.randomBytes(20).toString("hex");
      for (const f of put) if (f.text !== undefined && f.path.startsWith("content/articles/")) remember(f.path, sha, message, f.text);
      for (const p of del) if (p.startsWith("content/articles/") && fs.existsSync(path.join(root, p))) remember(p, sha, message, null);
      for (const f of put) {
        const abs = path.join(root, f.path);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, f.text !== undefined ? f.text : Buffer.from(f.base64, "base64"));
      }
      for (const p of del) fs.rmSync(path.join(root, p), { force: true });
      return { sha, result };
    },
    async isLive() {
      return { state: "live" };
    },
  };
}

export default function adminDev() {
  const user = process.env.ADMIN_DEV_USER || "you@local.test";
  const env = {
    DRAFTS: diskKV(path.join(ROOT, ".admin-dev/kv")),
    __REPO: localRepo(ROOT),
    ASSETS: { fetch: async () => new Response(JSON.stringify({ commit: "" })) },
  };
  // ADMIN_SIGNIN=1: the real sign-in, with the site's real owner key (the one whose fingerprint is in
  // functions/api/_owner.js). OWNER_KEY=<24+ chars>: the real sign-in with a throwaway key.
  const realSignIn = !!process.env.OWNER_KEY || process.env.ADMIN_SIGNIN === "1";
  // ADMIN_CONNECT=1 (with the real sign-in): start with no GitHub connection, to try the "paste a token"
  // step. A stand-in plays GitHub: tokens ending "noaccess" can't see the repo, "readonly" can't write,
  // "expired" are refused, anything else token-shaped is accepted (and "expires" in 10 days if it ends "soon").
  const connectStep = realSignIn && process.env.ADMIN_CONNECT === "1";
  const repo = env.__REPO;
  if (connectStep) {
    delete env.__REPO;
    env.__FETCH = async (url, init = {}) => {
      const token = String(init.headers?.Authorization || "").replace("Bearer ", "");
      const exp = new Date(Date.now() + (token.endsWith("soon") ? 10 : 365) * 86400000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
      if (token.endsWith("expired")) return new Response("{}", { status: 401 });
      if (token.endsWith("noaccess")) return new Response("{}", { status: 404 });
      if (init.method === "POST") return new Response("{}", { status: token.endsWith("readonly") ? 403 : 201 });
      return new Response("{}", { status: 200, headers: { "github-authentication-token-expiration": exp } });
    };
  }
  if (realSignIn) Object.assign(env, connectStep ? {} : { GITHUB_TOKEN: "local" }, process.env.OWNER_KEY ? { OWNER_KEY: process.env.OWNER_KEY } : {});
  return {
    name: "admin-dev-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        // Published photos are plain files on the real site; serve them from public/ here.
        if (url.pathname.startsWith("/images/")) {
          const file = path.join(ROOT, "public", decodeURIComponent(url.pathname));
          if (!file.startsWith(path.join(ROOT, "public/images")) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end(); }
          res.setHeader("Content-Type", /\.png$/i.test(file) ? "image/png" : "image/jpeg");
          return fs.createReadStream(file).pipe(res);
        }
        if (url.pathname === "/favicon.png") return fs.createReadStream(path.join(ROOT, "public/favicon.png")).pipe(res);
        const m = url.pathname.match(/^\/api\/([a-z]+)$/);
        if (!m) return next();
        try {
          const file = path.join(ROOT, "functions/api", `${m[1]}.js`);
          if (!fs.existsSync(file)) { res.statusCode = 404; return res.end("{}"); }
          // Cache-bust on change so edits to the API code apply without a restart.
          const stamp = fs.readdirSync(path.dirname(file)).map((f) => fs.statSync(path.join(path.dirname(file), f)).mtimeMs).reduce((a, b) => Math.max(a, b), 0);
          const mod = await import(`${pathToFileURL(file).href}?v=${stamp}`);
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const request = new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
          const fn = mod[`onRequest${req.method[0]}${req.method.slice(1).toLowerCase()}`] || mod.onRequest;
          if (!fn) { res.statusCode = 405; return res.end("{}"); }
          let out;
          if (realSignIn) {
            const gate = await import(`${pathToFileURL(path.join(ROOT, "functions/api/_middleware.js")).href}?v=${stamp}`);
            // In the connect step the stand-in repository appears once a token has been saved.
            const envNow = connectStep && (await env.DRAFTS.get("cfg:github")) ? { ...env, __REPO: repo } : env;
            const context = { request, env: envNow, data: {}, params: {}, next: () => fn(context) };
            out = await gate.onRequest(context);
          } else {
            out = await fn({ request, env, data: { user, userId: "local", role: "owner" }, params: {} });
          }
          res.statusCode = out.status;
          out.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await out.arrayBuffer()));
        } catch (e) {
          console.error(e);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: String(e) }));
        }
      });
    },
  };
}
