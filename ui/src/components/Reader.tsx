/* Sidebar, inline content renderer, wikilinks, and the reading pane.
   Now data-driven off the live API: the sidebar is built from listPages(), and the
   reading sheet renders blocks produced from a page's real markdown. */
import React, { useState, useRef, useEffect } from "react";
import { Ic, type Icon } from "./icons";
import { TopicSwitcher, type Topic } from "./TopicSwitcher";
import type { Collection, PageSummary } from "../api/client";
import type { Block as BlockT, Ctx, InlineContent, PreviewEntry } from "../types";

// ---- inline renderer: turns string | array-of-parts into spans ----
export function Inline({ content, ctx }: { content: InlineContent; ctx: Ctx }) {
  if (typeof content === "string") return <>{content}</>;
  if (!Array.isArray(content)) return null;
  return (
    <>
      {content.map((part, i) => {
        if (typeof part === "string") return <React.Fragment key={i}>{part}</React.Fragment>;
        if ("strong" in part) return <strong key={i}>{part.strong}</strong>;
        if ("link" in part) return <WikiLink key={i} to={part.link} ctx={ctx}>{part.text}</WikiLink>;
        if ("cite" in part) return <Citation key={i} ref_={part.cite} ctx={ctx} />;
        return null;
      })}
    </>
  );
}

export function WikiLink({ to, children, ctx }: { to: string; children: React.ReactNode; ctx: Ctx }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <span
      ref={ref}
      className="wlink"
      onClick={() => ctx.nav(to)}
      onMouseEnter={() => ctx.preview(to, ref.current)}
      onMouseLeave={() => ctx.previewEnd()}
    >
      {children}
    </span>
  );
}

/** Normalize a citation/link ref to a navigable vault path. */
function refToPath(ref: string): string {
  const file = ref.split("#")[0];
  if (file.startsWith("wiki/") || file.startsWith("raw/")) return file;
  return `wiki/${file}`;
}

export function Citation({ ref_, ctx }: { ref_: string; ctx: Ctx }) {
  const num = ctx.citeNum(ref_);
  return (
    <span className="cite" title={ref_} onClick={() => ctx.nav(refToPath(ref_))}>
      {typeof num === "number" ? num : "↳"}
    </span>
  );
}

// ---- hover preview card ----
export function PreviewCard({ data }: { data: { entry: PreviewEntry; rect: DOMRect } | null }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), 10);
    return () => clearTimeout(t);
  }, []);
  if (!data) return null;
  const { entry, rect } = data;
  if (!entry) return null;
  const top = Math.min(rect.bottom + 8, window.innerHeight - 180);
  let left = rect.left;
  if (left + 280 > window.innerWidth - 16) left = window.innerWidth - 296;
  return (
    <div className={"preview" + (shown ? " show" : "")} style={{ top, left }}>
      <div className="pv-kind">{kindLabel(entry.kind)}</div>
      <div className="pv-title">{entry.title}</div>
      {entry.summary && <div className="pv-sum">{entry.summary}</div>}
      <div className="pv-path">{entry.path}</div>
    </div>
  );
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "entity": return "Entity";
    case "concept": return "Concept";
    case "summary": return "Summary";
    case "answer": return "Filed answer";
    case "source": return "Source";
    case "index": return "Index";
    default: return "Page";
  }
}

function kindIcon(kind: string): Icon {
  switch (kind) {
    case "entity": return Ic.entity;
    case "concept": return Ic.concept;
    case "source": return Ic.file;
    case "index": return Ic.home;
    default: return Ic.file;
  }
}

// ---- Sidebar (built from the live page catalog) ----
const GROUPS: { label: string; kinds: string[] }[] = [
  { label: "Concepts", kinds: ["concept"] },
  { label: "Entities", kinds: ["entity"] },
  { label: "Summaries", kinds: ["summary"] },
  { label: "Filed answers", kinds: ["answer"] },
];

// ---- Collections zone: the user's display-only page groupings, shown ABOVE the
// kind-groups. Each is a reference overlay — clicking a member opens the SAME page that
// also lives under Concepts/Entities/Summaries; nothing is moved or copied. The pages'
// `kind` (and the LLM's view of them) is untouched. ----
function CollectionsZone({
  collections,
  pages,
  current,
  filtering,
  nav,
  match,
  onCreate,
  onRename,
  onDelete,
  onSetMember,
}: {
  collections: Collection[];
  pages: PageSummary[];
  current: string;
  /** True when a sidebar search is active (hide collections with no matching member). */
  filtering: boolean;
  nav: (path: string) => void;
  match: (p: PageSummary) => boolean;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [rname, setRname] = useState("");

  const byPath = new Map(pages.map((p) => [p.path, p]));

  const saveAdd = () => {
    if (name.trim()) onCreate(name.trim());
    setAdding(false);
    setName("");
  };
  const saveRename = (id: string) => {
    if (rname.trim()) onRename(id, rname.trim());
    setRenaming(null);
  };

  return (
    <div className="side-group">
      <div className="side-label col-head">
        <span>Collections</span>
        <button className="col-add" title="New collection" onClick={() => { setAdding((v) => !v); setName(""); }}>
          <Ic.plus size={14} />
        </button>
      </div>

      {adding && (
        <div className="col-addform">
          <input
            autoFocus
            value={name}
            placeholder="Collection name…"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveAdd();
              if (e.key === "Escape") { setAdding(false); setName(""); }
            }}
          />
          <button disabled={!name.trim()} onClick={saveAdd}>Add</button>
        </div>
      )}

      {collections.map((c) => {
        const rows = c.members.map((p) => byPath.get(p)).filter((p): p is PageSummary => !!p && match(p));
        if (filtering && rows.length === 0) return null; // hidden by the active search
        return (
          <div className="col-grp" key={c.id}>
            {renaming === c.id ? (
              <div className="col-addform col-rename">
                <input
                  autoFocus
                  value={rname}
                  onChange={(e) => setRname(e.target.value)}
                  onBlur={() => saveRename(c.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveRename(c.id);
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
                <button title="Done" onMouseDown={(e) => e.preventDefault()} onClick={() => saveRename(c.id)}>
                  <Ic.check size={14} />
                </button>
              </div>
            ) : (
              <div className="col-grp-head">
                <span className="col-name">{c.name}</span>
                <span className="col-count">{c.members.length}</span>
                <button className="col-act" title="Rename" onClick={() => { setRenaming(c.id); setRname(c.name); }}>
                  <Ic.pencil size={12} />
                </button>
                <button className="col-act" title="Delete collection" onClick={() => onDelete(c.id)}>
                  <Ic.x size={13} />
                </button>
              </div>
            )}
            <div className="side-sub">
              {rows.map((p) => {
                const IconC = kindIcon(p.kind);
                return (
                  <div className="col-member" key={p.path}>
                    <button className={"side-item" + (current === p.path ? " active" : "")} onClick={() => nav(p.path)}>
                      {IconC({ className: "ic", size: 16 })}
                      <span>{p.title}</span>
                    </button>
                    <button className="col-rm" title="Remove from collection" onClick={() => onSetMember(c.id, p.path, "remove")}>
                      <Ic.x size={12} />
                    </button>
                  </div>
                );
              })}
              {!filtering && c.members.length === 0 && (
                <div className="col-empty">Empty — add pages from a page's header.</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Sidebar({
  pages,
  current,
  nav,
  collections,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  onSetMember,
  onIngest,
  onHistory,
  topics,
  activeTopicId,
  activePages,
  activeSources,
  emptyTopic,
  onSwitchTopic,
  onRenameTopic,
  onAddTopic,
  onSetTopicColor,
}: {
  pages: PageSummary[];
  current: string;
  nav: (path: string) => void;
  collections: Collection[];
  onCreateCollection: (name: string) => void;
  onRenameCollection: (id: string, name: string) => void;
  onDeleteCollection: (id: string) => void;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  onIngest: () => void;
  onHistory: () => void;
  topics: Topic[];
  activeTopicId: string;
  /** Live page/source counts for the active topic. */
  activePages: number;
  activeSources: number;
  /** Active topic has no pages yet (only shows during the brief boot/empty window). */
  emptyTopic: boolean;
  onSwitchTopic: (id: string) => void;
  onRenameTopic: (id: string, name: string) => void;
  onAddTopic: (name: string) => void;
  onSetTopicColor: (id: string, color: string) => void;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const match = (p: PageSummary) => !needle || p.title.toLowerCase().includes(needle) || p.path.toLowerCase().includes(needle);

  const item = (p: PageSummary) => {
    const IconC = kindIcon(p.kind);
    return (
      <button key={p.path} className={"side-item" + (current === p.path ? " active" : "")} onClick={() => nav(p.path)}>
        {IconC({ className: "ic", size: 16 })}
        <span>{p.title}</span>
      </button>
    );
  };

  const index = pages.find((p) => p.kind === "index");
  const sources = pages.filter((p) => p.group === "raw" && match(p));

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">W</div>
        <div className="brand-name">LLM-Wiki<small>personal</small></div>
      </div>
      <TopicSwitcher
        topics={topics}
        activeId={activeTopicId}
        activePages={activePages}
        activeSources={activeSources}
        onSwitch={onSwitchTopic}
        onRename={onRenameTopic}
        onAdd={onAddTopic}
        onSetColor={onSetTopicColor}
      />
      <div className="side-search">
        <Ic.search />
        <input placeholder="Search this topic…" value={q} onChange={(e) => setQ(e.target.value)} disabled={emptyTopic} />
      </div>
      <div className="side-scroll">
        {emptyTopic ? (
          <div className="side-empty">
            <Ic.layers className="ic" size={26} />
            <div>This topic is empty.<br />Add a source or ask a question to begin.</div>
          </div>
        ) : (
          <>
            {index && match(index) && (
              <div className="side-group">{item(index)}</div>
            )}
            <CollectionsZone
              collections={collections}
              pages={pages}
              current={current}
              filtering={!!needle}
              nav={nav}
              match={match}
              onCreate={onCreateCollection}
              onRename={onRenameCollection}
              onDelete={onDeleteCollection}
              onSetMember={onSetMember}
            />
            {GROUPS.map((g) => {
              const rows = pages.filter((p) => g.kinds.includes(p.kind) && match(p));
              if (!rows.length) return null;
              return (
                <div className="side-group" key={g.label}>
                  <div className="side-label">{g.label}</div>
                  <div className="side-sub">{rows.map(item)}</div>
                </div>
              );
            })}
            {sources.length > 0 && (
              <div className="side-group">
                <div className="side-label">Sources <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}>· raw</span></div>
                <div className="side-sub">{sources.map(item)}</div>
              </div>
            )}
          </>
        )}
      </div>
      <div className="side-foot">
        <button className="foot-btn primary" onClick={onIngest}><Ic.plus size={15} /> Add source</button>
        <button className="foot-btn" onClick={onHistory} title="History & undo"><Ic.clock size={15} /></button>
      </div>
    </aside>
  );
}

// ---- block renderer ----
export function Block({ b, ctx }: { b: BlockT; ctx: Ctx }) {
  switch (b.t) {
    case "lead": return <p className="lead"><Inline content={b.c} ctx={ctx} /></p>;
    case "h2": return <h2>{b.c}</h2>;
    case "p": return <p><Inline content={b.c} ctx={ctx} /></p>;
    case "list":
      return (
        <ul className="md-list">
          {b.c.map((it, i) => (
            <li key={i}><Inline content={it} ctx={ctx} /></li>
          ))}
        </ul>
      );
    case "flag":
      return (
        <div className="callout">
          <Ic.alert className="ic" size={19} />
          <div>
            <div className="callout-title">{b.title}</div>
            <div className="callout-body"><Inline content={b.c} ctx={ctx} /></div>
          </div>
        </div>
      );
    case "related":
      return (
        <div className="related">
          <div className="related-label">Related pages</div>
          <div className="related-row">
            {b.c.map((r, i) => (
              <button key={i} className="related-chip" onClick={() => ctx.nav(r.link)}
                onMouseEnter={(e) => ctx.preview(r.link, e.currentTarget)} onMouseLeave={ctx.previewEnd}>
                <Ic.link className="ic" size={14} /> {r.text}
              </button>
            ))}
          </div>
        </div>
      );
    case "cards":
      return (
        <div className="idx-cards">
          {b.c.map((c, i) => (
            <button key={i} className="idx-card" onClick={() => ctx.nav(c.to)}
              onMouseEnter={(e) => ctx.preview(c.to, e.currentTarget)} onMouseLeave={ctx.previewEnd}>
              <div className="idx-card-title">{c.title}</div>
              <div className="idx-card-note">{c.note}</div>
            </button>
          ))}
        </div>
      );
    default: return null;
  }
}

// ---- "Add to collection" control on the open page (the primary way to organize) ----
// Shows the collections this page already belongs to as removable chips, plus a menu to
// add it to another collection or spin up a new one. Adding/removing only touches the
// reference list — the page itself is never edited.
function PageCollections({
  pagePath,
  collections,
  onCreate,
  onSetMember,
}: {
  pagePath: string;
  collections: Collection[];
  onCreate: (name: string) => Promise<Collection | null>;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const inCols = collections.filter((c) => c.members.includes(pagePath));
  const outCols = collections.filter((c) => !c.members.includes(pagePath));

  const createAndAdd = async () => {
    const n = name.trim();
    if (!n) return;
    const col = await onCreate(n);
    if (col) onSetMember(col.id, pagePath, "add");
    setName("");
    setCreating(false);
    setOpen(false);
  };

  return (
    <span className="page-cols">
      {inCols.map((c) => (
        <button key={c.id} className="page-col-chip" title="Remove from collection" onClick={() => onSetMember(c.id, pagePath, "remove")}>
          <Ic.layers size={12} /> {c.name} <Ic.x className="chip-x" size={11} />
        </button>
      ))}
      <span className="page-col-add-wrap">
        <button className="page-col-add" onClick={() => { setOpen((v) => !v); setCreating(false); }}>
          <Ic.plus size={12} /> Collection
        </button>
        {open && (
          <>
            <div className="pc-backdrop" onClick={() => { setOpen(false); setCreating(false); }} />
            <div className="pc-menu">
              {outCols.length > 0 && <div className="pc-label">Add to…</div>}
              {outCols.map((c) => (
                <button key={c.id} className="pc-item" onClick={() => { onSetMember(c.id, pagePath, "add"); setOpen(false); }}>
                  <Ic.layers size={13} /> {c.name}
                </button>
              ))}
              {creating ? (
                <div className="pc-create">
                  <input
                    autoFocus
                    value={name}
                    placeholder="New collection…"
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void createAndAdd();
                      if (e.key === "Escape") { setCreating(false); setName(""); }
                    }}
                  />
                  <button title="Create & add" onMouseDown={(e) => e.preventDefault()} onClick={() => void createAndAdd()}>
                    <Ic.check size={14} />
                  </button>
                </div>
              ) : (
                <button className="pc-item pc-new" onClick={() => setCreating(true)}>
                  <Ic.plus size={13} /> New collection…
                </button>
              )}
            </div>
          </>
        )}
      </span>
    </span>
  );
}

// ---- Reading pane ----
export function Reader({
  page,
  blocks,
  ctx,
  scrollRef,
  loading,
  emptyTopic,
  topicName,
  collections,
  onCreateCollection,
  onSetMember,
}: {
  page: { title: string; kind: string; path: string } | null;
  blocks: BlockT[];
  ctx: Ctx;
  scrollRef: React.RefObject<HTMLDivElement>;
  loading: boolean;
  /** Active topic is a client-side workspace with no backend content yet. */
  emptyTopic?: boolean;
  topicName?: string;
  collections: Collection[];
  onCreateCollection: (name: string) => Promise<Collection | null>;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
}) {
  // citation numbering local to the page
  const citeOrder: string[] = [];
  ctx.citeNum = (ref) => {
    const file = ref.split("#")[0];
    if (!citeOrder.includes(file)) citeOrder.push(file);
    return citeOrder.indexOf(file) + 1;
  };

  if (emptyTopic) {
    return (
      <div className="reader-scroll" ref={scrollRef}>
        <article className="reader">
          <div className="reader-empty">
            <Ic.layers className="ic" size={34} />
            <h2>{topicName ?? "This topic"} is empty</h2>
            <p>
              Drop in a source or ask a question and this workspace will fill up —
              kept separate from your other topics.
            </p>
          </div>
        </article>
      </div>
    );
  }

  if (!page) {
    return (
      <div className="reader-scroll" ref={scrollRef}>
        <article className="reader">
          <p className="lead" style={{ color: "var(--ink-mute)" }}>{loading ? "Loading…" : "Select a page from the sidebar."}</p>
        </article>
      </div>
    );
  }

  const isSource = page.kind === "source";
  const kindClass = page.kind === "entity" ? "entity" : isSource ? "source" : "";

  return (
    <div className="reader-scroll" ref={scrollRef}>
      <article className="reader" key={page.path}>
        <div className="sheet-meta">
          <span className={"kind-tag " + kindClass}>{kindLabel(page.kind)}</span>
          {isSource && (
            <>
              <span className="meta-sep">·</span>
              <span style={{ fontFamily: "var(--mono)", fontSize: 12 }}>{page.path}</span>
            </>
          )}
          {page.kind !== "index" && (
            <PageCollections
              pagePath={page.path}
              collections={collections}
              onCreate={onCreateCollection}
              onSetMember={onSetMember}
            />
          )}
        </div>
        <h1 className="page-title">{page.title}</h1>
        {isSource && (
          <div className="callout" style={{ background: "var(--raised)", borderColor: "var(--line-strong)" }}>
            <Ic.file className="ic" size={18} style={{ color: "var(--ink-mute)" }} />
            <div>
              <div className="callout-title" style={{ color: "var(--ink-soft)" }}>Immutable source</div>
              <div className="callout-body" style={{ color: "var(--ink-soft)", fontSize: 15.5 }}>
                The wiki reads this file but never edits it.
              </div>
            </div>
          </div>
        )}
        {blocks.map((b, i) => <Block key={i} b={b} ctx={ctx} />)}
      </article>
    </div>
  );
}
