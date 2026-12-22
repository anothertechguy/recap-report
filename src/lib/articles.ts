export interface Article {
  id: string;
  title: string;
  excerpt: string;
  category: string;
  categories: string[];
  image: string;
  slug: string;
  author: {
    name: string;
    avatar: string;
    email: string;
  };
  date: string;
  readTime: string;
  content?: string;
  /** ISO timestamp of first publication — orders articles that share a `date`. */
  publishedAt?: string;
  updatedAt?: string;
}

/** Strip HTML and return a clean text excerpt from article content */
export const getExcerpt = (article: Article, maxLen = 120): string => {
  if (!article.content) return "";
  const text = article.content
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Strip leading date if present
  const stripped = text.replace(/^(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\s*/i, "");
  if (stripped.length <= maxLen) return stripped;
  return stripped.slice(0, maxLen).replace(/\s+\S*$/, "") + "…";
};

const defaultAuthor = {
  name: "The Recap Report",
  avatar: "https://therecapreport.com/wp-content/uploads/2021/11/favicon.png",
  email: "info@therecapreport.com",
};

// Every article is its own JSON file in content/articles/ (file name = slug).
// The admin editor (/admin) and Claude both write those files; nothing else
// needs touching to add or change an article. See ADDING-ARTICLES.md.
type StoredArticle = Omit<Article, "author"> & { author?: Partial<Article["author"]> };
const stored = import.meta.glob<StoredArticle>("../../content/articles/*.json", { eager: true, import: "default" });
const rawArticles: Article[] = Object.values(stored).map((a) => ({
  ...a,
  author: { ...defaultAuthor, ...(a.author || {}) },
}));


// Article imagery is copied into public/images/ (same path structure as the old
// WordPress uploads dir) because therecapreport.com's WordPress site is being
// retired — rewrite every reference to serve from this site instead.
const WP_UPLOADS = "https://therecapreport.com/wp-content/uploads/";
const LOCAL_UPLOADS = `${import.meta.env.BASE_URL}images/`;
const localize = (s: string) => s.split(WP_UPLOADS).join(LOCAL_UPLOADS);

// Newest first — the homepage sections (hero, latest reports, trending…) all
// derive from array order. Articles sharing a `date` are ordered by
// `publishedAt` (newest first); an unparseable date sorts last.
const dateOf = (a: Article) => Date.parse(a.date) || 0;
const stampOf = (a: Article) => (a.publishedAt ? Date.parse(a.publishedAt) || 0 : 0);
export const articles: Article[] = rawArticles
  .map((a) => ({
    ...a,
    image: localize(a.image),
    author: { ...a.author, avatar: localize(a.author.avatar) },
    content: a.content ? localize(a.content) : a.content,
  }))
  .sort((a, b) => dateOf(b) - dateOf(a) || stampOf(b) - stampOf(a) || a.slug.localeCompare(b.slug));

/** Responsive candidates for an article image: every referenced png/jpg has an -800px
 *  sibling generated alongside it in public/images (see perf notes in CLAUDE.md). */
export const srcSetFor = (url: string): string | undefined =>
  /\.(png|jpe?g)$/i.test(url) ? `${url.replace(/\.(png|jpe?g)$/i, "-800.$1")} 800w, ${url} 1600w` : undefined;

export const trendingHeadlines = articles.map(a => a.title).slice(0, 8);

export const categories = [
  "Entertainment",
  "Lifestyle",
  "Business",
  "Health And Beauty",
  "Top 10",
  "Food",
  "Fashion",
];
