// Sign-in for the editor, with no outside service and nothing to pay for.
//
// How it works, in one paragraph: the site owner signs in once with the
// owner key (its fingerprint is in _owner.js; an OWNER_KEY secret in
// Cloudflare, if set, replaces it). From the Team
// page they add each journalist by name and get a personal sign-in link to
// send them. A link works once and for 7 days; opening it puts a long-lived
// session cookie in that browser. Removing someone ends all their sessions.
//
// What is stored (same private KV namespace as the drafts):
//   usr:<id>               JSON { id, name, role, createdAt, createdBy } (+ the same as metadata, for listing)
//   inv:<sha256(token)>    JSON { userId }, expires after 7 days, deleted when used
//   ses:<id>:<sha256(tok)> JSON { at }, expires 400 days after it was last renewed
//
// A session is only as good as its person: every request re-reads usr:<id>,
// and name and role come from there. So once someone is removed, no session
// of theirs can work — including one written a moment later by a request
// that was still running on stale data (KV can serve a value for up to a
// minute after it changes).
//
// Only hashes of the random tokens are stored, so nothing in KV can be used
// to sign in. Tokens are 256 random bits: there is nothing to guess, so no
// lock-out counter is needed (and none could be used to lock the team out).
import { HttpError, newId, isId } from "./_lib.js";
import { kv } from "./_drafts.js";
import { OWNER_KEY_SHA256 } from "./_owner.js";

export const COOKIE = "__Host-rr_session";
const SESSION_SECONDS = 400 * 86400; // browsers cap a cookie's life at 400 days
const RENEW_AFTER_MS = 30 * 86400 * 1000; // an active session is pushed out again monthly, so nobody who uses the editor is ever signed out
export const INVITE_DAYS = 7;
const USER = "usr:", INVITE = "inv:", SESSION = "ses:";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const randomToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * The SHA-256 the owner key must hash to, or "" when there is no usable key.
 * An OWNER_KEY secret wins when set (and must be long enough that guessing is
 * hopeless — a short one counts as "not set", it never falls back); otherwise
 * the fingerprint committed in _owner.js.
 */
export async function ownerKeyHash(env, builtIn = OWNER_KEY_SHA256) {
  if (env.OWNER_KEY !== undefined && env.OWNER_KEY !== null && env.OWNER_KEY !== "") {
    return typeof env.OWNER_KEY === "string" && env.OWNER_KEY.trim().length >= 24 ? sha256(env.OWNER_KEY.trim()) : "";
  }
  return /^[0-9a-f]{64}$/.test(builtIn || "") ? builtIn : "";
}

export const cleanName = (name) => String(name ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

// ------------------------------------------------------------------ people

export async function listPeople(env) {
  const page = await kv(env).list({ prefix: USER, limit: 1000 });
  return page.keys
    .map((k) => k.metadata)
    .filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export const getPerson = async (env, id) => (isId(id) ? await kv(env).get(USER + id, "json") : null);

export async function addPerson(env, { name, role }, by) {
  const clean = cleanName(name);
  if (!clean) throw new HttpError(400, "Type the person's name.");
  if ((await listPeople(env)).some((p) => sameName(p.name, clean))) throw new HttpError(409, `There is already someone called ${clean} on the team.`);
  const person = { id: newId(), name: clean, role: role === "owner" ? "owner" : "writer", createdAt: new Date().toISOString(), createdBy: by || "" };
  await kv(env).put(USER + person.id, JSON.stringify(person), { metadata: person });
  return person;
}

/** Remove someone: their record, every browser they are signed in on, and any unused links. */
export async function removePerson(env, id) {
  const store = kv(env);
  const [sessions, invites] = await Promise.all([store.list({ prefix: `${SESSION}${id}:`, limit: 1000 }), store.list({ prefix: INVITE, limit: 1000 })]);
  await Promise.all([
    store.delete(USER + id),
    ...sessions.keys.map((k) => store.delete(k.name)),
    ...invites.keys.filter((k) => k.metadata?.userId === id).map((k) => store.delete(k.name)),
  ]);
}

// ------------------------------------------------------------ sign-in links

/** A one-time link token for this person. Only its hash is stored. */
export async function createInvite(env, person) {
  const token = randomToken();
  await kv(env).put(INVITE + (await sha256(token)), JSON.stringify({ userId: person.id }), { metadata: { userId: person.id }, expirationTtl: INVITE_DAYS * 86400 });
  return token;
}

const BAD_LINK = "This sign-in link has already been used or has expired. Ask for a new one. (If it was sent to you in the last minute, wait a minute and try again.)";

export async function redeemInvite(env, token) {
  if (typeof token !== "string" || !TOKEN.test(token)) throw new HttpError(401, BAD_LINK);
  const key = INVITE + (await sha256(token));
  const invite = await kv(env).get(key, "json");
  const person = invite && (await getPerson(env, invite.userId));
  if (!person) throw new HttpError(401, BAD_LINK);
  await kv(env).delete(key);
  return person;
}

/** The site owner's way in (first time, or after losing every signed-in browser). */
export async function ownerSignIn(env, key, name, builtIn) {
  const expected = await ownerKeyHash(env, builtIn);
  if (!expected || typeof key !== "string" || !key.trim() || (await sha256(key.trim())) !== expected) {
    throw new HttpError(401, "That owner key isn't right.");
  }
  const clean = cleanName(name);
  if (!clean) throw new HttpError(400, "Type your name.");
  const existing = (await listPeople(env)).find((p) => sameName(p.name, clean));
  if (existing?.role === "owner") return existing;
  if (existing) throw new HttpError(409, `${clean} is already on the team as a writer. Use a different name here.`);
  return addPerson(env, { name: clean, role: "owner" }, clean);
}

// ---------------------------------------------------------------- sessions

/** Start a session for this person; returns the cookie value. */
export async function createSession(env, person) {
  const token = randomToken();
  await putSession(env, `${SESSION}${person.id}:${await sha256(token)}`);
  return `${person.id}.${token}`;
}
const putSession = (env, key) => kv(env).put(key, JSON.stringify({ at: new Date().toISOString() }), { expirationTtl: SESSION_SECONDS });

/** Who a cookie belongs to, or null. A malformed cookie costs no storage read. */
export async function readSession(env, value) {
  const dot = typeof value === "string" ? value.indexOf(".") : -1;
  if (dot < 1) return null;
  const userId = value.slice(0, dot), token = value.slice(dot + 1);
  if (!isId(userId) || !TOKEN.test(token)) return null;
  const key = `${SESSION}${userId}:${await sha256(token)}`;
  const [s, person] = await Promise.all([kv(env).get(key, "json"), getPerson(env, userId)]);
  if (!s || !person) return null;
  return { key, userId, name: person.name, role: person.role === "owner" ? "owner" : "writer", at: s.at };
}

/** True (after rewriting it) when a session is old enough to be pushed out another 400 days. */
export async function renewIfDue(env, session) {
  if (Date.now() - (Date.parse(session.at) || 0) < RENEW_AFTER_MS) return false;
  await putSession(env, session.key);
  return true;
}

export const endSession = (env, session) => kv(env).delete(session.key);

export const cookieFrom = (request) => {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return "";
};
// __Host- + Secure + HttpOnly: only this exact site, only over HTTPS, never readable by page scripts.
// SameSite=Strict: never sent on a request another website started.
const ATTRS = "Path=/; HttpOnly; Secure; SameSite=Strict";
export const sessionCookie = (value) => `${COOKIE}=${value}; Max-Age=${SESSION_SECONDS}; ${ATTRS}`;
export const clearedCookie = () => `${COOKIE}=; Max-Age=0; ${ATTRS}`;
