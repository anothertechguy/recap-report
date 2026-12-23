// The gate in front of every /api/* request.
//
//  1. Until draft storage is connected (see SETUP-ADMIN.md) everything is
//     refused — a deploy without its settings exposes nothing.
//  2. Anything that changes data must come from the editor's own pages.
//  3. Every request except signing in needs a valid session cookie (_auth.js).
//  4. Until the site is connected to GitHub, a signed-in person can only reach
//     the pages needed to connect it (github.js) and to manage the team.
import { json } from "./_lib.js";
import { COOKIE, cookieFrom, readSession, renewIfDue, sessionCookie, ownerKeyHash } from "./_auth.js";
import { getGithubConnection } from "./_drafts.js";

const NO_SESSION_NEEDED = new Set(["/api/login"]);
const NO_GITHUB_NEEDED = new Set(["/api/logout", "/api/people", "/api/github"]);

export async function onRequest(context) {
  const { request, env } = context;

  const missing = [!env.DRAFTS && "DRAFTS", !(await ownerKeyHash(env)) && "OWNER_KEY"].filter(Boolean);
  if (missing.length) return json({ error: "The editor is not configured yet (see SETUP-ADMIN.md).", setup: true, missing }, 503);
  const path = new URL(request.url).pathname.replace(/\/+$/, "");

  // Blocks another website from acting on a signed-in journalist's behalf.
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("Origin");
    let sameSite = false;
    try { sameSite = !!origin && new URL(origin).host === new URL(request.url).host; } catch { /* malformed Origin */ }
    if (!sameSite) return json({ error: "Bad request origin." }, 403);
  }

  if (NO_SESSION_NEEDED.has(path)) return context.next();

  let session = null;
  try { session = await readSession(env, cookieFrom(request)); } catch (e) { console.error("session read failed", e); }
  if (!session) return json({ error: "Not signed in.", signedOut: true }, 401);
  context.data.user = session.name;
  context.data.userId = session.userId;
  context.data.role = session.role;
  context.data.session = session;

  // The GitHub connection: a Cloudflare secret if there is one, otherwise the token an owner saved from /admin.
  let saved = null;
  if (!env.GITHUB_TOKEN) try { saved = await getGithubConnection(env); } catch (e) { console.error("github connection read failed", e); }
  context.data.githubToken = env.GITHUB_TOKEN || saved?.token || "";
  context.data.github = env.GITHUB_TOKEN ? { source: "cloudflare" } : saved ? { source: "editor", expires: saved.expires || "", at: saved.at || "" } : null;
  if (!context.data.githubToken && !(env.__REPO && typeof env.__REPO === "object") && !NO_GITHUB_NEEDED.has(path)) {
    return json({ error: "The editor isn't connected to GitHub yet, so it can't load or publish articles.", setup: true, missing: ["GITHUB_TOKEN"], canConnect: session.role === "owner" }, 503);
  }

  const response = await context.next();
  let renewed = false;
  try { renewed = await renewIfDue(env, session); } catch (e) { console.error("session renew failed", e); }
  if (!renewed) return response;
  const out = new Response(response.body, response);
  out.headers.append("Set-Cookie", sessionCookie(cookieFrom(request)));
  return out;
}

export { COOKIE };
