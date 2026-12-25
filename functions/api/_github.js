// The published site lives in the GitHub repo; this is the only code that
// talks to it. The fine-grained token (scoped to this one repo, Contents
// read/write) is either a GITHUB_TOKEN secret in Cloudflare or — the usual
// way — pasted once by the owner into /admin and kept in draft storage
// (github.js). Either way it never leaves the server side.
//
// Everything the editor publishes is ONE atomic commit made with the Git Data
// API (blobs -> tree -> commit -> fast-forward the branch). If someone else
// published in the meantime the fast-forward is refused and the whole
// transaction re-runs against the new state, so two journalists publishing at
// the same moment can never overwrite each other.
import { HttpError } from "./_lib.js";

export const REPO = "anothertechguy/recap-report";
const API = "https://api.github.com";

export function githubRepo(env, fetchImpl = fetch) {
  const branch = env.GITHUB_BRANCH || "main";

  async function gh(path, init = {}) {
    const res = await fetchImpl(path.startsWith("http") ? path : `${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "recap-report-admin",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (res.status === 401) throw new HttpError(502, EXPIRED, { github: "expired" });
    return res;
  }
  async function ghJson(path, init) {
    const res = await gh(path, init);
    if (!res.ok) throw new Error(`GitHub ${init?.method || "GET"} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }
  const post = (body, method = "POST") => ({ method, body: JSON.stringify(body) });

  /** Current commit of the branch + every file path in it (path -> blob sha). */
  async function snapshot() {
    const ref = await ghJson(`/repos/${REPO}/git/ref/heads/${encodeURIComponent(branch)}`);
    const head = ref.object.sha;
    const tree = await ghJson(`/repos/${REPO}/git/trees/${head}?recursive=1`);
    const files = new Map();
    for (const e of tree.tree) if (e.type === "blob") files.set(e.path, e.sha);
    return { head, treeSha: tree.sha, files };
  }

  return {
    branch,
    snapshot,

    /**
     * Parsed JSON file + its version (blob sha), or null if it doesn't exist.
     * `ref` reads the file as it was at an earlier commit (see history()).
     */
    async readJson(path, ref = branch) {
      const res = await gh(`/repos/${REPO}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub GET ${path} -> ${res.status}`);
      const file = await res.json();
      const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
      return { data: JSON.parse(new TextDecoder().decode(bytes)), version: file.sha };
    },

    /**
     * Every commit that changed one file, newest first: [{ sha, at, message }].
     * This is the article's version history — git keeps all of it, for good.
     */
    async history(path, limit = 40) {
      const list = await ghJson(`/repos/${REPO}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=${limit}`);
      return list.map((c) => ({ sha: c.sha, at: c.commit?.committer?.date || c.commit?.author?.date || "", message: String(c.commit?.message || "").split("\n")[0] }));
    },

    /** Every JSON file in a folder, parsed, in one request (GraphQL). Falls back to names only. */
    async readFolder(dir) {
      try {
        const query = `query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Tree{entries{name oid object{... on Blob{text isTruncated}}}}}}}`;
        const [owner, name] = REPO.split("/");
        const out = await ghJson(`/graphql`, post({ query, variables: { owner, name, expr: `${branch}:${dir}` } }));
        if (out.errors?.length) throw new Error(out.errors[0].message);
        const entries = out.data?.repository?.object?.entries || [];
        const items = [];
        for (const e of entries) {
          if (!e.name.endsWith(".json")) continue;
          let data = null;
          if (e.object?.text && !e.object.isTruncated) { try { data = JSON.parse(e.object.text); } catch { /* listed without details */ } }
          items.push({ name: e.name, version: e.oid, data });
        }
        return items;
      } catch (err) {
        if (err instanceof HttpError) throw err; // the token is dead: the slower way round would fail too
        console.error("readFolder: GraphQL failed, listing names only:", err?.message || err);
        const { files } = await snapshot();
        return [...files].filter(([p]) => p.startsWith(dir + "/") && p.endsWith(".json")).map(([p, sha]) => ({ name: p.slice(dir.length + 1), version: sha, data: null }));
      }
    },

    /**
     * Run `plan(files)` against the latest state and commit what it returns:
     *   { message, put: [{ path, text } | { path, base64 }], del: [path], result }
     * `plan` may throw HttpError to refuse (nothing is written). Returns
     * { sha, result }. Re-plans up to 3 times if the branch moved underneath.
     */
    async transact(plan) {
      const blobCache = new Map(); // base64 uploads survive a retry
      for (let attempt = 0; attempt < 3; attempt++) {
        const snap = await snapshot();
        const { message, put = [], del = [], result } = await plan(snap.files);
        const tree = [];
        for (const f of put) {
          if (f.text !== undefined) tree.push({ path: f.path, mode: "100644", type: "blob", content: f.text });
          else {
            let sha = blobCache.get(f.path);
            if (!sha) {
              sha = (await ghJson(`/repos/${REPO}/git/blobs`, post({ content: f.base64, encoding: "base64" }))).sha;
              blobCache.set(f.path, sha);
            }
            tree.push({ path: f.path, mode: "100644", type: "blob", sha });
          }
        }
        for (const path of del) if (snap.files.has(path)) tree.push({ path, mode: "100644", type: "blob", sha: null });
        if (!tree.length) return { sha: snap.head, result };
        const newTree = await ghJson(`/repos/${REPO}/git/trees`, post({ base_tree: snap.treeSha, tree }));
        const commit = await ghJson(`/repos/${REPO}/git/commits`, post({ message, tree: newTree.sha, parents: [snap.head] }));
        const moved = await gh(`/repos/${REPO}/git/refs/heads/${encodeURIComponent(branch)}`, post({ sha: commit.sha, force: false }, "PATCH"));
        if (moved.ok) return { sha: commit.sha, result };
        const why = (await moved.text()).slice(0, 300);
        // 422 "not a fast forward" = someone else published first: go around again.
        if (moved.status === 422 && /fast.forward/i.test(why)) continue;
        if (moved.status === 403 || moved.status === 409 || moved.status === 422) {
          throw new HttpError(502, "GitHub refused the publish (branch protection or token permissions). Sean needs to check the setup.", { detail: why });
        }
        throw new Error(`GitHub PATCH ref -> ${moved.status}: ${why}`);
      }
      throw new HttpError(409, "Several people are publishing at once — please press the button again.");
    },

    /** Is commit `sha` included in what the live site was built from (`liveSha`)? */
    async isLive(sha, liveSha) {
      if (!liveSha) return { state: "unknown" };
      if (liveSha === sha) return { state: "live" };
      try {
        const cmp = await ghJson(`/repos/${REPO}/compare/${sha}...${liveSha}`);
        if (cmp.status === "ahead" || cmp.status === "identical") return { state: "live" };
      } catch { /* fall through to building */ }
      try {
        const runs = (await ghJson(`/repos/${REPO}/commits/${sha}/check-runs?per_page=50`)).check_runs || [];
        const cf = runs.filter((r) => /cloudflare/i.test(r.name) || /cloudflare/i.test(r.app?.slug || ""));
        if (cf.some((r) => r.status === "completed" && ["failure", "timed_out", "action_required"].includes(r.conclusion))) return { state: "failed" };
      } catch { /* best effort */ }
      return { state: "building" };
    },
  };
}

/** The repo backend for this request (the local dev server injects a filesystem one). */
export const repoFor = (env, data) =>
  env.__REPO && typeof env.__REPO === "object" ? env.__REPO : githubRepo({ ...env, GITHUB_TOKEN: env.GITHUB_TOKEN || data?.githubToken }, env.__FETCH || fetch);

const EXPIRED = "The site's connection to GitHub has expired or been switched off, so nothing can be published right now. Your work is safe. Someone who manages the team can renew it on the Team page.";

/** What a pasted token looks like (fine-grained "github_pat_…", or a classic "ghp_…"). */
export const looksLikeToken = (t) => typeof t === "string" && /^(github_pat_[A-Za-z0-9_]{30,255}|gh[pousr]_[A-Za-z0-9]{30,255})$/.test(t);

/**
 * Check that a token can really publish to the site's repo, without changing
 * anything on the site: read the repo, then store one small fixed blob that
 * no commit points to (the same one every time, so it never adds up). Returns { expires } — an ISO date, or
 * "" for a token that never expires. Throws a readable HttpError otherwise.
 */
export async function checkToken(token, fetchImpl = fetch) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "recap-report-admin", "X-GitHub-Api-Version": "2022-11-28" };
  let seen;
  try { seen = await fetchImpl(`${API}/repos/${REPO}`, { headers }); }
  catch { throw new HttpError(502, "Couldn't reach GitHub to check the token. Try again in a moment."); }
  if (seen.status === 401) throw new HttpError(400, "GitHub didn't accept that token. It may have been copied incompletely, or it has expired — make a new one and paste it again.");
  if (!seen.ok) throw new HttpError(400, "That token can't see the recap-report repository. When making it, under “Repository access” choose “Only select repositories” and pick recap-report.");
  const write = await fetchImpl(`${API}/repos/${REPO}/git/blobs`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ content: "recap-report editor: connection check\n", encoding: "utf-8" }) });
  if (write.status === 403 || write.status === 404) throw new HttpError(400, "That token can read the site but can't publish to it. When making it, under Permissions → Repository permissions set “Contents” to “Read and write”.");
  if (!write.ok) throw new HttpError(502, `GitHub couldn't check the token just now (it answered ${write.status}). Try again in a moment.`);
  const raw = seen.headers.get("github-authentication-token-expiration") || "";
  // GitHub writes it as "2027-12-23 05:00:00 UTC".
  let when = raw ? new Date(raw.replace(/ UTC$/, "Z").replace(" ", "T")) : null;
  if (when && isNaN(when)) when = new Date(raw);
  return { expires: when && !isNaN(when) ? when.toISOString() : "" };
}
