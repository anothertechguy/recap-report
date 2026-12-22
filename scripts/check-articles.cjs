/* Data integrity check for content/articles/*.json — run before every publish
   (CI runs it on every push to main too). Verifies: valid JSON, file name =
   slug, unique ids/slugs, parseable dates, valid categories, that every
   referenced image exists in public/images/, and that each has its -800
   sibling (the site's <img srcset> points at it for phones). */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DIR = path.join(ROOT, "content/articles");
const VALID_CATS = ["Entertainment", "Lifestyle", "Business", "Health And Beauty", "Top 10", "Food", "Fashion"];
const UPLOADS = /https:\/\/therecapreport\.com\/wp-content\/uploads\/([^\s"'\\<>)]+)/g;

let errors = 0;
const fail = (msg) => { errors++; console.error("✗ " + msg); };

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
const ids = new Map(), slugs = new Map(), refs = new Set();

for (const f of files) {
  let a;
  try { a = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")); }
  catch (e) { fail(`${f}: not valid JSON (${e.message})`); continue; }

  for (const k of ["id", "title", "slug", "category", "content"]) {
    if (typeof a[k] !== "string" || !a[k].trim()) fail(`${f}: missing "${k}"`);
  }
  if (a.slug && f !== a.slug + ".json") fail(`${f}: file name must be "<slug>.json" (slug is "${a.slug}")`);
  if (a.slug && !/^[a-z0-9-]+$/.test(a.slug)) fail(`${f}: slug has invalid characters`);
  if (ids.has(a.id)) fail(`duplicate id "${a.id}": ${f} and ${ids.get(a.id)}`); else ids.set(a.id, f);
  if (slugs.has(a.slug)) fail(`duplicate slug "${a.slug}": ${f} and ${slugs.get(a.slug)}`); else slugs.set(a.slug, f);
  // (one imported WordPress article has no date; it simply sorts last)
  if (a.date && isNaN(new Date(a.date).getTime())) fail(`${f}: unparseable date "${a.date}"`);
  if (a.publishedAt && isNaN(Date.parse(a.publishedAt))) fail(`${f}: unparseable publishedAt "${a.publishedAt}"`);
  if (!VALID_CATS.includes(a.category)) fail(`${f}: invalid category "${a.category}"`);
  if (!Array.isArray(a.categories) || !a.categories.length) fail(`${f}: "categories" must be a non-empty list`);
  else {
    a.categories.forEach((c) => { if (!VALID_CATS.includes(c)) fail(`${f}: invalid category "${c}" in categories`); });
    if (a.categories[0] !== a.category) fail(`${f}: categories[0] must be the primary category`);
  }
  if (a.author !== undefined && (typeof a.author !== "object" || typeof a.author.name !== "string")) fail(`${f}: "author" must be { "name": "…" } or omitted`);

  for (const m of `${a.image || ""} ${a.content || ""}`.matchAll(UPLOADS)) refs.add(m[1]);
}

// --- every referenced image must exist locally, with its -800 sibling
let missing = 0, noVariant = 0;
for (const r of refs) {
  const rel = decodeURIComponent(r);
  if (!fs.existsSync(path.join(ROOT, "public/images", rel))) { missing++; fail(`image missing on disk: ${rel}`); continue; }
  if (/\.(png|jpe?g)$/i.test(rel) && !fs.existsSync(path.join(ROOT, "public/images", rel.replace(/\.(png|jpe?g)$/i, "-800.$1")))) {
    noVariant++; fail(`image has no -800 variant (srcset would 404 on phones): ${rel}`);
  }
}

console.log(`\narticles: ${files.length} | image refs: ${refs.size} (${missing} missing, ${noVariant} without -800) | errors: ${errors}`);
process.exit(errors ? 1 : 0);
