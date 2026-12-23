// The site's GitHub connection — what lets the editor publish.
//   GET  /api/github             owner only -> { connected, source, expires, at }   (never the token)
//   POST /api/github { token }   owner only: check the token can publish, then keep it
//
// The token is a fine-grained GitHub token for this one repository (Contents:
// read and write). The owner pastes it here once, and again when it expires;
// it is stored in draft storage (private to the Cloudflare account) and is
// never sent back to any browser. A GITHUB_TOKEN secret in Cloudflare, if
// set, is used instead.
import { handler, readBody, HttpError } from "./_lib.js";
import { checkToken, looksLikeToken } from "./_github.js";
import { putGithubConnection, logActivity } from "./_drafts.js";

const ownerOnly = (data) => {
  if (data.role !== "owner") throw new HttpError(403, "Only someone who manages the team can do that.");
};
const status = (github) => ({ connected: !!github, source: github?.source || "", expires: github?.expires || "", at: github?.at || "" });

export const onRequestGet = handler(async ({ data }) => {
  ownerOnly(data);
  return status(data.github);
});

export const onRequestPost = handler(async ({ request, env, data }) => {
  ownerOnly(data);
  const token = String((await readBody(request)).token ?? "").trim();
  if (!looksLikeToken(token)) throw new HttpError(400, "That doesn't look like a GitHub token. It starts with “github_pat_” — copy the whole thing from GitHub's page.");
  const { expires } = await checkToken(token, env.__FETCH || fetch);
  const at = new Date().toISOString();
  await putGithubConnection(env, { token, at, by: data.user, expires });
  await logActivity(env, data.user, "connected the site to GitHub", "");
  return { ...status({ source: env.GITHUB_TOKEN ? "cloudflare" : "editor", expires, at }), overridden: !!env.GITHUB_TOKEN };
});
