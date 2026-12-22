// POST /api/logout — sign this browser out.
import { handler } from "./_lib.js";
import { endSession, clearedCookie } from "./_auth.js";

export const onRequestPost = handler(async ({ env, data }) => {
  if (data.session) await endSession(env, data.session);
  return new Response(JSON.stringify({ ok: true }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": clearedCookie() },
  });
});
