// What someone sees before they are in: the sign-in screen, the page a
// personal sign-in link opens, and the "not set up yet" notice.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, Loader2 } from "lucide-react";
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
  GITHUB_TOKEN: "GitHub token — a secret named GITHUB_TOKEN",
  OWNER_KEY: "Owner key — the OWNER_KEY secret is set but shorter than 24 characters",
};

/** Shown until the three Cloudflare settings exist. Also hands the owner a strong key to use. */
export function NotSetUp({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const missing: string[] = error.data?.missing || [];
  // Made in this browser and never sent anywhere; it only matters once it's pasted into Cloudflare.
  const [suggestion] = useState(() => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(30)))).replace(/\+/g, "-").replace(/\//g, "_"));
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
