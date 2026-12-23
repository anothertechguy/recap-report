// The article body editor (TipTap). What you see is what gets published: the
// writing area uses the same .article-body styles as the live article page.
import { useEffect, useRef, useState } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { Extension, Node as TipTapNode } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Underline from "@tiptap/extension-underline";
import Placeholder from "@tiptap/extension-placeholder";
import { Bold, Italic, Underline as UnderlineIcon, Heading2, Heading3, Quote, List, ListOrdered, Link as LinkIcon, ImagePlus, Undo2, Redo2, Trash2, Star, Loader2 } from "lucide-react";
import { showPhoto, uploadPhoto } from "./photos";
import { cleanPaste } from "./paste";

// Scratch document for building/reading HTML: elements created here never load
// their images, unlike ones made with the page's own `document`.
const inert = document.implementation.createHTMLDocument("");

const attrsOf = (el: Element | null | undefined, skip: string[] = []) => {
  if (!el) return null;
  const out: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) if (!skip.includes(a.name)) out[a.name] = a.value;
  return Object.keys(out).length ? out : null;
};
const imgOf = (el: HTMLElement) => (el.tagName === "IMG" ? el : el.querySelector("img"));
/** The <a> around a photo, when the photo itself is a link. */
const linkOf = (el: HTMLElement) => {
  const a = el.tagName === "A" ? el : imgOf(el)?.parentElement;
  return a && a.tagName === "A" ? a : null;
};
/** True when `el` holds one photo (optionally wrapped in a link) and nothing else. */
const onlyPhoto = (el: HTMLElement) => {
  if (el.textContent!.trim() || el.children.length !== 1) return false;
  const child = el.firstElementChild as HTMLElement;
  return child.tagName === "IMG" || (child.tagName === "A" && child.children.length === 1 && child.firstElementChild!.tagName === "IMG");
};
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textOf = (html: string) => {
  const d = inert.createElement("div");
  d.innerHTML = html;
  return d.textContent || "";
};
const setAll = (el: Element, attrs: Record<string, string> | null | undefined) => {
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
};

/**
 * A photo in the article body, with an optional caption. One node covers the
 * three shapes found in articles — <figure><img><figcaption>, <p><img></p> and
 * a bare <img> — and remembers every attribute it was loaded with, so opening
 * and re-saving an older article doesn't strip its original markup.
 */
const Photo = TipTapNode.create({
  name: "photo",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    const hidden = { rendered: false };
    return {
      src: { default: "", ...hidden, parseHTML: (el) => imgOf(el)?.getAttribute("src") || "" },
      alt: { default: "", ...hidden, parseHTML: (el) => imgOf(el)?.getAttribute("alt") || "" },
      caption: { default: "", ...hidden, parseHTML: (el) => (el.tagName === "FIGURE" ? el.querySelector("figcaption")?.innerHTML.trim() || "" : "") },
      wrap: { default: "none", ...hidden, parseHTML: (el) => (el.tagName === "FIGURE" ? "figure" : el.tagName === "P" ? "p" : "none") },
      figAttrs: { default: null, ...hidden, parseHTML: (el) => (el.tagName === "FIGURE" ? attrsOf(el) : null) },
      capAttrs: { default: null, ...hidden, parseHTML: (el) => (el.tagName === "FIGURE" ? attrsOf(el.querySelector("figcaption")) : null) },
      imgAttrs: { default: null, ...hidden, parseHTML: (el) => attrsOf(imgOf(el), ["src", "alt"]) },
      linkAttrs: { default: null, ...hidden, parseHTML: (el) => attrsOf(linkOf(el)) },
    };
  },

  parseHTML() {
    return [
      { tag: "figure", priority: 60, getAttrs: (el) => ((el as HTMLElement).querySelector("img") ? {} : false) },
      // <p><img></p> with nothing else in it is a photo, not a paragraph.
      { tag: "p", priority: 60, getAttrs: (el) => (onlyPhoto(el as HTMLElement) ? {} : false) },
      // A photo that is itself a link (<a><img></a>) keeps its link.
      { tag: "a", priority: 60, getAttrs: (el) => (onlyPhoto(el as HTMLElement) && (el as HTMLElement).firstElementChild!.tagName === "IMG" ? {} : false) },
      { tag: "img[src]" },
    ];
  },

  renderHTML({ node }) {
    const a = node.attrs;
    const img = inert.createElement("img");
    setAll(img, a.imgAttrs);
    img.setAttribute("src", a.src);
    img.setAttribute("alt", a.alt || "");
    let inner: HTMLElement = img;
    if (a.linkAttrs) {
      inner = inert.createElement("a");
      setAll(inner, a.linkAttrs);
      inner.appendChild(img);
    }
    if (a.caption || (a.wrap === "figure" && a.figAttrs)) {
      const fig = inert.createElement("figure");
      setAll(fig, a.figAttrs || { class: "rr-photo" });
      fig.appendChild(inner);
      if (a.caption) {
        const cap = inert.createElement("figcaption");
        setAll(cap, a.capAttrs);
        cap.innerHTML = a.caption;
        fig.appendChild(cap);
      }
      return fig;
    }
    if (a.wrap === "p") {
      const p = inert.createElement("p");
      p.appendChild(inner);
      return p;
    }
    return inner;
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.className = "rr-photo-node";
      const img = document.createElement("img");
      img.draggable = false;
      const cap = document.createElement("figcaption");
      dom.append(img, cap);
      const paint = (n: typeof node) => {
        showPhoto(img, n.attrs.src);
        img.alt = n.attrs.alt || "";
        cap.textContent = textOf(n.attrs.caption) || "";
        cap.hidden = !n.attrs.caption;
      };
      paint(node);
      let current = node;
      return {
        dom,
        update(next) {
          if (next.type.name !== "photo") return false;
          if (next.attrs.src !== current.attrs.src) showPhoto(img, next.attrs.src);
          img.alt = next.attrs.alt || "";
          cap.textContent = textOf(next.attrs.caption) || "";
          cap.hidden = !next.attrs.caption;
          current = next;
          return true;
        },
      };
    };
  },
});

/**
 * Embedded social posts (Instagram, X, TikTok) are intricate pasted markup the
 * editor can't meaningfully edit. They're carried through untouched and shown
 * as a single movable block.
 */
const Embed = TipTapNode.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { html: { default: "", rendered: false, parseHTML: (el) => el.outerHTML } };
  },
  parseHTML() {
    return ["instagram-media", "twitter-tweet", "tiktok-embed"].map((c) => ({ tag: `blockquote.${c}`, priority: 70 }));
  },
  renderHTML({ node }) {
    const box = inert.createElement("div");
    box.innerHTML = node.attrs.html;
    return (box.firstElementChild as HTMLElement) || box;
  },
  addNodeView() {
    return () => {
      const dom = document.createElement("div");
      dom.className = "rr-embed-node";
      dom.textContent = "Embedded social post — kept exactly as it is. Select it to move or delete it.";
      return { dom };
    };
  },
});

/**
 * A selected photo (or embed) is one keystroke away from being replaced: by
 * default, typing or pasting swaps the selection for the new text. A photo is
 * selected right after it's added, so "add a photo, keep typing" would delete
 * it. Instead, typing and pasting go into a paragraph just below it.
 */
const ProtectBlocks = Extension.create({
  name: "protectBlocks",
  addProseMirrorPlugins() {
    const stepBelow = (view: EditorView) => {
      const { state } = view;
      const sel = state.selection;
      if (!(sel instanceof NodeSelection) || !["photo", "embed"].includes(sel.node.type.name)) return false;
      let tr = state.tr;
      const next = tr.doc.resolve(sel.to).nodeAfter;
      if (!next || !next.isTextblock || next.content.size > 0) tr = tr.insert(sel.to, state.schema.nodes.paragraph.create());
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, sel.to + 1)));
      return true;
    };
    return [
      new Plugin({
        props: {
          handleTextInput(view, _from, _to, text) {
            if (!stepBelow(view)) return false;
            view.dispatch(view.state.tr.insertText(text).scrollIntoView());
            return true;
          },
          handlePaste(view) { stepBelow(view); return false; },
        },
      }),
    ];
  },
});

/**
 * Put a photo into the article as its own block, never in the middle of a
 * sentence and never on top of something else:
 *  - a photo is selected       -> right after it (so several land in order)
 *  - cursor in an empty line   -> in place of that line
 *  - cursor at a block's start -> before that block
 *  - anywhere else             -> after the block the cursor is in
 * The new photo ends up selected (its caption boxes open) with a line to type on below it.
 */
function insertPhoto(editor: Editor, attrs: Record<string, unknown>, at?: number) {
  const { state, view } = editor;
  const { doc, selection, schema } = state;
  const photo = schema.nodes.photo.create(attrs);
  let tr = state.tr;
  let pos: number;
  let emptyLine = false;
  if (at === undefined && selection instanceof NodeSelection) pos = selection.to;
  else {
    const $p = at !== undefined ? doc.resolve(Math.max(0, Math.min(at, doc.content.size))) : selection.$from;
    if ($p.depth === 0) pos = $p.pos;
    else {
      const block = $p.node(1);
      emptyLine = block.isTextblock && block.content.size === 0;
      pos = emptyLine || (block.isTextblock && $p.parentOffset === 0) ? $p.before(1) : $p.after(1);
    }
  }
  tr = emptyLine ? tr.replaceWith(pos, pos + 2, photo) : tr.insert(pos, photo);
  if (pos + photo.nodeSize >= tr.doc.content.size) tr = tr.insert(tr.doc.content.size, schema.nodes.paragraph.create());
  view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
  view.focus();
  // Bring it into view just under the sticky bars (which grow when a photo is selected).
  setTimeout(() => {
    const el = view.nodeDOM(pos) as HTMLElement | null;
    const bars = document.querySelector('[role="toolbar"]')?.getBoundingClientRect().bottom ?? 0;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (box.top < bars + 8 || box.top > window.innerHeight - 120) window.scrollBy({ top: box.top - bars - 16, behavior: "smooth" });
  }, 80);
}

/** The body as HTML. Built in the scratch document so serializing never makes the browser fetch photos. */
function toHtml(editor: Editor): string {
  if (editor.isEmpty) return "";
  const box = inert.createElement("div");
  box.appendChild(DOMSerializer.fromSchema(editor.schema).serializeFragment(editor.state.doc.content, { document: inert }));
  return box.innerHTML;
}

const NEW_PHOTO_ATTRS = { class: "inline-figure", loading: "lazy", decoding: "async" };

function Btn({ on, active, label, disabled, children }: { on: () => void; active?: boolean; label: string; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
      className={`h-9 min-w-9 px-2 rounded-md flex items-center justify-center gap-1.5 text-sm font-medium transition-colors disabled:opacity-40 ${active ? "bg-neutral-900 text-white" : "text-neutral-700 hover:bg-neutral-100"}`}
    >
      {children}
    </button>
  );
}
const Sep = () => <span className="w-px h-6 bg-neutral-200 mx-1" aria-hidden />;

export interface RichTextProps {
  /** Changing this key loads `html` afresh (a different article was opened). */
  docKey: string;
  html: string;
  onChange: (html: string) => void;
  onMakeCover: (src: string) => void;
  onError: (message: string) => void;
  /** The headline as it stands, and how to set it — a pasted story's title line goes there when it's empty. */
  title: string;
  onTitle: (title: string) => void;
}

export default function RichText({ docKey, html, onChange, onMakeCover, onError, title, onTitle }: RichTextProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const [, force] = useState(0);
  const handlers = useRef({ onChange, onError, onTitle, title });
  handlers.current = { onChange, onError, onTitle, title };

  const addPhotos = async (editor: Editor, files: File[], at?: number) => {
    for (const file of files) {
      setBusy((n) => n + 1);
      try {
        const src = await uploadPhoto(file);
        // Only the first of several dropped photos goes where the mouse was; the rest follow it.
        insertPhoto(editor, { src, alt: "", caption: "", wrap: "none", imgAttrs: NEW_PHOTO_ATTRS }, file === files[0] ? at : undefined);
      } catch (e: any) {
        handlers.current.onError(e?.message || "That photo couldn't be added.");
      } finally {
        setBusy((n) => n - 1);
      }
    }
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3, 4] }, code: false, codeBlock: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { target: "_blank", rel: "noopener noreferrer" } }),
      Placeholder.configure({ placeholder: "Write or paste the article here…" }),
      Photo,
      Embed,
      ProtectBlocks,
    ],
    // Starts empty on purpose: the text is loaded just below, once the photo
    // node view is registered. (Content given here is first drawn without it,
    // which makes the browser fetch every photo from the live site.)
    content: "",
    editorProps: {
      attributes: { class: "article-body rr-editor prose prose-lg max-w-none font-body text-foreground leading-[1.85] focus:outline-none", "aria-label": "Article text" },
      // Tidy what Word, Google Docs and web pages put on the clipboard (see paste.ts).
      transformPastedHTML: (pasted) => {
        const clean = cleanPaste(pasted, handlers.current.title);
        if (clean.title) handlers.current.onTitle(clean.title);
        return clean.html;
      },
      handlePaste(_view, event) {
        const files = Array.from(event.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
        if (!files.length || !editorRef.current) return false;
        addPhotos(editorRef.current, files);
        return true;
      },
      handleDrop(view, event) {
        const files = Array.from((event as DragEvent).dataTransfer?.files || []).filter((f) => f.type.startsWith("image/"));
        if (!files.length || !editorRef.current) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos;
        addPhotos(editorRef.current, files, pos);
        return true;
      },
    },
    onUpdate: ({ editor }) => handlers.current.onChange(toHtml(editor)),
    onSelectionUpdate: () => force((n) => n + 1),
    onTransaction: () => force((n) => n + 1),
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // Load the article text — on first mount and whenever a different article is
  // opened — without it counting as an edit or as something Undo can remove.
  const loadedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!editor || loadedKey.current === docKey) return;
    loadedKey.current = docKey;
    editor.chain().setMeta("addToHistory", false).setContent(html, false).run();
  }, [docKey, html, editor]);

  if (!editor) return null;

  const setLink = () => {
    const current = editor.getAttributes("link").href as string | undefined;
    const input = window.prompt("Link address (leave empty to remove the link):", current || "https://");
    if (input === null) return;
    const url = input.trim();
    if (!url || url === "https://") { editor.chain().focus().extendMarkRange("link").unsetLink().run(); return; }
    const href = /^(https?:\/\/|mailto:|tel:)/i.test(url) ? url : `https://${url}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  };

  const photo = editor.isActive("photo") ? editor.getAttributes("photo") : null;
  const setPhoto = (attrs: Record<string, unknown>) => editor.chain().updateAttributes("photo", attrs).run();

  return (
    <div>
      <div className="sticky top-[57px] z-20 -mx-1 px-1 py-1.5 bg-white/95 backdrop-blur border-b border-neutral-200 flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Formatting">
        <Btn label="Bold" active={editor.isActive("bold")} on={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></Btn>
        <Btn label="Italic" active={editor.isActive("italic")} on={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></Btn>
        <Btn label="Underline" active={editor.isActive("underline")} on={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon size={16} /></Btn>
        <Sep />
        <Btn label="Subheading" active={editor.isActive("heading", { level: 2 })} on={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={17} /><span className="hidden sm:inline">Subheading</span></Btn>
        <Btn label="Smaller subheading" active={editor.isActive("heading", { level: 3 })} on={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 size={17} /></Btn>
        <Btn label="Pull quote" active={editor.isActive("blockquote")} on={() => editor.chain().focus().toggleBlockquote().run()}><Quote size={16} /></Btn>
        <Sep />
        <Btn label="Bulleted list" active={editor.isActive("bulletList")} on={() => editor.chain().focus().toggleBulletList().run()}><List size={17} /></Btn>
        <Btn label="Numbered list" active={editor.isActive("orderedList")} on={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={17} /></Btn>
        <Btn label="Link" active={editor.isActive("link")} on={setLink}><LinkIcon size={16} /></Btn>
        <Sep />
        <Btn label="Add photo" on={() => fileInput.current?.click()}>{busy ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={17} />}<span>{busy ? "Adding photo…" : "Add photo"}</span></Btn>
        <span className="flex-1" />
        <Btn label="Undo" disabled={!editor.can().undo()} on={() => editor.chain().focus().undo().run()}><Undo2 size={16} /></Btn>
        <Btn label="Redo" disabled={!editor.can().redo()} on={() => editor.chain().focus().redo().run()}><Redo2 size={16} /></Btn>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = "";
            addPhotos(editor, files);
          }}
        />
        {photo && (
          <div className="basis-full mt-1.5 p-2 sm:p-3 rounded-lg bg-neutral-50 border border-neutral-200 grid gap-1.5 sm:gap-2 sm:grid-cols-[1fr_1fr_auto] items-end" data-testid="photo-options">
            <label className="text-xs font-semibold text-neutral-600">
              Caption / photo credit<span className="hidden sm:inline"> (shown under the photo)</span>
              <input className="rr-input mt-1" value={textOf(photo.caption || "")} placeholder="Optional" onChange={(e) => setPhoto({ caption: escapeHtml(e.target.value) })} />
            </label>
            <label className="text-xs font-semibold text-neutral-600">
              Describe the photo<span className="hidden sm:inline"> (for blind readers and Google)</span>
              <input className="rr-input mt-1" value={photo.alt || ""} placeholder="e.g. Chef Roy plating biscuits in her kitchen" onChange={(e) => setPhoto({ alt: e.target.value })} />
            </label>
            <div className="flex gap-1">
              <Btn label="Use as the cover photo instead" on={() => { const src = photo.src; editor.chain().focus().deleteSelection().run(); onMakeCover(src); }}><Star size={15} /><span>Make cover</span></Btn>
              <Btn label="Remove photo" on={() => editor.chain().focus().deleteSelection().run()}><Trash2 size={15} /></Btn>
            </div>
          </div>
        )}
      </div>
      <EditorContent editor={editor} className="mt-6" />
    </div>
  );
}
