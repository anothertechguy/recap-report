// Auth gate for every /api/* request. Cloudflare Access sits in front of
// /admin and /api and injects a signed JWT; we verify its signature against
// the team's public keys, plus expiry, audience, and issuer. If the Access
// env vars aren't configured yet, everything is rejected (fail closed) —
// a deploy without Access set up exposes nothing.

let jwksCache = { keys: null, fetched: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const deny = (msg, status) =>
  new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.GITHUB_TOKEN || !env.DRAFTS) {
    return deny("The editor is not configured yet (see SETUP-ADMIN.md).", 503);
  }
  // Anything that changes data must come from the editor's own pages (blocks
  // another site from posting on a signed-in journalist's behalf).
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("Origin");
    let sameSite = false;
    try { sameSite = !!origin && new URL(origin).host === new URL(request.url).host; } catch { /* malformed Origin */ }
    if (!sameSite) return deny("Bad request origin.", 403);
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return deny("Not signed in.", 401);
  try {
    const [h, p, sig] = token.split(".");
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));
    const now = Math.floor(Date.now() / 1000);
    if (!(payload.exp > now)) throw new Error("expired");
    if (payload.nbf && payload.nbf > now + 60) throw new Error("nbf");
    if (![].concat(payload.aud).includes(env.ACCESS_AUD)) throw new Error("aud");
    if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) throw new Error("iss");

    const loadKeys = async () => {
      const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
      if (!r.ok) throw new Error("certs");
      jwksCache = { keys: (await r.json()).keys || [], fetched: Date.now() };
    };
    if (!jwksCache.keys || Date.now() - jwksCache.fetched > 3600_000) await loadKeys();
    let jwk = jwksCache.keys.find((k) => k.kid === header.kid);
    // Cloudflare rotates its signing keys; look again (at most once a minute) before refusing.
    if (!jwk && Date.now() - jwksCache.fetched > 60_000) {
      await loadKeys();
      jwk = jwksCache.keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) throw new Error("kid");
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlToBytes(sig),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) throw new Error("sig");
    if (!payload.email) throw new Error("email");
    context.data.user = String(payload.email).toLowerCase();
  } catch {
    return deny("Not signed in.", 401);
  }
  return context.next();
}
