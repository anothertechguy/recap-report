// GET /api/status?sha=<commit> — has the live site picked up this publish yet?
// -> { state: "live" | "building" | "failed" | "unknown" }
// The build stamps the commit it was built from into /build.json.
import { handler, HttpError } from "./_lib.js";
import { repoFor } from "./_github.js";

export const onRequestGet = handler(async ({ request, env, data }) => {
  const sha = new URL(request.url).searchParams.get("sha");
  if (!/^[0-9a-f]{40}$/.test(sha || "")) throw new HttpError(400, "Bad request.");
  let liveSha = "";
  try {
    const res = await env.ASSETS.fetch(new URL("/build.json", request.url));
    if (res.ok) liveSha = (await res.json()).commit || "";
  } catch { /* unknown */ }
  return repoFor(env, data).isLive(sha, liveSha);
});
