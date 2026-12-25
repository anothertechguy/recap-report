// The Team page: who can use the editor, and sign-in links. People who manage
// the team see everyone; a writer sees only their own account.
import { useEffect, useState } from "react";
import { ArrowLeft, Link2, Loader2, LogOut, Trash2, UserPlus } from "lucide-react";
import { api, joinUrl, notePersonAdded, notePersonRemoved, withRecentPeople, type GitHubLink, type Team as TeamData } from "./api";
import { ConnectGitHub, CopyBox } from "./Gate";

interface Fresh { name: string; url: string; mine: boolean }

export default function Team({ onExit, onSignedOut }: { onExit: () => void; onSignedOut: () => void }) {
  const [data, setData] = useState<TeamData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [name, setName] = useState("");
  const [manager, setManager] = useState(false);
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const [github, setGithub] = useState<GitHubLink | null>(null);
  const [replacing, setReplacing] = useState(false);

  const load = async () => {
    try {
      const got = await api.team();
      const team = got.role === "owner" ? { ...got, people: withRecentPeople(got.people) } : got;
      setData(team);
      if (team.role === "owner") setGithub(await api.github().catch(() => null));
    } catch (e: any) { if (e?.status === 401) return onSignedOut(); setError(e?.message || "Couldn't load the team."); }
  };
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  useEffect(() => { load(); }, []);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setError("");
    try { await fn(); } catch (e: any) { if (e?.status === 401) return onSignedOut(); setError(e?.message || "That didn't work. Try again."); } finally { setBusy(""); }
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    run("add", async () => {
      const r = await api.addPerson(name, manager);
      notePersonAdded(r.person);
      setFresh({ name: r.person.name, url: joinUrl(r.token), mine: false });
      setData((d) => (d ? { ...d, people: [...d.people, r.person] } : d));
      setName(""); setManager(false);
    });
  };
  const link = (id: string | undefined, who: string, mine: boolean) =>
    run(`link:${id || "me"}`, async () => { const r = await api.signInLink(id); setFresh({ name: who, url: joinUrl(r.token), mine }); });
  const remove = (id: string, who: string) => {
    if (!window.confirm(`Remove ${who}? They'll be signed out everywhere and can't get back in. Their drafts and articles stay.`)) return;
    run(`remove:${id}`, async () => { await api.removePerson(id); notePersonRemoved(id); setData((d) => (d ? { ...d, people: d.people.filter((p) => p.id !== id) } : d)); setFresh(null); });
  };
  const signOut = () => run("out", async () => { await api.logout(); onSignedOut(); });

  const owner = data?.role === "owner";
  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="bg-white border-b border-neutral-200">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center gap-4">
          <button className="rr-btn-quiet" onClick={onExit}><ArrowLeft size={16} /> All articles</button>
          <span className="flex-1" />
          {data && <span className="text-sm text-neutral-500 hidden sm:inline">Signed in as {data.me}</span>}
          <button className="rr-btn-quiet" onClick={signOut} disabled={!!busy}><LogOut size={15} /> Sign out</button>
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-4 py-8 space-y-8">
        {error && <div className="rounded-xl bg-red-50 text-red-800 p-4 text-sm" role="alert">{error}</div>}
        {!data && !error && <div className="py-20 flex justify-center text-neutral-400"><Loader2 className="animate-spin" /></div>}

        {fresh && (
          <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 space-y-3" role="status">
            <h2 className="font-semibold text-emerald-950">{fresh.mine ? "Your sign-in link for another device" : `Sign-in link for ${fresh.name}`}</h2>
            <p className="text-sm text-emerald-900">
              {fresh.mine ? "Open this on your other phone or computer." : `Send this to ${fresh.name} by text or email. They open it and press “Sign in” — there's no password.`}{" "}
              It works <b>once</b> and for <b>{data?.linkDays ?? 7} days</b>, and it won't be shown again after you leave this page.
            </p>
            <CopyBox text={fresh.url} label="Sign-in link" />
          </section>
        )}

        {data && owner && (
          <section>
            <h2 className="rr-h2 mb-3">Team</h2>
            <ul className="rr-card divide-y divide-neutral-100">
              {data.people.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-5 py-3.5">
                  <span className="font-medium text-neutral-900 truncate">{p.name}</span>
                  {p.you && <span className="rr-chip">you</span>}
                  {p.role === "owner" && <span className="rr-chip">manages the team</span>}
                  <span className="flex-1" />
                  <button className="rr-btn-quiet" onClick={() => link(p.you ? undefined : p.id, p.name, p.you)} disabled={!!busy} aria-label={`New sign-in link for ${p.name}`}><Link2 size={15} /> <span className="hidden sm:inline">New sign-in link</span></button>
                  {!p.you && <button className="rr-btn-quiet !text-red-700" onClick={() => remove(p.id, p.name)} disabled={!!busy} aria-label={`Remove ${p.name}`}><Trash2 size={15} /></button>}
                </li>
              ))}
            </ul>

            <form onSubmit={add} className="rr-card p-5 mt-4 space-y-3">
              <h3 className="font-semibold text-neutral-900">Add someone</h3>
              <div className="flex gap-2">
                <input className="rr-input" placeholder="Their name, e.g. Jordan Ellis" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required aria-label="Name" />
                <button className="rr-btn shrink-0" disabled={!!busy || !name.trim()}>{busy === "add" ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />} Add</button>
              </div>
              <label className="flex items-center gap-2 text-sm text-neutral-600"><input type="checkbox" checked={manager} onChange={(e) => setManager(e.target.checked)} /> Can also add and remove people</label>
            </form>
            <p className="text-xs text-neutral-500 mt-3">Everyone on the team can write, publish and edit any article. A sign-in link is like a key: only send it to the person it's for. If someone loses their phone or leaves, remove them here.</p>
          </section>
        )}

        {data && owner && github && (
          <section>
            <h2 className="rr-h2 mb-3">Publishing connection</h2>
            <div className="rr-card p-5 space-y-3">
              <p className="text-sm text-neutral-700">
                {!github.connected ? "The site isn't connected to GitHub yet, so nothing can be loaded or published."
                  : github.source === "cloudflare" ? "Connected to GitHub with a token saved in Cloudflare's settings."
                  : <>Connected to GitHub.{" "}{github.expires ? <>The token runs out on <b>{day(github.expires)}</b> — replace it before then (you'll get a reminder here three weeks ahead).</> : "The token has no end date."}</>}
              </p>
              {github.source !== "cloudflare" && (github.connected && !replacing
                ? <button className="rr-btn-quiet" onClick={() => setReplacing(true)}>Replace the token</button>
                : <ConnectGitHub again={github.connected} onDone={() => { setReplacing(false); load(); }} />)}
            </div>
          </section>
        )}

        {data && !owner && (
          <section className="rr-card p-5 space-y-3">
            <h2 className="font-semibold text-neutral-900">Use the editor on another device</h2>
            <p className="text-sm text-neutral-600">Make a one-time link, then open it on your other phone or computer.</p>
            <button className="rr-btn" onClick={() => link(undefined, data.me, true)} disabled={!!busy}><Link2 size={15} /> Make a sign-in link</button>
          </section>
        )}
      </div>
    </div>
  );
}
