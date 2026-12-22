# Adding articles to The Recap Report

Most articles now come in through the editor at `/admin` (journalists write and
publish there — see SETUP-ADMIN.md). This page is for adding one **by hand**,
which is still fully supported: both routes produce the same file.

Every article is one JSON file: `content/articles/<slug>.json`. There is no
list to update — the site picks up every file in that folder.
**The site sorts articles by their `date` field, newest first**, and the
homepage flows from that order: the 3 newest are the hero slider, then the
featured carousel, latest reports, trending, and spotlight each take the next
most-recent unused story — so nothing repeats and nothing new gets buried.
Articles sharing a date are ordered by `publishedAt`, newest first.

## The file template

`content/articles/headline-as-a-url-slug.json` — the file name is the slug.

```json
{
  "id": "headline-as-a-url-slug",
  "title": "Headline Exactly As It Should Appear",
  "excerpt": "...",
  "category": "Business",
  "categories": ["Business", "Entertainment"],
  "image": "https://therecapreport.com/wp-content/uploads/2026/06/hero.jpg",
  "slug": "headline-as-a-url-slug",
  "date": "June 22, 2026",
  "readTime": "5 min read",
  "author": { "name": "Jordan Ellis" },
  "publishedAt": "2026-06-22T15:30:00.000Z",
  "content": "<p>Body as HTML…</p>"
}
```

- `id` — any string no other article uses. Use the slug. (Older articles have
  numbers; that's fine.)
- `excerpt` — literally `"..."`; the excerpt is derived from `content`.
- `category` — the PRIMARY category; `categories` — primary first, then any
  secondaries. Valid values (exact spelling): `Entertainment`, `Lifestyle`,
  `Business`, `Health And Beauty`, `Top 10`, `Food`, `Fashion`.
- `slug` — lowercase, hyphens, no punctuation. This is the URL; don't change
  it after publishing.
- `date` — full month name. `publishedAt` — the moment it's first published
  (ISO); only used to order same-day articles.
- `readTime` — word count ÷ 200, rounded, minimum 1.
- `author` — **omit it** for the default "The Recap Report" byline; otherwise
  just `{ "name": "…" }`.
- `content` — paragraphs in `<p>`, subheads in `<h2>`. It's a JSON string, so
  escape `"` as `\"` and join tags with `\n` or nothing.

## Images

Images are served from this repo, not from WordPress (the old WP site is gone).

1. Put image files under `public/images/<year>/<month>/…` (any structure works,
   the year/month convention just matches the existing files).
2. In the entry, reference them with the **old WordPress-style URL**:
   `https://therecapreport.com/wp-content/uploads/<year>/<month>/<file>` —
   the app rewrites that prefix to the local `/images/` folder at runtime
   (see `localize` in `src/lib/articles.ts`).
3. Every png/jpg needs a phone-size sibling next to it named `<name>-800.<ext>`
   (longest side 800px): `sips -Z 800 photo.jpg --out photo-800.jpg` on a Mac.
   `check-articles.cjs` fails without it.
   Referencing `/images/...` directly in content won't work on GitHub Pages,
   so stick with the WP-style URL convention.

## Publish checklist

1. `node scripts/check-articles.cjs` — must report 0 errors.
2. `npm run build` — must pass.
3. `npm run preview` and spot-check the homepage hero and the new article page
   (text, images, category chip).
4. Commit and push to `main`. That's the deploy: Cloudflare Pages (therecapreport.com)
   and GitHub Pages (staging) both rebuild automatically in ~1 minute.
