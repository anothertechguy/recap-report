# The Recap Report — therecapreport.com

React 18 + Vite 8 + Tailwind news site. **No CMS and no database for the public
site** — every article is one JSON file in `content/articles/` and all images
live in `public/images/`. The old WordPress site is retired; this repo is the
only source of truth for what's published.

Articles get into the repo two ways, and both write the same files:
- **The editor at `/admin`** — journalists write, save drafts, publish and edit
  there (see "The editor" below and SETUP-ADMIN.md).
- **You (Claude) or Sean**, by adding a JSON file (see ADDING-ARTICLES.md).

## Deployments (both auto-deploy on push to main)
- **Production**: Cloudflare Pages → therecapreport.com (builds with `CF_PAGES=1`, base `/`)
- **Staging**: GitHub Pages → anothertechguy.github.io/recap-report/ (base `/recap-report/`)

Never hardcode either base path — use `import.meta.env.BASE_URL`. Images in
article data use `https://therecapreport.com/wp-content/uploads/...` URLs which
are rewritten to local `/images/` at runtime (see `localize` in articles.ts).

## Adding a new article by hand (when Sean supplies text + photos)

Follow **ADDING-ARTICLES.md** for the file template. Key rules:

1. Copy image files into `public/images/<year>/<month>/` and reference them with
   the WP-style URL convention above. **Every png/jpg needs an `-800` sibling**
   (see "Build & performance").
2. Create `content/articles/<slug>.json` — the file name must equal the `slug`.
   Body is HTML: `<p>` paragraphs, `<h2>` subheads. Nothing else needs editing;
   `src/lib/articles.ts` picks every file up with `import.meta.glob`.
3. The `date` field ("June 22, 2026" format) controls homepage placement —
   articles are sorted newest-first (ties broken by `publishedAt`); the 3 newest
   become the hero.
4. `category` must be one of: Entertainment, Lifestyle, Business,
   Health And Beauty, Top 10, Food, Fashion. Ask the user if unclear.
5. Verify before pushing (all three must pass):
   - `node scripts/check-articles.cjs` — data integrity (JSON, dates, slugs,
     images and their `-800` siblings). It exits non-zero on any problem.
   - `npm run build` — must compile
   - `npm run preview` — check the homepage hero and the new article page in a
     browser (text renders, images load, category chip correct)
6. Push to main only after verification; that IS the production deploy.

`content/requests/*.json` are drafts journalists handed over for formatting
("Send to the desk" in the editor). Use the `desk-requests` skill for those.

## The editor (`/admin`) — added 2026-12-22

- **Source**: `admin/` (its own Vite app: `vite.admin.config.ts` → `dist/admin`,
  built last by `npm run build`, Cloudflare builds only). It is deliberately a
  separate build so it can never add weight to the public pages — don't import
  editor code from `src/`, or site components into `admin/`.
- **API**: `functions/api/*.js` (Cloudflare Pages Functions). `_middleware.js`
  gates every request: fails closed unless `DRAFTS` is bound, requires a
  same-site `Origin` on anything that changes data, requires a session cookie
  on everything except `/api/login`, and — until the site is connected to
  GitHub — lets a signed-in person reach only `/api/github`, `/api/people` and
  `/api/logout`. **The GitHub token is pasted by the owner into `/admin`**
  (`github.js` checks it can publish, then keeps it in KV as `cfg:github`; it
  is never sent to a browser or logged — keep it that way). A `GITHUB_TOKEN`
  secret in Cloudflare, if set, wins.
  `_auth.js` is the sign-in (no outside service, by Sean's choice — Cloudflare
  Access wanted a card on file): the owner signs in with the owner key, adds
  people on the Team page, each gets a one-time link; only token hashes are
  stored. **The owner key is not a setting**: `_owner.js` holds only its
  SHA-256 (safe in a public repo because the key is 256 random bits — never
  replace it with a hand-picked one). `node scripts/new-owner-key.mjs` makes a
  new key, prints it once and rewrites `_owner.js`; give the key to Sean and
  never write it to a file in the repo, a commit message or a memory. An
  `OWNER_KEY` secret in Cloudflare, if set, overrides it.
  `_lib.js` is pure logic (sanitizer, slugs, article JSON); `_github.js` is the
  only code that talks to GitHub; `_drafts.js`/`_auth.js` the only code that
  talks to KV.
- **Where things live**: drafts, unpublished photo uploads and the activity
  log are in Cloudflare KV (binding `DRAFTS`) — private. Publishing is one
  atomic commit to `main` via the Git Data API (article JSON + new photos).
  **The repo is public: never write a journalist's name or a draft into it.**
  Commit messages from the editor carry the headline only.
- **Fail-safes (added 2026-12-25 — the table in SETUP-ADMIN.md "When someone
  breaks something" is the playbook)**: nothing the editor does is permanent.
  *Published articles*: `history.js` lists the commits that touched the
  article's file and `restore.js` puts an old version back as one new commit
  (`Restore: <headline>`) — never a force-push or a rewrite, so a restore can
  itself be undone. *Drafts*: `save.js` keeps the version being replaced
  (`rev:<id>:…` in KV, 30 days) about every ten minutes and always before
  someone else's save, a forced save or a big loss of text (`worthKeeping`).
  *Deleted drafts* go to `a:trash:<id>` for 30 days (`delete.js`; their
  unpublished photos are left in KV on purpose) and come back with `restore.js`.
  The editor saves a draft on unmount and on `pagehide` (`keepalive`), asks
  before a first publish, and stops an Update that removes most of a live
  article. Keep it that way: no endpoint may destroy an article or a draft
  outright, and "who did it" stays in KV (the activity log carries the commit
  sha), never in a commit.
- **Local**: `npm run admin` runs the real editor + API against on-disk
  stand-ins (`scripts/admin-dev-plugin.mjs`; drafts in `.admin-dev/`, "publish"
  writes into this checkout; `ADMIN_SIGNIN=1` switches the real sign-in on,
  `OWNER_KEY=<24+ chars>` does the same with a throwaway key, `ADMIN_CONNECT=1`
  adds the "connect to GitHub" step with a stand-in for GitHub). `node scripts/test-admin-api.mjs` is the
  server-side test suite (also runs in `verify`). Change the API → run it.
- **Article HTML the editor writes**: `<p>`, `<h2>/<h3>`, `<blockquote>`,
  lists, links, and photos as `<img class="inline-figure" loading="lazy"
  decoding="async" …>`, wrapped in `<figure class="rr-photo">…<figcaption>`
  when captioned. The server rebuilds all HTML from an allowlist
  (`sanitizeHtml`) because article bodies are pre-rendered untouched.
- **Pasting and photos** (`admin/src/paste.ts`, `insertPhoto` in
  `RichText.tsx`) — both came out of a full simulated run on 2026-12-23 and
  must not regress: Word's fake bullets become real lists, Heading 1 becomes
  `<h2>`, a pasted title line goes to the empty Headline box, blank paragraphs
  are dropped (the server strips them too), foreign `<img>`s are removed. A
  new photo always lands as its own block *after* a selected photo (never
  replacing it), and typing/pasting with a photo selected goes into a new
  paragraph below it.
- `admin/src/main.tsx` keeps the route in state (`Route`): when a saved or
  published article gets its permanent address the editor calls `onMoved`
  (never `history.replaceState` directly), otherwise the next visit to
  `#/new` would silently keep the old article open.
- An article with no cover uses `…/uploads/site/cover-placeholder.jpg`; the
  editor shows that as "no cover yet". Don't delete `public/images/site/`.
- No paid API is used anywhere. Don't add one (Sean's rule).

## Gotchas
- `public/404.html` is for GitHub Pages only — the build strips it from
  Cloudflare deploys (see vite.config.ts). Never let it ship to Cloudflare;
  it causes redirect loops at the root domain.
- `npm test` is broken (vitest not installed) — don't rely on it.
- The newsletter signup form is cosmetic; it does not store emails.
- `src/pages export from real site/` is dead reference data, not imported.
- `generate-articles.cjs` and `scripts/import-from-wp.cjs` predate the
  per-article files (they emit the old `rawArticles` array). Don't run
  `generate-articles.cjs` — it would overwrite `src/lib/articles.ts`.
- `tailwind.config.ts` scans `content/articles/*.json` on purpose: a few older
  articles were pasted in with utility classes in their HTML and need them
  generated. Leave that glob in.

## Build & performance (added 2026-09-16 — read before touching images or routes)
- `npm run build` = `scripts/image-dims.cjs` → `vite build` → `vite build --ssr src/entry-server.tsx` →
  `scripts/prerender.mjs` → `scripts/build-admin.mjs` (the editor; skipped off Cloudflare).
  On Cloudflare builds (`CF_PAGES=1`) every route — home, categories, all articles, about/contact/
  privacy — is pre-rendered to real HTML with its own title/description/OG image, plus sitemap.xml;
  `src/main.tsx` hydrates. GitHub Pages staging still client-renders (prerender skips without CF_PAGES).
  `App.tsx` exports `Providers` + `AppRoutes` for this; add routes in BOTH `AppRoutes` and
  `entry-server.tsx#routes()`.
- Nothing may touch `window`/`document` during render (effects only). `DOMPurify` is browser-only, so
  ArticlePage passes content through untouched at build time and sanitizes on hydration.
- **Images: every referenced png/jpg needs an `-800` sibling** (`sips -Z 800 file --out name-800.ext`
  on a Mac; longest side 800, JPEG q72, never upscaled) because `srcSetFor()` in `src/lib/articles.ts`
  points every `<img>` at it for phones. `node scripts/check-articles.cjs` fails if one is missing.
  (The editor makes both sizes in the browser on upload.) Keep originals ≤ 1600px JPEG (q82);
  the 9/16 pass converted the multi-MB PNG photos to JPEG and re-pointed `articles.ts`.
- **Every local image gets intrinsic width/height** from `src/lib/image-dims.ts` (generated by
  `node scripts/image-dims.cjs`, which now runs at the start of every build — pure JS, no `sips` —
  so photos published from the editor are covered automatically; commit the file when it changes). ArticlePage uses it for the hero and every inline
  `<img>` in article HTML — this is what took the article page from CLS 0.54 to 0 on 9/16.
- Routes pre-render to flat files (`dist/about.html`, `dist/article/<slug>.html`) so Cloudflare serves
  the app's slash-less URLs directly — no 308 to a trailing slash. Sitemap/canonicals are slash-less too.
- Page-load `motion` wrappers above the fold use `initial={false}` (hero, carousel, article): a hidden
  `initial` state is baked into the pre-rendered HTML and delays LCP / shifts layout until hydration.
  Below-the-fold `whileInView` animations are fine. Third-party TradingView ticker injects after `load` + idle.
- Fonts are async (`media="print" onload="this.media='all'"` — plain quotes; a backslash-escaped
  version sat in `index.html` until 2026-12-23 and silently stopped both fonts from ever loading), hero/article images carry `fetchPriority="high"`, cards lazy.
- Accessibility rules that were fixed 9/16 and must not regress: icon buttons need `aria-label`,
  footer/newsletter fine print no lighter than `text-white/60`, category chips use the darker red
  `bg-[hsl(0_78%_38%)]`, `<main>` wraps page content, article bodies never start at `<h3>` without an
  `<h2>` (normalizeHeadings handles it).
