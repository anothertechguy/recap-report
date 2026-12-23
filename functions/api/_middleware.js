// The gate in front of every /api/* request.
//
//  1. Until the site owner has finished setup (see SETUP-ADMIN.md) everything
//     is refused — a deploy without its settings exposes nothing.
//  2. Anything that changes data must come from the editor's own pages.
//  3. Every request except signing in needs a valid session cookie (_auth.js).
import { json } from "./_lib.js";
import { COOKIE, cookieFrom, readSession, renewIfDue, sessionCookie, ownerKeyHash } from "./_auth.js";

const NO_SESSION_NEEDED = new Set(["/api/login"]);

export async function onRequest(context) {
  const { request, env } = context;

  const missing = [!env.DRAFTS && "DRAFTS", !env.GITHUB_TOKEN && "GITHUB_TOKEN", !(await ownerKeyHash(env)) && "OWNER_KEY"].filter(Boolean);
  if (missing.length) return json({ error: "The editor is not configured yet (see SETUP-ADMIN.md).", setup: true, missing }, 503);

  // Blocks another website from acting on a signed-in journalist's behalf.
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("Origin");
    let sameSite = false;
    try { sameSite = !!origin && new URL(origin).host === new URL(request.url).host; } catch { /* malformed Origin */ }
    if (!sameSite) return json({ error: "Bad request origin." }, 403);
  }

  if (NO_SESSION_NEEDED.has(new URL(request.url).pathname.replace(/\/+$/, ""))) return context.next();

  let session = null;
  try { session = await readSession(env, cookieFrom(request)); } catch (e) { console.error("session read failed", e); }
  if (!session) return json({ error: "Not signed in.", signedOut: true }, 401);
  context.data.user = session.name;
  context.data.userId = session.userId;
  context.data.role = session.role;
  context.data.session = session;

  const response = await context.next();
  let renewed = false;
  try { renewed = await renewIfDue(env, session); } catch (e) { console.error("session renew failed", e); }
  if (!renewed) return response;
  const out = new Response(response.body, response);
  out.headers.append("Set-Cookie", sessionCookie(cookieFrom(request)));
  return out;
}

export { COOKIE };
