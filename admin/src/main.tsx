import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css"; // the site's theme + article styles, so the writing area matches the live page
import "./admin.css";
import Dashboard from "./Dashboard";
import EditorScreen, { type Target } from "./EditorScreen";

// The address after # is the whole router: #/ · #/new · #/draft/<id> · #/article/<slug>
const parse = (hash: string): Target | null => {
  const [, kind, id] = hash.replace(/^#/, "").split("/");
  if (kind === "new") return { kind: "new" };
  if (kind === "draft" && id) return { kind: "draft", id };
  if (kind === "article" && id) return { kind: "published", slug: id };
  return null;
};
const hashFor = (t: Target | null) => (!t ? "#/" : t.kind === "new" ? "#/new" : t.kind === "draft" ? `#/draft/${t.id}` : `#/article/${t.slug}`);

function Admin() {
  const [target, setTarget] = useState<Target | null>(() => parse(location.hash));
  useEffect(() => {
    const onHash = () => setTarget(parse(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (t: Target | null) => { location.hash = hashFor(t); };
  // Remount the editor only when a genuinely different article is opened.
  const key = !target ? "" : target.kind === "new" ? "new" : target.kind === "draft" ? `d:${target.id}` : `a:${target.slug}`;
  return target ? <EditorScreen key={key} target={target} onExit={() => go(null)} onOpen={go} /> : <Dashboard onOpen={go} />;
}

createRoot(document.getElementById("admin-root")!).render(<Admin />);
