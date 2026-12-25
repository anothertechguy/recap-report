// The front page of the editor: what's in progress, what's live, who did what.
import { useEffect, useMemo, useState } from "react";
import { FilePlus2, LifeBuoy, Loader2, RefreshCw, RotateCcw, Search, Trash2, Users } from "lucide-react";
import { api, ago, who, withRecentDrafts, withRecentTrash, noteDraftUntrashed, DRAFTS_CHANGED, ApiError, type Overview, type TrashRow } from "./api";
import { SignIn, NotSetUp } from "./Gate";
import type { Target } from "./EditorScreen";

/** "December 22, 2026" -> "Dec 22, 2026" (the list is tight on phones). */
const shortDate = (d: string) => d.replace(/^([A-Z][a-z]{2})[a-z]+ /, "$1 ");

export default function Dashboard({ onOpen }: { onOpen: (t: Target) => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [gate, setGate] = useState<ApiError | null>(null); // signed out, or the site isn't set up yet
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");

  const load = async () => {
    setLoading(true); setError(""); setGate(null);
    try { const o = await api.overview(); setData({ ...o, drafts: withRecentDrafts(o.drafts), trash: withRecentTrash(o.trash || []) }); }
    catch (e: any) {
      if (e instanceof ApiError && (e.status === 401 || (e.status === 503 && e.data?.setup) || e.data?.github === "expired")) { setData(null); setGate(e); }
      else setError(e?.message || "Couldn't load the articles.");
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  // A draft saved on the way out of the editor can land a moment after this page has loaded.
  useEffect(() => {
    const again = () => setData((d) => (d ? { ...d, drafts: withRecentDrafts(d.drafts) } : d));
    window.addEventListener(DRAFTS_CHANGED, again);
    return () => window.removeEventListener(DRAFTS_CHANGED, again);
  }, []);

  const published = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.published || []).filter((a) => !needle || `${a.title} ${a.category} ${a.byline}`.toLowerCase().includes(needle));
  }, [data, q]);

  const [bringing, setBringing] = useState("");
  const [showTrash, setShowTrash] = useState(false);
  const bringBack = async (t: TrashRow) => {
    setBringing(t.id); setError("");
    try {
      await api.untrash(t.id);
      noteDraftUntrashed({ id: t.id, title: t.title, updatedAt: new Date().toISOString(), updatedBy: "you" });
      onOpen({ kind: "draft", id: t.id });
    } catch (e: any) { setError(e?.message || "Couldn't bring that draft back. Please try again."); load(); }
    finally { setBringing(""); }
  };
  const daysLeft = (deletedAt?: string) => {
    const left = Math.ceil((data?.trashDays || 30) - (Date.now() - Date.parse(deletedAt || "")) / 86400000);
    return Number.isFinite(left) ? Math.max(1, left) : data?.trashDays || 30;
  };

  const tokenDays = data?.githubExpires ? Math.ceil((Date.parse(data.githubExpires) - Date.now()) / 86400000) : null;

  if (gate) return gate.status === 401 ? <SignIn onDone={load} /> : <NotSetUp error={gate} onRetry={load} />;

  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="bg-white border-b border-neutral-200">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center gap-2 sm:gap-4">
          <h1 className="font-headline text-lg sm:text-xl font-bold min-w-0 truncate">The Recap Report <span className="text-neutral-400 font-body font-medium text-base hidden sm:inline">· Editor</span></h1>
          <span className="flex-1" />
          {data && <span className="text-sm text-neutral-500 hidden md:inline">Signed in as {data.me}</span>}
          {data && <button className="rr-btn-quiet" onClick={() => { location.hash = "#/team"; }}><Users size={16} /> <span className="hidden sm:inline">{data.role === "owner" ? "Team" : "Account"}</span></button>}
          <button className="rr-btn" onClick={() => onOpen({ kind: "new" })}><FilePlus2 size={16} /> New article</button>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 py-8 space-y-10">
        {error && <div className="rounded-xl bg-red-50 text-red-800 p-4 text-sm" role="alert">{error} <button className="underline ml-2" onClick={load}>Try again</button></div>}
        {loading && !data && <div className="py-20 flex justify-center text-neutral-400"><Loader2 className="animate-spin" /></div>}
        {tokenDays !== null && tokenDays <= 21 && (
          <div className="rounded-xl bg-amber-50 text-amber-900 p-4 text-sm" role="status">
            The site's GitHub token {tokenDays <= 0 ? "runs out today" : `runs out in ${tokenDays} day${tokenDays === 1 ? "" : "s"}`}. After that nothing can be published until it's replaced.{" "}
            <a className="underline font-medium" href="#/team">Replace it on the Team page</a> (about a minute).
          </div>
        )}

        {data && (<>
          <section>
            <div className="flex items-center gap-3 mb-3">
              <h2 className="rr-h2">Drafts</h2>
              <span className="text-sm text-neutral-500">Only the team can see these.</span>
              <span className="flex-1" />
              <button className="rr-btn-quiet" onClick={load} aria-label="Refresh"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /></button>
            </div>
            {data.drafts.length === 0 && data.requests.length === 0 ? (
              <div className="rr-card p-6 text-sm text-neutral-500">No drafts. Start one with <b>New article</b> — it saves as you type, and you can come back to it any time.</div>
            ) : (
              <ul className="rr-card divide-y divide-neutral-100">
                {data.drafts.map((d) => (
                  <li key={d.id}>
                    <button className="rr-row" onClick={() => onOpen({ kind: "draft", id: d.id })}>
                      <span className="font-medium text-neutral-900 line-clamp-2 sm:line-clamp-none sm:truncate">{d.title || "Untitled draft"}</span>
                      {d.originSlug && <span className="rr-chip">was published</span>}
                      <span className="flex-1" />
                      <span className="text-xs sm:text-sm text-neutral-500 whitespace-nowrap">{who(d.updatedBy)} · {ago(d.updatedAt)}</span>
                    </button>
                  </li>
                ))}
                {data.requests.map((r) => (
                  <li key={r.id} className="rr-row !cursor-default">
                    <span className="font-medium text-neutral-500 truncate">{r.title || "Untitled"}</span>
                    <span className="rr-chip !bg-amber-100 !text-amber-900">with the desk for formatting</span>
                    <span className="flex-1" />
                    <span className="text-sm text-neutral-500 whitespace-nowrap">{who(r.by)} · {ago(r.at)}</span>
                  </li>
                ))}
              </ul>
            )}
            {data.trash.length > 0 && (
              <div className="mt-3">
              <button className="flex items-center gap-2 text-sm font-medium text-neutral-600 hover:text-neutral-900" onClick={() => setShowTrash((v) => !v)} aria-expanded={showTrash} data-testid="trash-toggle">
                <Trash2 size={15} /> Trash ({data.trash.length}) <span className="text-neutral-400 font-normal">{showTrash ? "hide" : "show"}</span>
              </button>
              {showTrash && (
                <ul className="rr-card divide-y divide-neutral-100 mt-3" data-testid="trash">
                  {data.trash.map((t) => (
                    <li key={t.id} className="rr-row !cursor-default">
                      <span className="font-medium text-neutral-600 line-clamp-2 sm:line-clamp-none sm:truncate">{t.title || "Untitled draft"}</span>
                      <span className="flex-1" />
                      <span className="text-xs sm:text-sm text-neutral-500 whitespace-nowrap hidden sm:inline">deleted by {who(t.deletedBy)} · kept {daysLeft(t.deletedAt)} more day{daysLeft(t.deletedAt) === 1 ? "" : "s"}</span>
                      <button className="rr-btn-quiet shrink-0" disabled={!!bringing} onClick={() => bringBack(t)}>{bringing === t.id ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />} Bring back</button>
                    </li>
                  ))}
                </ul>
              )}
              </div>
            )}
          </section>

          <section>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3">
              <h2 className="rr-h2">Published</h2>
              <span className="text-sm text-neutral-500 whitespace-nowrap">{data.published.length} live on the site</span>
              <span className="flex-1" />
              <label className="relative basis-full sm:basis-auto">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                <input className="rr-input !pl-9 sm:!w-56" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search published articles" />
              </label>
            </div>
            <ul className="rr-card divide-y divide-neutral-100">
              {published.map((a) => (
                <li key={a.slug}>
                  <button className="rr-row" onClick={() => onOpen({ kind: "published", slug: a.slug })}>
                    <span className="font-medium text-neutral-900 line-clamp-2 sm:line-clamp-none sm:truncate">{a.title}</span>
                    <span className="flex-1" />
                    {a.category && <span className="rr-chip hidden sm:inline">{a.category}</span>}
                    <span className="text-xs sm:text-sm text-neutral-500 whitespace-nowrap sm:w-36 text-right">{shortDate(a.date) || "—"}</span>
                  </button>
                </li>
              ))}
              {published.length === 0 && <li className="p-6 text-sm text-neutral-500">Nothing matches “{q}”.</li>}
            </ul>
          </section>

          <section className="rr-card p-4 text-sm text-neutral-600 flex gap-3" data-testid="help">
            <LifeBuoy size={18} className="shrink-0 mt-0.5 text-neutral-400" />
            <div>
              <b className="text-neutral-800">Made a mistake? Nothing here is lost for good.</b>
              <ul className="mt-1 space-y-0.5">
                <li>An article on the site went wrong — open it, press <b>⋯</b>, then <b>Earlier versions</b>, and put a good one back.</li>
                <li>Deleted a draft — it's in the <b>Trash</b> on this page for {data.trashDays || 30} days.</li>
                <li>Took an article off the site by accident — it's under Drafts; open it and press <b>Publish</b>.</li>
              </ul>
            </div>
          </section>

          {data.activity.length > 0 && (
            <section>
              <h2 className="rr-h2 mb-3">Recent activity</h2>
              <ul className="rr-card p-4 space-y-2 text-sm text-neutral-600">
                {data.activity.map((a, i) => (
                  <li key={i}><b className="text-neutral-800">{who(a.user)}</b> {a.action} “{a.title}” <span className="text-neutral-400">· {ago(a.at)}</span></li>
                ))}
              </ul>
            </section>
          )}
        </>)}
      </div>
    </div>
  );
}
