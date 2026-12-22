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

function Admin() {
  const [hash, setHash] = useState(() => location.hash);
  // A sign-in link is read once, here, before anything else can re-render with it.
  const [joining, setJoining] = useState<string | null>(() => special(location.hash).join || null);
  useEffect(() => {
    const onHash = () => { setHash(location.hash); const j = special(location.hash).join; if (j) setJoining(j); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (t: Target | null) => { location.hash = hashFor(t); };
  if (joining) return <Join token={joining} onDone={() => { setJoining(null); location.hash = "#/"; setHash("#/"); }} />;
  if (special(hash).team) return <Team onExit={() => go(null)} onSignedOut={() => go(null)} />;
  const target = parse(hash);
  // Remount the editor only when a genuinely different article is opened.
  const key = !target ? "" : target.kind === "new" ? "new" : target.kind === "draft" ? `d:${target.id}` : `a:${target.slug}`;
  return target ? <EditorScreen key={key} target={target} onExit={() => go(null)} onOpen={go} /> : <Dashboard onOpen={go} />;
}

createRoot(document.getElementById("admin-root")!).render(<Admin />);
