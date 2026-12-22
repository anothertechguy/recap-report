// POST /api/login — the only endpoint that works without a session.
//   { token }            a personal sign-in link (one use, 7 days)
//   { ownerKey, name }   the site owner, with the OWNER_KEY secret
import { handler, readBody, HttpError } from "./_lib.js";
import { redeemInvite, ownerSignIn, createSession, sessionCookie } from "./_auth.js";

export const onRequestPost = handler(async ({ request, env }) => {
  const body = await readBody(request);
  let person;
  if (typeof body.token === "string") person = await redeemInvite(env, body.token);
  else if (typeof body.ownerKey === "string") person = await ownerSignIn(env, body.ownerKey, body.name);
  else throw new HttpError(400, "Bad request.");
  const cookie = await createSession(env, person);
  return new Response(JSON.stringify({ ok: true, me: person.name, role: person.role }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": sessionCookie(cookie) },
  });
});
