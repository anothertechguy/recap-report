// Tidies text pasted from Word, Google Docs, email or a web page before the
// editor reads it. The editor already drops fonts, colours and sizes; this
// handles what would otherwise come through wrong: Word's fake bullet lists,
// "Heading 1" (the page has one headline, so body headings start at <h2>),
// the title line journalists copy along with the story, blank spacer
// paragraphs, foreign images, and underlines on links.
import { UPLOADS } from "./api";

const blank = (el: Element) => !/[^\s\u00a0\u200b]/.test(el.textContent || "") && !el.querySelector("img");
const same = (a: string, b: string) => norm(a) === norm(b);
const norm = (s: string) => s.replace(/[\s\u00a0]+/g, " ").replace(/[’‘]/g, "'").replace(/[“”]/g, '"').trim().toLowerCase();

function retag(el: Element, tag: string): Element {
  const next = el.ownerDocument!.createElement(tag);
  while (el.firstChild) next.appendChild(el.firstChild);
  el.replaceWith(next);
  return next;
}

/**
 * @param raw       the clipboard's HTML
 * @param headline  what's in the Headline box right now
 * @returns the tidied HTML, plus `title` when the paste began with a title
 *          line and the Headline box is empty (the caller puts it there).
 */
export function cleanPaste(raw: string, headline: string): { html: string; title: string } {
  // Word writes each list item as a paragraph whose bullet or number sits
  // inside a conditional comment. Note which kind it was, then drop the marker.
  const marked = raw.replace(/<!(?:--)?\[if !supportLists\](?:--)?>([\s\S]*?)<!(?:--)?\[endif\](?:--)?>/gi, (_m, marker: string) => {
    const t = marker.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
    return `<span data-rr-marker="${/^\(?(\d+|[a-z]{1,4})[.)]/i.test(t) ? "ol" : "ul"}"></span>`;
  });
  const doc = new DOMParser().parseFromString(marked, "text/html");
  const body = doc.body;

  // Photos go through “Add photo” so they get resized and stored. Ones already
  // on the site (a photo cut and pasted within the article) are kept.
  body.querySelectorAll("img").forEach((img) => { if (!(img.getAttribute("src") || "").startsWith(UPLOADS)) img.remove(); });
  body.querySelectorAll("style, script, meta, link, title, xml").forEach((el) => el.remove());

  // Tables can't be shown on the site; keep each row as one line of text
  // rather than letting every cell become its own paragraph.
  body.querySelectorAll("table").forEach((table) => {
    if (table.querySelector("table")) return; // layout tables (emails, web pages): leave the contents as they are
    const lines = Array.from(table.querySelectorAll("tr")).map((tr) => {
      const cells = Array.from(tr.querySelectorAll("th, td")).map((c) => (c.textContent || "").replace(/[\s\u00a0]+/g, " ").trim()).filter(Boolean);
      const p = doc.createElement("p");
      p.textContent = cells.join(" — ");
      return p;
    });
    table.replaceWith(...lines);
  });

  // Word lists -> real lists.
  const isItem = (el: Element | null): el is HTMLElement =>
    !!el && el.tagName === "P" && (/MsoListParagraph/i.test(el.className) || /mso-list\s*:/i.test(el.getAttribute("style") || "") || !!el.querySelector(":scope > span[data-rr-marker]"));
  for (const first of Array.from(body.querySelectorAll("p"))) {
    if (!first.isConnected || !isItem(first)) continue;
    const list = doc.createElement(first.querySelector("[data-rr-marker]")?.getAttribute("data-rr-marker") === "ol" ? "ol" : "ul");
    first.before(list);
    let el: Element | null = first;
    while (isItem(el)) {
      const next: Element | null = el.nextElementSibling;
      const li = doc.createElement("li");
      while (el.firstChild) li.appendChild(el.firstChild);
      el.remove();
      list.appendChild(li);
      el = next;
    }
  }
  body.querySelectorAll("[data-rr-marker]").forEach((el) => el.remove());

  // A leading title line (Word's Title style or a Heading 1 at the very top).
  let title = "";
  const lead = Array.from(body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li")).find((el) => !blank(el));
  if (lead && (lead.tagName === "H1" || /MsoTitle/i.test(lead.className))) {
    const text = (lead.textContent || "").replace(/[\s\u00a0]+/g, " ").trim();
    if (!headline.trim()) { title = text; lead.remove(); }
    else if (same(text, headline)) lead.remove();
  }
  body.querySelectorAll("h1, p.MsoTitle").forEach((el) => retag(el, "h2"));

  // Blank spacer paragraphs (pressing Enter twice in Word).
  body.querySelectorAll("p, h2, h3, h4, h5, h6, li").forEach((el) => { if (blank(el)) el.remove(); });
  body.querySelectorAll("ul, ol").forEach((el) => { if (!el.querySelector("li")) el.remove(); });

  // Links arrive underlined from Docs and Word; the site styles links itself.
  body.querySelectorAll("a u").forEach((u) => u.replaceWith(...Array.from(u.childNodes)));
  body.querySelectorAll("a, a *").forEach((el) => {
    const style = el.getAttribute("style");
    if (style && /text-decoration/i.test(style)) el.setAttribute("style", style.replace(/text-decoration[^;]*;?/gi, ""));
  });

  return { html: body.innerHTML, title };
}
