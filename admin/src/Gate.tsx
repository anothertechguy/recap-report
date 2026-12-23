// What someone sees before they are in: the sign-in screen, the page a
// personal sign-in link opens, and the "not set up yet" notice.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, Loader2, Plug } from "lucide-react";
import { api, ApiError } from "./api";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-neutral-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <h1 className="font-headline text-2xl font-bold text-center mb-6">The Recap Report <span className="text-neutral-400 font-body font-medium text-lg">· Editor</span></h1>
        <div className="rr-card p-6 space-y-4">{children}</div>
      </div>
    </div>
  );
}

export function CopyBox({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch { ref.current?.select(); document.execCommand("copy"); }
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="flex gap-2">
      <input ref={ref} readOnly className="rr-input font-mono !text-xs" value={text} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
      <button type="button" className="rr-btn shrink-0" onClick={copy}>{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy</>}</button>
    </div>
  );
}

/** Opened from a personal sign-in link: #/join/<token>. */
export function Join({ token, onDone }: { token: string; onDone: () => void }) {
  const [state, setState] = useState<"ready" | "busy" | "failed">("ready");
  const [error, setError] = useState("");
  useEffect(() => {
    // Take the token out of the address bar and history straight away.
    history.replaceState(null, "", `${location.pathname}#/`);
  }, []);
  // The link is only used when a person presses the button. Mail and chat apps
  // open links on their own to check or preview them, and a link works once —
  // signing in on page load would let one of them use it up.
  const signIn = () => {
    if (state === "busy") return;
    setState("busy");
    api.login({ token }).then(onDone, (e: any) => { setError(e?.message || "That link didn't work."); setState("failed"); });
  };
  return (
    <Shell>
      {state === "failed" ? (<>
        <p className="text-sm text-red-800" role="alert">{error}</p>
        <button className="rr-btn-quiet" onClick={onDone}>Go to the editor</button>
      </>) : (<>
        <h2 className="font-semibold text-neutral-900">Welcome</h2>
        <p className="text-sm text-neutral-600">This is your personal sign-in link for The Recap Report's editor. It works once, on this phone or computer, and you'll stay signed in here.</p>
        <button className="rr-btn" onClick={signIn} disabled={state === "busy"}>{state === "busy" ? <Loader2 size={15} className="animate-spin" /> : <KeyRound size={15} />} Sign in on this device</button>
      </>)}
    </Shell>
  );
}

/** Shown when this browser isn't signed in. */
export function SignIn({ onDone }: { onDone: () => void }) {
  const [owner, setOwner] = useState(false);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try { await api.login({ ownerKey: key, name }); onDone(); } catch (err: any) { setError(err?.message || "Couldn't sign in."); } finally { setBusy(false); }
  };
  return (
    <Shell>
      <h2 className="font-semibold text-neutral-900">You're not signed in on this browser</h2>
      <p className="text-sm text-neutral-600">Open the <b>personal sign-in link</b> you were sent. It only needs to be done once per phone or computer.</p>
      <p className="text-sm text-neutral-600">No link, or it stopped working? Ask whoever runs the site to send you a new one — it takes them a few seconds.</p>
      {!owner ? (
        <button className="rr-btn-quiet !px-0 !h-auto text-neutral-500 hover:!bg-transparent underline" onClick={() => setOwner(true)}>I run this site</button>
      ) : (
        <form onSubmit={submit} className="space-y-3 pt-3 border-t border-neutral-100">
          <label className="block"><span className="rr-label">Your name</span>
            <input className="rr-input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={60} /></label>
          <label className="block"><span className="rr-label">Owner key</span>
            <input className="rr-input" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="current-password" required />
            <span className="block text-xs text-neutral-500 mt-1.5">The long key from when the editor was set up (it should be in your password manager).</span></label>
          {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
          <button className="rr-btn" disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : <KeyRound size={15} />} Sign in</button>
        </form>
      )}
    </Shell>
  );
}

const SETTING: Record<string, string> = {
  DRAFTS: "Draft storage — a KV namespace bound as DRAFTS",
  OWNER_KEY: "Owner key — the OWNER_KEY secret is set but shorter than 24 characters",
};

// GitHub's own "new token" page with the name, expiry and the one permission
// already filled in; the person only picks the repository and presses Generate.
const NEW_TOKEN_URL = "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({
  name: "Recap Report editor",
  description: "Lets the editor at therecapreport.com/admin publish articles.",
  target_name: "anothertechguy",
  expires_in: "365",
  contents: "write",
});

/** The owner pastes a GitHub token; the server checks it can publish before keeping it. */
export function ConnectGitHub({ onDone, again }: { onDone: () => void; again?: boolean }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try { await api.connectGithub(token.trim()); setToken(""); onDone(); } catch (err: any) { setError(err?.message || "Couldn't connect. Try again."); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <ol className="text-sm text-neutral-700 list-decimal pl-5 space-y-2">
        <li><a className="inline-flex items-center gap-1 font-medium underline" href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">Open GitHub's token page <ExternalLink size={13} /></a> (sign in to the GitHub account that owns the site). The name and permission are already filled in.</li>
        <li>Under <b>Repository access</b> choose <b>Only select repositories</b> and pick <b>recap-report</b>.</li>
        <li>Check that <b>Contents</b> says <b>Read and write</b>, press <b>Generate token</b>, and copy the token it shows.</li>
        <li>Paste it here.</li>
      </ol>
      <label className="block"><span className="rr-label">GitHub token</span>
        <input className="rr-input font-mono" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" autoComplete="off" spellCheck={false} required /></label>
      {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
      <button className="rr-btn" disabled={busy || !token.trim()}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Plug size={15} />} {again ? "Replace the token" : "Connect"}</button>
      <p className="text-xs text-neutral-500">It's checked before it's saved, kept on the server, and never shown again — to anyone. It can only touch this one site's files.</p>
    </form>
  );
}

export function NotSetUp({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const missing: string[] = error.data?.missing || [];
  // Made in this browser and never sent anywhere; it only matters once it's pasted into Cloudflare.
  const [suggestion] = useState(() => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(30)))).replace(/\+/g, "-").replace(/\//g, "_"));
  const signOut = async () => { try { await api.logout(); } catch { /* already out */ } onRetry(); };

  // Signed in, but the site can't reach GitHub (never connected, or the token ran out).
  if (missing.includes("GITHUB_TOKEN") || error.data?.github === "expired") {
    const expired = error.data?.github === "expired";
    return (
      <Shell>
        <h2 className="font-semibold text-neutral-900">{expired ? "The connection to GitHub has run out" : "One last step: connect the site to GitHub"}</h2>
        {error.data?.canConnect ? (<>
          <p className="text-sm text-neutral-600">{expired ? "GitHub tokens last about a year. Make a new one the same way — drafts and articles are untouched." : "The published articles live in the site's GitHub repository. This gives the editor permission to add to it. It takes about a minute and is free."}</p>
          <ConnectGitHub onDone={onRetry} again={expired} />
        </>) : (
          <p className="text-sm text-neutral-600">{expired ? "Nothing can be published until it's renewed, but your drafts are safe." : "The editor can't load or publish articles until that's done."} Ask whoever runs the site — it takes them about a minute, from the Team page.</p>
        )}
        <div className="flex gap-2 pt-1">
          <button type="button" className="rr-btn-quiet" onClick={onRetry}>Check again</button>
          <button type="button" className="rr-btn-quiet" onClick={signOut}>Sign out</button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <h2 className="font-semibold text-neutral-900">The editor isn't switched on yet</h2>
      <p className="text-sm text-neutral-600">Nothing is exposed in the meantime. The site owner needs to finish a one-time setup in Cloudflare (steps in <code>SETUP-ADMIN.md</code>).</p>
      {missing.length > 0 && (<>
        <p className="text-sm text-neutral-600">Still missing:</p>
        <ul className="text-sm text-neutral-800 list-disc pl-5 space-y-1">{missing.map((m) => <li key={m}>{SETTING[m] || m}</li>)}</ul>
      </>)}
      {missing.includes("OWNER_KEY") && (
        <div className="space-y-2 pt-3 border-t border-neutral-100">
          <p className="text-sm text-neutral-600">Replace it with a long random one (here is a freshly made one), or delete the <code>OWNER_KEY</code> secret to go back to the key the site was set up with.</p>
          <CopyBox text={suggestion} label="Suggested owner key" />
        </div>
      )}
      <button className="rr-btn-quiet" onClick={onRetry}>Check again</button>
    </Shell>
  );
}
