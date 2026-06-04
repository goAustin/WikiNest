/* Sidebar, inline content renderer, wikilinks, and the reading pane. */
import React, { useState, useRef, useEffect } from "react";
import { Ic, type Icon } from "./icons";
import { WIKI } from "../data/wiki";
import type { Block as BlockT, Ctx, Entry, InlineContent, Page } from "../types";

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

export function Citation({ ref_, ctx }: { ref_: string; ctx: Ctx }) {
  const path = ref_.split("#")[0];
  const isSource = path.startsWith("raw/");
  const num = ctx.citeNum ? ctx.citeNum(path) : "·";
  return (
    <span className="cite" title={ref_} onClick={() => ctx.nav(path)}>
      {isSource ? num : "↳"}
    </span>
  );
}

// ---- hover preview card ----
export function PreviewCard({ data }: { data: { entry: Entry; rect: DOMRect } | null }) {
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
  const kind =
    entry.kind === "source" ? "Source"
    : entry.kind === "entity" ? "Entity"
    : entry.kind === "index" ? "Index"
    : "Concept";
  const summary =
    "summary" in entry ? entry.summary
    : "body" in entry ? firstText(entry.body)
    : "";
  return (
    <div className={"preview" + (shown ? " show" : "")} style={{ top, left }}>
      <div className="pv-kind">{kind}</div>
      <div className="pv-title">{entry.title}</div>
      <div className="pv-sum">{summary}</div>
      <div className="pv-path">{entry.path}</div>
    </div>
  );
}

function firstText(body: BlockT[]): string {
  const lead = body.find((b) => b.t === "lead");
  if (!lead) return "";
  if (typeof lead.c === "string") return lead.c.slice(0, 120) + "…";
  return (lead.c as Array<unknown>)
    .filter((p): p is string => typeof p === "string")
    .join("")
    .slice(0, 120) + "…";
}

// ---- Sidebar ----
export function Sidebar({
  current,
  nav,
  onIngest,
  onHistory,
}: {
  current: string;
  nav: (path: string) => void;
  onIngest: () => void;
  onHistory: () => void;
}) {
  const item = (path: string, label: string, IconC?: Icon, dotColor?: string) => (
    <button key={path} className={"side-item" + (current === path ? " active" : "")} onClick={() => nav(path)}>
      {IconC ? IconC({ className: "ic", size: 16 }) : <span className="dot" style={{ background: dotColor }} />}
      <span>{label}</span>
    </button>
  );
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">W</div>
        <div className="brand-name">LLM-Wiki<small>coffee · personal</small></div>
      </div>
      <div className="side-search">
        <Ic.search />
        <input placeholder="Search pages & sources…" />
      </div>
      <div className="side-scroll">
        <div className="side-group">
          {item("wiki/index.md", "Knowledge Base", Ic.home)}
        </div>
        <div className="side-group">
          <div className="side-label">Concepts</div>
          <div className="side-sub">
            {item("wiki/concepts/extraction.md", "Coffee Extraction", Ic.concept)}
            {item("wiki/concepts/roast-levels.md", "Roast Levels", Ic.concept)}
          </div>
        </div>
        <div className="side-group">
          <div className="side-label">Entities</div>
          <div className="side-sub">
            {item("wiki/entities/ethiopia.md", "Ethiopia", Ic.entity)}
            {item("wiki/entities/geisha.md", "Geisha Varietal", Ic.entity)}
            {item("wiki/entities/james-hoffmann.md", "James Hoffmann", Ic.entity)}
          </div>
        </div>
        <div className="side-group">
          <div className="side-label">Sources <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}>· raw</span></div>
          <div className="side-sub">
            {Object.values(WIKI.sources).map((s) => item(s.path, s.title, Ic.file))}
          </div>
        </div>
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
              <button
                key={i}
                className="related-chip"
                onClick={() => ctx.nav(r.link)}
                onMouseEnter={(e) => ctx.preview(r.link, e.currentTarget)}
                onMouseLeave={ctx.previewEnd}
              >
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
            <button
              key={i}
              className="idx-card"
              onClick={() => ctx.nav(c.to)}
              onMouseEnter={(e) => ctx.preview(c.to, e.currentTarget)}
              onMouseLeave={ctx.previewEnd}
            >
              <div className="idx-card-title">{c.title}</div>
              <div className="idx-card-note">{c.note}</div>
            </button>
          ))}
        </div>
      );
    default: return null;
  }
}

// ---- Reading pane ----
export function Reader({
  page,
  ctx,
  scrollRef,
}: {
  page: Entry | null;
  ctx: Ctx;
  scrollRef: React.RefObject<HTMLDivElement>;
}) {
  if (!page) return null;
  const isSource = page.kind === "source";
  const kindClass = page.kind === "entity" ? "entity" : isSource ? "source" : "";
  const kindLabel =
    page.kind === "entity" ? "Entity"
    : page.kind === "concept" ? "Concept"
    : page.kind === "index" ? "Index"
    : isSource ? "Source"
    : "Page";

  // citation numbering local to page
  const citeOrder: string[] = [];
  ctx.citeNum = (p) => {
    if (!citeOrder.includes(p)) citeOrder.push(p);
    return citeOrder.indexOf(p) + 1;
  };

  const meta = "meta" in page ? page.meta : undefined;

  return (
    <div className="reader-scroll" ref={scrollRef}>
      <article className="reader" key={page.path}>
        <div className="sheet-meta">
          <span className={"kind-tag " + kindClass}>{kindLabel}</span>
          {!isSource && meta && (
            <>
              <span>Synthesized from {meta.sources} {meta.sources === 1 ? "source" : "sources"}</span>
              <span className="meta-sep">·</span>
              <span>updated {meta.updated}</span>
            </>
          )}
          {isSource && (
            <>
              <span>{(page as Extract<Entry, { kind: "source" }>).sourceType}</span>
              <span className="meta-sep">·</span>
              <span>added {(page as Extract<Entry, { kind: "source" }>).added}</span>
            </>
          )}
        </div>
        <h1 className="page-title">{page.title}</h1>
        {isSource
          ? <SourceBody page={page as Extract<Entry, { kind: "source" }>} ctx={ctx} />
          : (page as Page).body.map((b, i) => <Block key={i} b={b} ctx={ctx} />)}
      </article>
    </div>
  );
}

function SourceBody({ page, ctx }: { page: Extract<Entry, { kind: "source" }>; ctx: Ctx }) {
  // immutable source: show summary + which wiki pages reference it
  const refs = Object.values(WIKI.pages).filter((p) => p.meta && p.meta.from && p.meta.from.includes(page.path));
  return (
    <>
      <p className="lead">{page.summary}</p>
      <div className="callout" style={{ background: "var(--raised)", borderColor: "var(--line-strong)" }}>
        <Ic.file className="ic" size={18} style={{ color: "var(--ink-mute)" }} />
        <div>
          <div className="callout-title" style={{ color: "var(--ink-soft)" }}>Immutable source</div>
          <div className="callout-body" style={{ color: "var(--ink-soft)", fontSize: 15.5 }}>
            The wiki reads this file but never edits it.{" "}
            <span className="pv-path" style={{ fontFamily: "var(--mono)", fontSize: 13 }}>{page.path}</span>
          </div>
        </div>
      </div>
      {refs.length > 0 && (
        <div className="related">
          <div className="related-label">Referenced by</div>
          <div className="related-row">
            {refs.map((r) => (
              <button key={r.path} className="related-chip" onClick={() => ctx.nav(r.path)}>
                <Ic.link className="ic" size={14} /> {r.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
