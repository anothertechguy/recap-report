# The editor (`/admin`) — one-time setup (Sean's checklist)

The editor's code is already live with the site, but it stays locked until
one thing exists in Cloudflare (a place for drafts) and the site has been
connected to GitHub from inside the editor. Until then it fails closed —
nothing is exposed. About 5 minutes, free plans only, no card needed
anywhere, and **nothing here uses a paid API**.

Open `therecapreport.com/admin` at any point — it tells you what's left.

## How it works (30-second version)

```
journalist ──▶ therecapreport.com/admin        (signed in with a personal link)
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
- **Signing in** needs no outside service: you add each journalist by name on
  the editor's Team page and send them the personal link it gives you.

## 1. A place for drafts (Cloudflare KV)

[Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/workers/kv/namespaces)
→ **Storage & Databases → KV → Create** a namespace named `recap-drafts`.

Then **Workers & Pages → recap-report → Settings → Bindings → Add → KV
namespace**: variable name **`DRAFTS`** (exactly), namespace `recap-drafts`.
Production only.

Then **Deployments → latest production deployment → ⋯ → Retry deployment**
so the binding takes effect. That is the only thing to do in Cloudflare.

(In a Claude Code session that has the Cloudflare connector, Claude can do
this step for you: "create the DRAFTS storage for the editor".)

## 2. Sign in

Open `therecapreport.com/admin` → **I run this site** → your name + the
owner key (see below). That browser stays signed in.

## 3. Connect the site to GitHub (lets the editor publish)

Right after you sign in the first time, the editor shows **"One last step:
connect the site to GitHub"** and walks you through it:

1. Its link opens GitHub's "new token" page with the name and the one
   permission (**Contents: Read and write**) already filled in.
2. Under **Repository access** choose **Only select repositories** →
   `recap-report`.
3. **Generate token**, copy it, paste it into the editor, **Connect**.

The editor checks the token can really publish before keeping it, and says
exactly what to change if it can't. The token is kept in the draft storage
(private to your Cloudflare account), is never shown again to anyone, and
never goes near chat, email or this repo.

- **It expires** (GitHub's default is about a year). The editor's front page
  reminds you three weeks ahead; **Team → Publishing connection → Replace the
  token** takes a minute. If it does lapse, drafts keep saving and publishing
  starts again as soon as you replace it.
- **Prefer a Cloudflare secret?** A Secret named `GITHUB_TOKEN` (Workers &
  Pages → recap-report → Settings → Variables and Secrets), if present, is
  used instead of the pasted one.

### The owner key (nothing to set up)

The owner key is how you sign in the first time, and your way back in if you
ever lose access. It is **not** a Cloudflare setting: it was generated once
(256 random bits) and only its fingerprint is in the code
(`functions/api/_owner.js`), so there is nothing to enter anywhere. Keep the
key itself in your password manager — it is not written down in this repo or
anywhere else.

- **Replace it** (lost, leaked, or just because): `node scripts/new-owner-key.mjs`
  prints a new key once and updates the fingerprint; commit and push that
  file. When the deploy finishes the new key works and the old one doesn't.
  Or ask Claude Code: "make a new owner key".
- **Need it changed this minute, without a deploy?** Add a Secret named
  `OWNER_KEY` (24+ characters) in Cloudflare and retry the deployment — while
  it exists it is the owner key and the built-in one is ignored.

## 4. Add the team

1. Open the editor's **Team** page.
2. **Add someone** → type the journalist's name → you get a sign-in
   link. Send it to them by text or email. They open it and press **Sign in
   on this device**; there is no password and nothing for them to set up.
3. Tick **Can also add and remove people** for anyone who should manage the
   team too (the client, for instance).

Good to know:
- A link works **once** and for **7 days**. It's a key — only send it to the
  person it's for. Need another (new phone, expired, lost)? **New sign-in
  link** next to their name; they can also make one for their own second
  device under **Account**.
- People stay signed in as long as they use the editor at least once every
  13 months.
- **Remove** signs someone out on every device immediately (within a
  minute) and kills any unused link. Their drafts and articles stay.
- Lost every signed-in browser? Sign in with the owner key again. Owner key
  leaked or lost? Make a new one (see "The owner key" above), then look over
  the Team page and remove anyone you don't recognize. Sessions that already
  exist keep working, so nobody on the team is locked out.

## 5. Let the token push to `main`

The editor publishes by committing straight to `main` with your token — the
same thing you do when you push. `main` currently requires the `verify`
check for everyone **except admins**, which is exactly right: leave "Do not
allow bypassing the above settings" **off**. If publishing ever says "GitHub
refused the publish", this is the first place to look.

`verify` still runs on every push to `main` and will email you if a publish
ever produces bad data — and a failed Cloudflare build never replaces the
live site, it just doesn't go out.

## Test before you hand it over

1. Open `therecapreport.com/admin` in a private window → it says you're not
   signed in. Sign in with the owner key in your normal window.
2. **New article** → headline "TEST — delete me", a line of text, a category
   → **Save draft**. Go back: it's under Drafts.
3. Open it → **Publish** (no photo). The banner should go from "rebuilding"
   to "It's live" in about two minutes. Check the site.
4. Open it again from Published → add a cover photo and a photo in the text
   → **Update live article**. Check the site again.
5. ⋯ → **Unpublish**, confirm it's gone from the site, then ⋯ → **Delete draft**.
6. Team → add "Test Person" → open their link in the private window → press
   **Sign in on this device**. Remove them → reload the private window →
   signed out.

If step 3 fails with "GitHub refused the publish", revisit step 5 above; if
it says the connection to GitHub has expired, replace the token on the Team
page.

## Trying it on your own computer (no accounts needed)

    npm run admin        # http://127.0.0.1:8090/admin/

Runs the real editor against stand-ins on disk: "publishing" writes into
`content/articles/` and `public/images/` in your checkout, drafts go to
`.admin-dev/` (git-ignored), and you're signed in automatically
(`ADMIN_SIGNIN=1 npm run admin` switches the real sign-in on, with your real
owner key; add `ADMIN_CONNECT=1` to start from "not connected to GitHub yet"
with a stand-in for GitHub's token check). Good for seeing changes to the editor before they ship.
`node scripts/test-admin-api.mjs` runs the server-side tests.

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
- The GitHub token expires about yearly (step 3; the editor reminds you).
  Nothing else needs maintenance.
- Who did what is on the editor's front page under "Recent activity" (kept
  180 days). Commit messages deliberately don't name the journalist.
- Every publish is a normal commit, so anything can be undone with
  `git revert` if it ever comes to that.
- Want the emailed-code login instead (Cloudflare Access)? It's stronger —
  nothing to forward or leak — but Cloudflare asks for a card on file to
  turn it on, which is why this site uses its own sign-in. It can be put in
  front of `/admin` and `/api` later without changing the editor.
