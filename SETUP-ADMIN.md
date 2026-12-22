# The editor (`/admin`) — one-time setup (Sean's checklist)

The editor's code ships with the site, but it stays locked until the steps
below are done: until then every action answers "not configured" (it fails
closed — nothing is exposed). About 20 minutes, all on free plans, and
**nothing here uses a paid API**.

## How it works (30-second version)

```
journalist ──▶ therecapreport.com/admin        (Cloudflare Access: email-code login)
                  │
                  ├─ Save draft / add photo ──▶ Cloudflare KV   (private, instant, never public)
                  │
                  └─ Publish / Update ───────▶ one commit to `main` on GitHub
                                                 content/articles/<slug>.json + photos
                                                 └▶ Cloudflare Pages rebuilds (~2 min) ──▶ live
```

- **Drafts are private.** They live in Cloudflare KV, not in the repo (the
  repo is public). Only publishing — and "Send to the desk" — writes to GitHub.
- **Editing a published article** loads it from GitHub and commits the change
  back. "Unpublish" turns it back into a draft.
- **Two people at once** can't overwrite each other: the second one to save
  is told who saved first and chooses what to do.

## 1. A place for drafts (Cloudflare KV)

Cloudflare dashboard → **Storage & Databases → KV → Create** a namespace
named `recap-drafts`.

Then **Workers & Pages → the recap-report project → Settings → Bindings → Add
→ KV namespace**: variable name **`DRAFTS`** (exactly), namespace
`recap-drafts`. Add it for Production.

## 2. A GitHub token (lets the editor publish)

github.com → Settings → Developer settings → **Fine-grained tokens** → Generate:

- Repository access: **Only** `anothertechguy/recap-report`
- Permissions: **Contents: Read and write** — nothing else
- Expiration: 1 year (put a reminder on your calendar; when it lapses,
  publishing fails with "Sean needs to check the setup")

Keep the token for step 3. Don't paste it into chat or commit it anywhere.

## 3. Cloudflare Pages environment variables

Workers & Pages → recap-report → Settings → **Variables and Secrets** (Production):

| Variable | Value | Type |
|---|---|---|
| `GITHUB_TOKEN` | the token from step 2 | **Secret** |
| `ACCESS_TEAM_DOMAIN` | `<your-team>.cloudflareaccess.com` (from step 4) | Text |
| `ACCESS_AUD` | the Access app's Audience (AUD) tag (from step 4) | Text |

## 4. The login wall (Cloudflare Access)

Cloudflare dashboard → **Zero Trust** (first time: pick a team name — that
gives you `<team>.cloudflareaccess.com` — and choose the **Free** plan.
Cloudflare asks for a payment method at this step even though Free is $0 and
capped at 50 people, so it can't grow into a bill) → Access → Applications → Add:

- Type: **Self-hosted**. One app, two paths — add both as application domains:
  `therecapreport.com/admin` and `therecapreport.com/api`
- Identity: **One-time PIN** (a code emailed to them — no passwords to manage)
- Policy: Allow → Include → **Emails** → every journalist's email, plus yours.
  This list *is* the user list: add someone here to give them access, remove
  them to take it away. (Free for up to 50 people.)
- Session duration: 24 hours is fine, a week is friendlier.
- Copy the app's **Audience (AUD) tag** (Overview tab) into step 3.

Then **Deployments → Retry deployment** on the latest one so the settings
from steps 1–4 take effect.

## 5. Let the token push to `main`

The editor publishes by committing straight to `main` with your token — the
same thing you do when you push. If `main` has a branch-protection rule:
github.com → the repo → Settings → Branches → the `main` rule → make sure
**"Do not allow bypassing the above settings" is off** (so you, the owner,
and therefore your token, can push). If publishing ever says "GitHub refused
the publish", this is the first place to look.

`verify` still runs on every push to `main` and will email you if a publish
ever produces bad data — and a failed Cloudflare build never replaces the
live site, it just doesn't go out.

## 6. Clean up the old pipeline (optional)

The previous portal used an Anthropic API key in GitHub Actions. That
workflow is gone; if you ever added the secret, remove it:

    gh secret delete ANTHROPIC_API_KEY --repo anothertechguy/recap-report

## Test before you hand it over

1. Open `therecapreport.com/admin` in a private window → you get the
   email-code login; an email that isn't on the list is refused.
2. **New article** → headline "TEST — delete me", a line of text, a category
   → **Save draft**. Close the tab, reopen `/admin`: it's under Drafts.
3. Open it → **Publish** (no photo). The banner should go from "rebuilding"
   to "It's live" in about two minutes. Check the site.
4. Open it again from Published → add a cover photo and a photo in the text
   → **Update live article**. Check the site again.
5. ⋯ → **Unpublish**, confirm it's gone from the site, then ⋯ → **Delete draft**.

If step 3 fails with "GitHub refused the publish", revisit step 5; with "not
configured", revisit steps 1 and 3 and redeploy.

## Trying it on your own computer (no accounts needed)

    npm run admin        # http://127.0.0.1:8090/admin/

Runs the real editor against stand-ins on disk: "publishing" writes into
`content/articles/` and `public/images/` in your checkout, drafts go to
`.admin-dev/` (git-ignored), and there's no login. Good for seeing changes to
the editor before they ship. `node scripts/test-admin-api.mjs` runs the
server-side tests.

## "Send to the desk" — formatting help without any API bill

A journalist who'd rather not lay out an article can choose ⋯ → **Send to the
desk for formatting**. That commits their text, note and photos to
`content/requests/` (public, like everything in the repo) and shows the
draft as "with the desk". To process them, open Claude Code on this repo and
say **"handle the desk requests"** — the `desk-requests` skill formats each
one, publishes it, and removes the request. That runs on your Claude
subscription, not on API credits.

## Ongoing

- Free-plan limits (checked 2026-12-22; Cloudflare's dashboard has the current
  numbers). None of them can bill you — when one is reached, that action just
  fails until the next day (or month) and nothing on the public site is affected:
  - Draft storage (KV): 1,000 writes a day (a draft save or a photo is one or
    two), 1,000 list calls a day (opening the editor's front page is one),
    100,000 reads a day, 1 GB.
  - Pages: 500 builds a month — every publish or update is one build.
  - Editor API calls: 100,000 a day.
  - Access: 50 people.
- The GitHub token expires yearly (step 2). Nothing else needs maintenance.
- Who did what is on the editor's front page under "Recent activity" (kept
  180 days). Commit messages deliberately don't name the journalist.
- Every publish is a normal commit, so anything can be undone with
  `git revert` if it ever comes to that.
