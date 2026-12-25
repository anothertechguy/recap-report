// One article: headline, body, cover photo and details, with the save /
// publish controls. Used for new articles, drafts and live articles alike.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, CloudUpload, ExternalLink, History as HistoryIcon, ImagePlus, Loader2, MoreHorizontal, Send, Trash2, X } from "lucide-react";
import { api, ApiError, CATEGORIES, emptyDoc, toIsoDate, toLongDate, ago, noteDraftSaved, noteDraftRemoved, noteDraftTrashed, noteDraftUntrashed, noteMyChange, DRAFTS_CHANGED, type Doc } from "./api";
import History, { type Restored } from "./History";
import { showPhoto, uploadPhoto } from "./photos";
import RichText from "./RichText";

export type Target = { kind: "new" } | { kind: "draft"; id: string } | { kind: "published"; slug: string };

type Mode = { kind: "new" } | { kind: "draft"; id: string; version: number } | { kind: "published"; slug: string; version: string };
type Live = { sha: string; slug: string; state: "building" | "live" | "failed" | "slow" };
type Dialog =
  | null
  | { type: "conflict"; message: string; retry: () => void }
  | { type: "confirm"; title: string; body: string; action: string; danger?: boolean; run: () => void }
  | { type: "desk" };

const BYLINE_KEY = "rr-byline";
const backupKey = (m: Mode | Target) => `rr-backup:${m.kind === "new" ? "new" : m.kind === "draft" ? m.id : m.slug}`;
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const sameDoc = (a: Doc, b: Doc) => JSON.stringify(a) === JSON.stringify(b);
const wordCount = (html: string) => plain(html).split(" ").filter(Boolean).length;
const longDay = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

function CoverPhoto({ url, onChange, onError }: { url: string; onChange: (url: string) => void; onError: (m: string) => void }) {
  const img = useRef<HTMLImageElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (img.current) showPhoto(img.current, url); }, [url]);
  const pick = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try { onChange(await uploadPhoto(file)); } catch (e: any) { onError(e?.message || "That photo couldn't be added."); } finally { setBusy(false); }
  };
  return (
    <div>
      <div
        className={`relative rounded-xl overflow-hidden border ${url ? "border-neutral-200" : "border-dashed border-neutral-300 bg-neutral-50"} aspect-[16/10] flex items-center justify-center`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); pick(Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"))); }}
      >
        <img ref={img} alt="" className={`w-full h-full object-cover ${url ? "" : "hidden"}`} data-testid="cover-img" />
        {!url && !busy && (
          <button type="button" onClick={() => input.current?.click()} className="flex flex-col items-center gap-2 text-neutral-500 hover:text-neutral-800 p-6 text-center">
            <ImagePlus size={26} />
            <span className="text-sm font-medium">Add a cover photo</span>
            <span className="text-xs">You can publish without one and add it later.</span>
          </button>
        )}
        {busy && <div className="absolute inset-0 bg-white/80 flex items-center justify-center text-sm text-neutral-600 gap-2"><Loader2 size={16} className="animate-spin" /> Adding photo…</div>}
      </div>
      {url && (
        <div className="flex gap-2 mt-2">
          <button type="button" className="rr-btn-quiet" onClick={() => input.current?.click()}>Replace</button>
          <button type="button" className="rr-btn-quiet" onClick={() => onChange("")}>Remove</button>
        </div>
      )}
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; pick(f); }} />
    </div>
  );
}

export default function EditorScreen({ target, onExit, onOpen, onMoved }: { target: Target; onExit: () => void; onOpen: (t: Target) => void; onMoved: (t: Target) => void }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [doc, setDoc] = useState<Doc>(emptyDoc);
  const [saved, setSaved] = useState<Doc>(emptyDoc); // what the server last accepted
  const [docKey, setDocKey] = useState("loading");
  const [loadError, setLoadError] = useState("");
  const [trashed, setTrashed] = useState(""); // the draft this link points at is in the trash
  const [busy, setBusy] = useState<"" | "saving" | "publishing" | "working">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const [live, setLive] = useState<Live | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [menu, setMenu] = useState(false);
  const [restore, setRestore] = useState<{ doc: Doc; at: number } | null>(null);
  const [deskNote, setDeskNote] = useState("");
  const [history, setHistory] = useState(false);

  const gone = useRef(false); // this screen has been left (its last save may still be on its way)
  const saveRef = useRef<(o: { quiet?: boolean; leaving?: boolean; keepalive?: boolean }) => void>(() => {});
  const handlers = useRef({ onMoved });
  handlers.current = { onMoved };
  const dirty = !sameDoc(doc, saved);
  const state = useRef({ doc, mode, dirty, busy });
  state.current = { doc, mode, dirty, busy };

  // ---- load
  useEffect(() => {
    let cancelled = false;
    setMode(null); setLoadError(""); setError(""); setLive(null); setRestore(null);
    (async () => {
      try {
        let next: Mode, d: Doc, at = "";
        if (target.kind === "new") {
          next = { kind: "new" };
          d = { ...emptyDoc(), byline: localStorage.getItem(BYLINE_KEY) || "" };
        } else {
          const r = await api.load(target.kind === "draft" ? { draft: target.id } : { slug: target.slug });
          d = r.doc;
          next = r.kind === "draft" ? { kind: "draft", id: r.id, version: r.version } : { kind: "published", slug: r.slug, version: r.version };
          at = r.meta.updatedAt;
        }
        if (cancelled) return;
        setMode(next); setDoc(d); setSaved(d); setSavedAt(at);
        setDocKey(`${backupKey(next)}:${Date.now()}`);
        // Anything this browser was holding that never reached the server?
        try {
          const b = JSON.parse(localStorage.getItem(backupKey(next)) || "null");
          if (b?.doc && !sameDoc(b.doc, d) && (!at || b.at > Date.parse(at))) setRestore(b);
        } catch { /* no backup */ }
      } catch (e: any) {
        if (!cancelled) { setTrashed(e instanceof ApiError && typeof e.data?.trashed === "string" ? e.data.trashed : ""); setLoadError(e?.message || "Couldn't open that article."); }
      }
    })();
    return () => { cancelled = true; };
  }, [target.kind, (target as any).id, (target as any).slug]);

  // ---- never lose typing: keep a copy in this browser, warn before closing the tab
  useEffect(() => {
    if (!mode || !dirty) return;
    const t = setTimeout(() => { try { localStorage.setItem(backupKey(mode), JSON.stringify({ doc, at: Date.now() })); } catch { /* storage full */ } }, 1500);
    return () => clearTimeout(t);
  }, [doc, mode, dirty]);
  useEffect(() => {
    // The copy above is written a moment after typing stops; write it at once when the page is
    // left (browser Back, tab closed, phone switching apps), so even the last second of typing is kept.
    const keep = () => {
      const { doc: d, mode: m, dirty: unsaved } = state.current;
      if (m && unsaved) try { localStorage.setItem(backupKey(m), JSON.stringify({ doc: d, at: Date.now() })); } catch { /* storage full */ }
    };
    // …and a draft is also saved for the whole team on the way out, so pressing the browser's Back
    // button or closing the tab is as safe as "All articles". (A live article is never touched this way.)
    const saveOnTheWayOut = (closing: boolean) => {
      const { doc: d, mode: m, dirty: unsaved } = state.current;
      if (!m || !unsaved || m.kind === "published") return;
      if (m.kind === "new" && (closing || (!d.title.trim() && !plain(d.content)))) return; // a closing tab can't learn the new draft's address; the copy above covers it
      saveRef.current({ quiet: true, leaving: true, keepalive: closing });
    };
    gone.current = false;
    const warn = (e: BeforeUnloadEvent) => { if (state.current.dirty) { keep(); e.preventDefault(); e.returnValue = ""; } };
    const hidden = () => { if (document.visibilityState === "hidden") keep(); };
    const closing = () => { keep(); saveOnTheWayOut(true); };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", closing);
    document.addEventListener("visibilitychange", hidden);
    return () => { gone.current = true; keep(); saveOnTheWayOut(false); window.removeEventListener("beforeunload", warn); window.removeEventListener("pagehide", closing); document.removeEventListener("visibilitychange", hidden); };
  }, []);
  // Esc backs out of whatever is open on top (a menu, a question, Earlier versions) — never out of the article.
  useEffect(() => {
    if (!menu && !dialog && !history) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || state.current.busy) return;
      if (dialog) setDialog(null); else if (menu) setMenu(false); else setHistory(false);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [menu, dialog, history]);
  const clearBackup = (m: Mode | Target) => { try { localStorage.removeItem(backupKey(m)); } catch { /* fine */ } };

  const fail = (e: any) => setError(e?.message || "Something went wrong. Please try again.");
  const set = (patch: Partial<Doc>) => { setDoc((d) => ({ ...d, ...patch })); setNote(""); };

  // ---- save a draft (also used by autosave)
  const saveDraft = useCallback(async (opts: { force?: boolean; asNew?: boolean; quiet?: boolean; leaving?: boolean; keepalive?: boolean } = {}) => {
    const { doc: d, mode: m } = state.current;
    if (!m || m.kind === "published" || state.current.busy) return;
    setBusy("saving"); state.current.busy = "saving"; if (!opts.quiet) setError("");
    try {
      const existing = m.kind === "draft" && !opts.asNew ? m : null;
      const r = await api.save({ id: existing?.id, doc: d, baseVersion: existing?.version, force: opts.force }, { keepalive: opts.keepalive });
      clearBackup(m);
      const next: Mode = { kind: "draft", id: r.id, version: r.version };
      setMode(next); setSaved(d); setSavedAt(r.updatedAt);
      state.current = { ...state.current, mode: next, dirty: !sameDoc(state.current.doc, d) }; // true at once, not a render later
      noteDraftSaved({ id: r.id, title: d.title, updatedAt: r.updatedAt, updatedBy: "you" });
      if (gone.current) { if (m.kind === "new") clearBackup(m); window.dispatchEvent(new Event(DRAFTS_CHANGED)); return; } // the front page is showing by now
      if (!existing) handlers.current.onMoved({ kind: "draft", id: r.id });
      if (!opts.quiet) setNote("Draft saved. Only the team can see it.");
    } catch (e: any) {
      if (opts.leaving || gone.current) return; // nobody is here to answer; this browser's copy is offered next time
      if (e instanceof ApiError && e.status === 409) setDialog({ type: "conflict", message: e.message, retry: () => saveDraft({ force: true }) });
      else if (e instanceof ApiError && e.data?.gone) setDialog({ type: "confirm", title: "This draft is gone", body: e.message, action: "Save as a new draft", run: () => saveDraft({ asNew: true }) });
      else if (!opts.quiet) fail(e);
    } finally { setBusy(""); state.current.busy = ""; }
  }, []);
  saveRef.current = saveDraft;

  // Autosave drafts: a little after you stop typing, and at least every 3 minutes while you type.
  const lastAuto = useRef(Date.now());
  useEffect(() => {
    if (!mode || mode.kind === "published" || !dirty) return;
    if (mode.kind === "new" && !doc.title.trim() && !plain(doc.content)) return;
    const wait = Date.now() - lastAuto.current > 180_000 ? 2_000 : 40_000;
    const t = setTimeout(() => { lastAuto.current = Date.now(); saveDraft({ quiet: true }); }, wait);
    return () => clearTimeout(t);
  }, [doc, mode, dirty, saveDraft]);

  // ---- publish / update
  const problems = useMemo(() => {
    const p: string[] = [];
    if (!doc.title.trim()) p.push("Add a headline");
    if (!doc.category) p.push("Choose a category");
    if (!plain(doc.content)) p.push("Write the article text");
    return p;
  }, [doc]);

  const publish = async (force = false) => {
    const { doc: d, mode: m } = state.current;
    if (!m || busy) return;
    setBusy("publishing"); setError(""); setNote("");
    try {
      const r = await api.publish(m.kind === "published" ? { slug: m.slug, doc: d, baseVersion: m.version, force } : { draftId: m.kind === "draft" ? m.id : undefined, doc: d });
      clearBackup(m); noteMyChange(r.sha);
      if (m.kind === "draft") noteDraftRemoved(m.id);
      if (d.byline.trim()) localStorage.setItem(BYLINE_KEY, d.byline.trim());
      const next: Mode = { kind: "published", slug: r.slug, version: r.version };
      setMode(next);
      setSaved(d); setSavedAt(new Date().toISOString());
      state.current = { ...state.current, mode: next, dirty: !sameDoc(state.current.doc, d) };
      setLive({ sha: r.sha, slug: r.slug, state: "building" });
      onMoved({ kind: "published", slug: r.slug });
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 409 && e.data?.conflict) setDialog({ type: "conflict", message: e.message, retry: () => publish(true) });
      else fail(e);
    } finally { setBusy(""); }
  };

  /** The Publish / Update button: the two moments worth a second look get one. */
  const askPublish = () => {
    if (!mode || busy) return;
    if (mode.kind !== "published") {
      setDialog({ type: "confirm", title: "Publish this to the live site?", body: "Everyone will be able to read it on therecapreport.com in about a minute. You can still change it afterwards, or take it back off the site.", action: "Publish", run: () => publish() });
      return;
    }
    const before = wordCount(saved.content), after = wordCount(doc.content);
    if (before >= 60 && after < before / 2) {
      setDialog({ type: "confirm", title: "Most of this article's text is gone", body: `The article on the site has about ${before.toLocaleString("en-US")} words; this update would leave ${after.toLocaleString("en-US")}. If that's a mistake, press Cancel and use Ctrl+Z (⌘Z on a Mac) to bring the text back, or open “Earlier versions” in the ⋯ menu.`, action: "Update anyway", danger: true, run: () => publish() });
      return;
    }
    publish();
  };

  /** An earlier version was put back (History.tsx): show it, and for a live article watch the rebuild. */
  const restored = (r: Restored) => {
    if (!mode) return;
    clearBackup(mode);
    setHistory(false); setRestore(null); setError("");
    setDoc(r.doc); setSaved(r.doc); setDocKey(`version:${Date.now()}`);
    if (r.kind === "published") {
      noteMyChange(r.sha);
      const next: Mode = { kind: "published", slug: r.slug, version: r.version };
      setMode(next); setSavedAt(new Date().toISOString());
      state.current = { ...state.current, mode: next, doc: r.doc, dirty: false };
      setLive({ sha: r.sha, slug: r.slug, state: "building" });
      setNote(`The version from ${longDay(r.at)} is going back on the site. Changed your mind? Open “Earlier versions” again — the one you just replaced is in the list.`);
    } else {
      const next: Mode = { kind: "draft", id: r.id, version: r.version };
      setMode(next); setSavedAt(r.updatedAt);
      state.current = { ...state.current, mode: next, doc: r.doc, dirty: false };
      setNote(`This is the draft as it was on ${longDay(r.at)}. The version you just left is kept under “Earlier versions”.`);
    }
  };

  // Watch the site rebuild so "it's live" means it really is.
  useEffect(() => {
    if (!live || live.state !== "building") return;
    let stop = false, tries = 0;
    const tick = async () => {
      if (stop) return;
      tries++;
      try {
        const s = await api.status(live.sha);
        if (stop) return;
        if (s.state === "live" || s.state === "failed") { setLive({ ...live, state: s.state }); return; }
      } catch { /* keep waiting */ }
      if (tries > 60) { setLive({ ...live, state: "slow" }); return; }
      setTimeout(tick, 8000);
    };
    const t = setTimeout(tick, 4000);
    return () => { stop = true; clearTimeout(t); };
  }, [live?.sha, live?.state]);

  const unpublish = async () => {
    if (!mode || mode.kind !== "published") return;
    setBusy("working"); setError("");
    try { const r = await api.unpublish(mode.slug); clearBackup(mode); noteMyChange(r.sha); noteDraftSaved({ id: r.draftId, title: doc.title, updatedAt: new Date().toISOString(), updatedBy: "you", originSlug: mode.slug }); onOpen({ kind: "draft", id: r.draftId }); } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const removeDraft = async () => {
    if (!mode) return;
    setBusy("working"); setError("");
    try { if (mode.kind === "draft") { await api.remove(mode.id); noteDraftTrashed({ id: mode.id, title: doc.title, deletedAt: new Date().toISOString(), deletedBy: "you" }); } clearBackup(mode); setSaved(doc); state.current.dirty = false; onExit(); } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const sendToDesk = async () => {
    if (!mode || mode.kind === "published") return;
    setBusy("working"); setError(""); setDialog(null);
    try { await api.request({ draftId: mode.kind === "draft" ? mode.id : undefined, doc, note: deskNote }); if (mode.kind === "draft") noteDraftRemoved(mode.id); clearBackup(mode); setSaved(doc); state.current.dirty = false; onExit(); } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const leave = () => {
    if (dirty && mode?.kind === "published") setDialog({ type: "confirm", title: "Leave without updating?", body: "Your changes to this live article haven't been published. This browser will keep them for you to restore next time you open it.", action: "Leave", run: onExit });
    else if (dirty && mode && mode.kind !== "published" && (doc.title.trim() || plain(doc.content))) saveDraft({ quiet: true }).then(onExit);
    else onExit();
  };

  if (loadError) return (
    <div className="max-w-xl mx-auto p-10 text-center">
      <p className="text-neutral-800">{loadError}</p>
      <div className="flex flex-wrap justify-center gap-2 mt-6">
        {trashed && <button className="rr-btn" disabled={!!busy} onClick={async () => {
          setBusy("working");
          try { await api.untrash(trashed); noteDraftUntrashed({ id: trashed, updatedAt: new Date().toISOString(), updatedBy: "you" }); location.reload(); }
          catch (e: any) { setLoadError(e?.message || "Couldn't bring that draft back."); setTrashed(""); } finally { setBusy(""); }
        }}>Bring it back</button>}
        <button className={trashed ? "rr-btn-quiet" : "rr-btn"} onClick={onExit}>Back to all articles</button>
      </div>
    </div>
  );
  if (!mode) return <div className="p-16 flex justify-center text-neutral-500"><Loader2 className="animate-spin" /></div>;

  const isLive = mode.kind === "published";
  const statusText = busy === "saving" ? "Saving…" : busy === "publishing" ? (isLive ? "Updating…" : "Publishing…")
    : isLive ? (dirty ? "Changes not on the site yet" : "Live on the site")
    : mode.kind === "new" ? (dirty ? "Not saved yet" : "New article")
    : dirty ? "Unsaved changes" : `Draft saved ${ago(savedAt)}`;

  return (
    <div className="min-h-screen bg-white">
      <header className="sticky top-0 z-30 h-[57px] bg-white border-b border-neutral-200 flex items-center gap-1.5 sm:gap-3 px-2 sm:px-4">
        <button type="button" onClick={leave} className="rr-btn-quiet" aria-label="All articles"><ArrowLeft size={16} /> <span className="hidden sm:inline">All articles</span></button>
        <span className={`min-w-0 text-xs sm:text-sm leading-tight flex items-center gap-1.5 ${isLive && !dirty ? "text-emerald-700" : "text-neutral-500"}`} data-testid="status">
          {isLive && !dirty && <span className="shrink-0 w-2 h-2 rounded-full bg-emerald-500" />}{statusText}
        </span>
        <span className="flex-1" />
        {!isLive && <button type="button" className="rr-btn-quiet" disabled={!!busy || !dirty} onClick={() => saveDraft()} aria-label="Save draft">Save<span className="hidden sm:inline"> draft</span></button>}
        <button type="button" className="rr-btn" disabled={!!busy || problems.length > 0 || (isLive && !dirty)} title={problems.join(" · ")} onClick={askPublish} data-testid="publish">
          {busy === "publishing" ? <Loader2 size={16} className="animate-spin" /> : <CloudUpload size={16} />}{isLive ? <>Update<span className="hidden sm:inline"> live article</span></> : "Publish"}
        </button>
        <div className="relative">
          <button type="button" className="rr-btn-quiet !px-2" aria-label="More actions" onClick={() => setMenu((v) => !v)}><MoreHorizontal size={18} /></button>
          {menu && <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} aria-hidden="true" />}
          {menu && (
            <div className="absolute z-20 right-0 top-11 w-72 max-w-[calc(100vw-1rem)] bg-white border border-neutral-200 rounded-xl shadow-lg p-1.5 text-sm" onClick={() => setMenu(false)}>
              {isLive && <a className="rr-menu" href={`/article/${mode.slug}`} target="_blank" rel="noreferrer"><ExternalLink size={15} /> View on the site</a>}
              {!isLive && <button className="rr-menu" disabled={!doc.title.trim() || !plain(doc.content)} onClick={() => setDialog({ type: "desk" })}><Send size={15} /> Send to the desk for formatting</button>}
              {mode.kind !== "new" && <button className="rr-menu" onClick={() => setHistory(true)}><HistoryIcon size={15} /> Earlier versions</button>}
              {isLive && <button className="rr-menu" onClick={() => setDialog({ type: "confirm", title: "Take this article off the site?", body: "It becomes a draft again — nothing is deleted, and publishing it later puts it back at the same address.", action: "Unpublish", danger: true, run: unpublish })}><X size={15} /> Unpublish (back to draft)</button>}
              {!isLive && <button className="rr-menu text-red-700" onClick={() => setDialog({ type: "confirm", title: mode.kind === "draft" ? "Move this draft to the trash?" : "Throw away this new article?", body: mode.kind === "draft" ? "It leaves the drafts list. It stays in the Trash on the front page for 30 days, and anyone on the team can bring it back from there." : "It hasn't been saved yet, so there is nothing to bring back afterwards.", action: mode.kind === "draft" ? "Move to trash" : "Throw away", danger: true, run: removeDraft })}><Trash2 size={15} /> {mode.kind === "draft" ? "Delete draft" : "Throw away"}</button>}
            </div>
          )}
        </div>
      </header>

      {live && (
        <div className={`px-4 py-2.5 text-sm flex items-center gap-2 justify-center ${live.state === "failed" ? "bg-red-50 text-red-800" : live.state === "live" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`} data-testid="live-banner">
          {live.state === "building" && <><Loader2 size={15} className="animate-spin" /> Sent. The site is rebuilding — this usually takes about two minutes. You can keep working or close this page.</>}
          {live.state === "live" && <><Check size={15} /> It's live. <a className="underline font-medium" href={`/article/${live.slug}`} target="_blank" rel="noreferrer">View the article</a><span className="hidden sm:inline text-emerald-700/80">· Not right? <button className="underline" onClick={() => setHistory(true)}>Go back to an earlier version</button></span></>}
          {live.state === "slow" && <>Still rebuilding — it's taking longer than usual. Check the site in a few minutes; if it hasn't appeared, tell Sean.</>}
          {live.state === "failed" && <>The site couldn't rebuild with this change, so the live site is unchanged. Your article is saved — please tell Sean.</>}
        </div>
      )}
      {restore && (
        <div className="px-4 py-2.5 text-sm bg-sky-50 text-sky-900 flex items-center gap-3 justify-center">
          This browser kept changes from {ago(new Date(restore.at).toISOString())} that were never saved.
          <button className="underline font-medium" onClick={() => { setDoc(restore.doc); setDocKey(`restored:${Date.now()}`); setRestore(null); }}>Restore them</button>
          <button className="underline" onClick={() => { clearBackup(mode); setRestore(null); }}>Discard</button>
        </div>
      )}
      {error && <div className="px-4 py-2.5 text-sm bg-red-50 text-red-800 flex items-center gap-3 justify-center" role="alert">{error}<button aria-label="Dismiss" onClick={() => setError("")}><X size={15} /></button></div>}
      {note && !error && <div className="px-4 py-2 text-sm bg-neutral-50 text-neutral-600 text-center">{note}</div>}

      <div className="max-w-6xl mx-auto px-4 py-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
        <main className="min-w-0">
          <textarea
            value={doc.title}
            onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })}
            placeholder="Headline"
            rows={1}
            aria-label="Headline"
            ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; } }}
            className="w-full resize-none font-headline text-3xl md:text-5xl font-bold leading-[1.1] text-neutral-950 placeholder:text-neutral-300 focus:outline-none mb-4"
          />
          <RichText title={doc.title} onTitle={(title) => set({ title })} docKey={docKey} html={doc.content} onChange={(content) => set({ content })} onMakeCover={(image) => set({ image })} onError={setError} />
        </main>

        <aside className="space-y-7 lg:sticky lg:top-[80px] lg:self-start">
          <section>
            <h2 className="rr-label">Cover photo</h2>
            <CoverPhoto url={doc.image} onChange={(image) => set({ image })} onError={setError} />
          </section>
          <section>
            <label className="rr-label" htmlFor="rr-cat">Category</label>
            <select id="rr-cat" className="rr-input" value={doc.category} onChange={(e) => set({ category: e.target.value, categories: [e.target.value, ...doc.categories.filter((c) => c !== e.target.value)].filter(Boolean) })}>
              <option value="">Choose…</option>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            {doc.category && (
              <div className="mt-3">
                <p className="text-xs text-neutral-500 mb-1.5">Also list it under (optional):</p>
                <div className="flex flex-wrap gap-1.5">
                  {CATEGORIES.filter((c) => c !== doc.category).map((c) => {
                    const on = doc.categories.includes(c);
                    return <button key={c} type="button" aria-pressed={on} onClick={() => set({ categories: on ? doc.categories.filter((x) => x !== c) : [...doc.categories, c] })} className={`px-2.5 py-1 rounded-full text-xs border ${on ? "bg-neutral-900 text-white border-neutral-900" : "border-neutral-300 text-neutral-600 hover:border-neutral-500"}`}>{c}</button>;
                  })}
                </div>
              </div>
            )}
          </section>
          <section>
            <label className="rr-label" htmlFor="rr-byline">Byline</label>
            <input id="rr-byline" className="rr-input" value={doc.byline} placeholder="The Recap Report" onChange={(e) => set({ byline: e.target.value })} />
            <p className="text-xs text-neutral-500 mt-1.5">The writer's name shown on the article. Leave empty for “The Recap Report”.</p>
          </section>
          <section>
            <label className="rr-label" htmlFor="rr-date">Date shown on the article</label>
            <input id="rr-date" type="date" className="rr-input" value={toIsoDate(doc.date)} onChange={(e) => set({ date: toLongDate(e.target.value) })} />
            <p className="text-xs text-neutral-500 mt-1.5">{doc.date ? "The newest dates lead the homepage." : isLive ? "Unchanged." : "Empty = the day you publish."}</p>
          </section>
          {problems.length > 0 && (
            <section className="rounded-xl bg-neutral-50 border border-neutral-200 p-4">
              <h2 className="rr-label">Before you can publish</h2>
              <ul className="text-sm text-neutral-700 list-disc pl-5 space-y-1">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </section>
          )}
        </aside>
      </div>

      {history && mode.kind !== "new" && (
        <History target={mode.kind === "published" ? { kind: "published", slug: mode.slug, version: mode.version } : { kind: "draft", id: mode.id }} unsaved={dirty} onClose={() => setHistory(false)} onRestored={restored} />
      )}
      {dialog && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            {dialog.type === "conflict" && (<>
              <h2 className="font-semibold text-lg">Someone else changed this</h2>
              <p className="text-sm text-neutral-600 mt-2">{dialog.message} If you continue, your version replaces theirs.</p>
              <div className="flex justify-end gap-2 mt-6">
                <button className="rr-btn-quiet" onClick={() => setDialog(null)}>Cancel</button>
                <button className="rr-btn-quiet" onClick={() => window.open(location.href, "_blank")}>See their version</button>
                <button className="rr-btn" onClick={() => { const r = dialog.retry; setDialog(null); r(); }}>Use mine</button>
              </div>
            </>)}
            {dialog.type === "confirm" && (<>
              <h2 className="font-semibold text-lg">{dialog.title}</h2>
              <p className="text-sm text-neutral-600 mt-2">{dialog.body}</p>
              <div className="flex justify-end gap-2 mt-6">
                <button className="rr-btn-quiet" onClick={() => setDialog(null)}>Cancel</button>
                <button className={`rr-btn ${dialog.danger ? "!bg-red-700 hover:!bg-red-800" : ""}`} onClick={() => { const r = dialog.run; setDialog(null); r(); }}>{dialog.action}</button>
              </div>
            </>)}
            {dialog.type === "desk" && (<>
              <h2 className="font-semibold text-lg">Send to the desk for formatting</h2>
              <p className="text-sm text-neutral-600 mt-2">Hand this over as-is — text and photos — and the desk will lay it out (photo placement, subheadings, category) and publish it. It leaves your drafts and shows up under Published when it's done.</p>
              <label className="rr-label mt-4" htmlFor="rr-desk">Anything they should know? (optional)</label>
              <textarea id="rr-desk" className="rr-input min-h-24" value={deskNote} onChange={(e) => setDeskNote(e.target.value)} placeholder="e.g. The man in the second photo is the mayor. Please hold until Friday." />
              <div className="flex justify-end gap-2 mt-6">
                <button className="rr-btn-quiet" onClick={() => setDialog(null)}>Cancel</button>
                <button className="rr-btn" onClick={sendToDesk}><Send size={15} /> Send</button>
              </div>
            </>)}
          </div>
        </div>
      )}
    </div>
  );
}
