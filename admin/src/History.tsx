// "Earlier versions": the safety net. Every published version of an article is
// kept for good (it is the site's git history); a draft's earlier versions are
// kept for 30 days. Any of them can be read here and put back with one button —
// and because the version being replaced stays in the list, putting one back
// can itself be undone.
import { useEffect, useMemo, useRef, useState } from "react";
import { History as HistoryIcon, Loader2, RotateCcw, X } from "lucide-react";
import { api, who, madeHere, type Doc, type Version } from "./api";

export type HistoryTarget = { kind: "published"; slug: string; version: string } | { kind: "draft"; id: string };
export type Restored = { kind: "published"; slug: string; sha: string; version: string; doc: Doc; at: string } | { kind: "draft"; id: string; version: number; doc: Doc; updatedAt: string; at: string };

const when = (iso: string) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");

/** The article's text as plain blocks — read from the HTML without ever running or loading anything in it. */
function blocks(html: string): { tag: string; text: string }[] {
  const out: { tag: string; text: string }[] = [];
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      const tag = c.tagName.toLowerCase();
      if (tag === "img") out.push({ tag: "img", text: c.getAttribute("alt") || "" });
      else if (tag === "figure") { out.push({ tag: "img", text: c.querySelector("figcaption")?.textContent || c.querySelector("img")?.getAttribute("alt") || "" }); }
      else if (tag === "ul" || tag === "ol" || tag === "div" || tag === "section") walk(c);
      else {
        if (c.querySelector("img")) out.push({ tag: "img", text: c.querySelector("img")?.getAttribute("alt") || "" });
        const text = (c.textContent || "").replace(/\s+/g, " ").trim();
        if (text) out.push({ tag, text });
      }
    }
  };
  walk(body);
  if (!out.length && body.textContent?.trim()) out.push({ tag: "p", text: body.textContent.trim() });
  return out;
}

export default function History({ target, unsaved, onClose, onRestored }: { target: HistoryTarget; unsaved: boolean; onClose: () => void; onRestored: (r: Restored) => void }) {
  const ref = target.kind === "published" ? { slug: target.slug } : { draft: target.id };
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [days, setDays] = useState(30);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Version | null>(null);
  const [view, setView] = useState<{ doc: Doc; words: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const askedAt = useRef(0);

  useEffect(() => {
    let off = false;
    api.history(ref).then((r) => { if (!off) { setVersions(r.versions); if (r.days) setDays(r.days); } }).catch((e) => { if (!off) setError(e?.message || "Couldn't load the earlier versions."); });
    return () => { off = true; };
  }, []);

  const open = async (v: Version) => {
    setPicked(v); setView(null); setAsking(false); setError("");
    if (v.gone) return;
    try { setView(v.current && target.kind === "draft" ? null : await api.version(ref, v.v)); } catch (e: any) { setError(e?.message || "Couldn't open that version."); }
  };
  const restore = async () => {
    // The confirm button appears where the first button was: the second half of a double click must not press it.
    if (!picked || busy || Date.now() - askedAt.current < 700) return;
    setBusy(true); setError("");
    try {
      if (target.kind === "published") { const r = await api.restoreArticle({ slug: target.slug, v: picked.v, baseVersion: target.version }); onRestored({ kind: "published", ...r, at: picked.at }); }
      else { const r = await api.restoreDraft(target.id, picked.v); onRestored({ kind: "draft", ...r, at: picked.at }); }
    } catch (e: any) {
      setError(e?.data?.conflict ? "Someone else updated this article a moment ago. Close this, reopen the article and try again." : e?.message || "That didn't work. Please try again.");
      setAsking(false);
    } finally { setBusy(false); }
  };
  const text = useMemo(() => (view ? blocks(view.doc.content) : []), [view]);
  const photos = text.filter((b) => b.tag === "img").length;
  const live = target.kind === "published";

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Earlier versions">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[92vh] flex flex-col">
        <div className="flex items-start gap-3 p-5 border-b border-neutral-100">
          <HistoryIcon size={20} className="mt-0.5 text-neutral-500 shrink-0" />
          <div className="min-w-0">
            <h2 className="font-semibold text-lg leading-tight">Earlier versions</h2>
            <p className="text-sm text-neutral-600 mt-1">{live
              ? "Every version that has been on the site is kept. Pick one to read it, and put it back if the article has gone wrong."
              : `This draft as it was earlier (kept for ${days} days). Pick one to read it, and go back to it if you need to.`}</p>
          </div>
          <span className="flex-1" />
          <button className="rr-btn-quiet !px-2" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          <div className="sm:w-72 shrink-0 border-b sm:border-b-0 sm:border-r border-neutral-100 overflow-y-auto max-h-48 sm:max-h-none p-2" data-testid="versions">
            {!versions && !error && <div className="p-6 flex justify-center text-neutral-400"><Loader2 className="animate-spin" /></div>}
            {versions?.length === 1 && <p className="p-3 text-sm text-neutral-500">{live ? "This article has only been published once, so there is nothing earlier to go back to." : "No earlier versions yet. One is kept each time this draft is saved after a while, changed by someone else, or loses a lot of text."}</p>}
            {versions?.map((v) => (
              <button key={v.v || "now"} disabled={v.gone} onClick={() => open(v)}
                className={`w-full text-left rounded-lg px-3 py-2.5 text-sm ${picked?.v === v.v ? "bg-neutral-900 text-white" : v.gone ? "text-neutral-400" : "hover:bg-neutral-100"}`}>
                <span className="block font-medium">{when(v.at)}</span>
                <span className={`block text-xs mt-0.5 ${picked?.v === v.v ? "text-white/80" : "text-neutral-500"}`}>
                  {v.current ? (live ? `On the site now · ${v.what}` : "The draft as it is now") : v.what}{v.by ? ` · ${who(v.by)}` : madeHere(v.v) ? " · you" : ""}{typeof v.words === "number" ? ` · ${v.words.toLocaleString("en-US")} word${v.words === 1 ? "" : "s"}` : ""}
                </span>
              </button>
            ))}
          </div>

          <div className="flex-1 min-w-0 overflow-y-auto p-5" data-testid="version-preview">
            {error && <p className="text-sm text-red-800 mb-3" role="alert">{error}</p>}
            {!picked && !error && <p className="text-sm text-neutral-500">Choose a version on the left to read it.</p>}
            {picked && !view && !error && (picked.current && !live ? <p className="text-sm text-neutral-500">This is the draft you have open.</p> : <div className="p-6 flex justify-center text-neutral-400"><Loader2 className="animate-spin" /></div>)}
            {picked && view && (<>
              <p className="text-xs uppercase tracking-wide text-neutral-500">{when(picked.at)} · {view.words.toLocaleString("en-US")} words · {photos} photo{photos === 1 ? "" : "s"}{view.doc.category ? ` · ${view.doc.category}` : ""}</p>
              <h3 className="font-headline text-2xl font-bold mt-2 mb-4">{view.doc.title || "Untitled"}</h3>
              <div className="space-y-3 text-[15px] leading-relaxed text-neutral-800">
                {text.map((b, i) => b.tag === "img"
                  ? <p key={i} className="text-sm text-neutral-500 border border-dashed border-neutral-300 rounded-lg px-3 py-2">Photo{b.text ? `: ${b.text}` : ""}</p>
                  : /^h[1-6]$/.test(b.tag) ? <p key={i} className="font-semibold text-lg pt-2">{b.text}</p>
                  : b.tag === "blockquote" ? <p key={i} className="border-l-4 border-neutral-300 pl-3 italic">{b.text}</p>
                  : b.tag === "li" ? <p key={i} className="pl-4">• {b.text}</p>
                  : <p key={i}>{b.text}</p>)}
              </div>
            </>)}
          </div>
        </div>

        <div className="p-4 border-t border-neutral-100 flex flex-wrap items-center gap-3 justify-end">
          {asking && picked ? (<>
            <p className="text-sm text-neutral-700 flex-1 min-w-[14rem]" role="status">
              {live ? <>This puts the version from <b>{when(picked.at)}</b> back on the live site.</> : <>This takes the draft back to how it was on <b>{when(picked.at)}</b>.</>}{" "}
              Nothing is lost: what's there now stays in this list, so you can switch back.{unsaved ? " Changes on this page that you haven't saved will be dropped." : ""}
            </p>
            <button key="cancel" className="rr-btn-quiet" onClick={() => setAsking(false)} disabled={busy}>Cancel</button>
            <button key="yes" className="rr-btn" onClick={restore} disabled={busy} data-testid="restore-confirm">{busy ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />} {live ? "Yes, put it back" : "Yes, go back to it"}</button>
          </>) : (<>
            <button key="close" className="rr-btn-quiet" onClick={onClose}>Close</button>
            <button key="ask" className="rr-btn" disabled={!picked || picked.current || picked.gone || !view} onClick={() => { askedAt.current = Date.now(); setAsking(true); }} data-testid="restore">
              <RotateCcw size={15} /> {live ? "Put this version back on the site" : "Go back to this version"}
            </button>
          </>)}
        </div>
      </div>
    </div>
  );
}
