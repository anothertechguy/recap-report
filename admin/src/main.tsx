import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css"; // the site's theme + article styles, so the writing area matches the live page
import "./admin.css";
import Dashboard from "./Dashboard";
import EditorScreen, { type Target } from "./EditorScreen";
import Team from "./Team";
import { Join } from "./Gate";

// The address after # is the whole router: #/ · #/new · #/draft/<id> · #/article/<slug> · #/team · #/join/<token>
const parse = (hash: string): Target | null => {
  const [, kind, id] = hash.replace(/^#/, "").split("/");
  if (kind === "new") return { kind: "new" };
  if (kind === "draft" && id) return { kind: "draft", id };
  if (kind === "article" && id) return { kind: "published", slug: id };
  return null;
};
const hashFor = (t: Target | null) => (!t ? "#/" : t.kind === "new" ? "#/new" : t.kind === "draft" ? `#/draft/${t.id}` : `#/article/${t.slug}`);

const special = (hash: string) => {
  const [, kind, id] = hash.replace(/^#/, "").split("/");
  return kind === "join" && id ? { join: id } : kind === "team" ? { team: true } : {};
};

// What's on screen. `target` is what the editor was opened with; `hash` is the
// address bar, which moves on without reloading the editor when a new article
// gets its permanent address (#/new -> #/draft/<id> -> #/article/<slug>).
type Route = { hash: string; target: Target | null; key: number };
let mounts = 0;
const routeOf = (hash: string): Route => ({ hash, target: parse(hash), key: ++mounts });

function Admin() {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  // A sign-in link is read once, here, before anything else can re-render with it.
  const [joining, setJoining] = useState<string | null>(() => special(location.hash).join || null);
  useEffect(() => {
    const onHash = () => {
      // Any real change of address opens that page afresh — including going to
      // #/new while the article that was just saved or published is still open.
      setRoute((r) => (r.hash === location.hash ? r : routeOf(location.hash)));
      const j = special(location.hash).join;
      if (j) setJoining(j);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (t: Target | null) => { location.hash = hashFor(t); };
  /** The open article now lives at a new address; note it without reopening the editor. */
  const moved = (t: Target) => { history.replaceState(null, "", hashFor(t)); setRoute((r) => ({ ...r, hash: hashFor(t) })); };
  if (joining) return <Join token={joining} onDone={() => { setJoining(null); history.replaceState(null, "", "#/"); setRoute(routeOf("#/")); }} />;
  if (special(route.hash).team) return <Team onExit={() => go(null)} onSignedOut={() => go(null)} />;
  return route.target ? <EditorScreen key={route.key} target={route.target} onExit={() => go(null)} onOpen={go} onMoved={moved} /> : <Dashboard onOpen={go} />;
}

// One root per page, even when the dev server hot-reloads this file.
const mount = document.getElementById("admin-root")! as HTMLElement & { rrRoot?: ReturnType<typeof createRoot> };
(mount.rrRoot ??= createRoot(mount)).render(<Admin />);
