/* Sidebar, inline content renderer, wikilinks, and the reading pane.
   Now data-driven off the live API: the sidebar is built from listPages(), and the
   reading sheet renders blocks produced from a page's real markdown. */
import React, { useState, useRef, useEffect } from "react";
import { Ic, type Icon } from "./icons";
import { TopicSwitcher, TOPIC_COLORS, type KnowledgeElementDraft, type Topic } from "./TopicSwitcher";
import type { Collection, PageSummary, TopicType } from "../api/client";
import { allPinsGeo, coordsOf, pinIsGeo, projectPins } from "../lib/geo";
import { exportPlanToExcel } from "../lib/exportPlan";
import { buildGapResearchDraft } from "../lib/gapResearch";
import { RealMap } from "./RealMap";
import type { Block as BlockT, Ctx, ExternalSearchResult, GapResearchDraft, InlineContent, PreviewEntry, TripMapData } from "../types";
import { useLocale } from "../i18n";

function sameGapDraft(a: GapResearchDraft | null, b: GapResearchDraft): boolean {
  if (!a) return false;
  return a.topic === b.topic
    && (a.context?.pagePath ?? "") === (b.context?.pagePath ?? "")
    && (a.context?.heading ?? "") === (b.context?.heading ?? "")
    && (a.context?.gapText ?? "") === (b.context?.gapText ?? "");
}

function sourceMeta(source: ExternalSearchResult, t: (key: string, params?: Record<string, string | number>) => string): string {
  const parts = [source.sourceLabel ?? source.provider];
  if (source.author) parts.push(source.author);
  if (source.comments != null) parts.push(t("{{comments}} comments", { comments: source.comments }));
  if (source.score != null) parts.push(t("{{score}} score", { score: source.score }));
  return parts.join(" · ");
}

function GapResearchReview({ draft, ctx }: { draft: GapResearchDraft; ctx: Ctx }) {
  const { t } = useLocale();
  const review = ctx.gapResearch?.review;
  if (!review || !sameGapDraft(review.draft, draft)) return null;
  const selectedCount = review.selectedIds.size;
  const query = review.draft?.query ?? draft.query;
  const hasQuery = !!query.trim();
  const canSearchAgain = !!review.provider && hasQuery && !review.searching && !review.filing;
  const busy = review.loading || !!review.searching || review.filing;
  const activeModel = review.models.find((m) => m.id === review.activeModel) ?? review.models[0];
  const providerFor = (id: string) => review.providers.find((p) => p.id === id);

  return (
    <div className="gap-review">
      {busy && (
        <div className="gap-progress">
          <div className={"gap-progress-bar" + (review.filing ? "" : " indeterminate")} style={review.filing ? { width: `${review.filingProgress}%` } : undefined} />
          <span className="gap-progress-label">
            {review.loading ? t("Checking OpenCLI...") : review.searching ? t("Searching {{provider}}...", { provider: review.searching }) : review.filing ? review.filingLabel : ""}
          </span>
        </div>
      )}
      <label className="gap-draft-query">
        <span>{t("Search query")}</span>
        <input
          value={query}
          disabled={busy}
          onChange={(e) => review.onQueryChange(e.currentTarget.value)}
        />
      </label>
      <div className="gap-draft-meta">
        <span>{t("Topic")}</span><b>{draft.topic}</b>
        {draft.context?.pagePath && <><span>{t("Page")}</span><b>{draft.context.pagePath}</b></>}
        {draft.context?.heading && <><span>{t("Section")}</span><b>{draft.context.heading}</b></>}
      </div>
      {review.models.length > 0 && (
        <div className="gap-models">
          <div className="gap-model-head">
            <span>{t("Research LLM")}</span>
            <b>{activeModel ? activeModel.name : review.activeModel || t("Default model")}</b>
          </div>
          <div className="gap-model-row" role="group" aria-label={t("Research LLM")}>
            {review.models.map((m) => {
              const p = providerFor(m.provider);
              const providerUnavailable = !!p?.envKey && p.configured === false;
              const needsDownload = !!m.local && m.available === false;
              const active = m.id === review.activeModel;
              const disabled = busy || providerUnavailable;
              return (
                <button
                  type="button"
                  key={m.id}
                  className={"gap-model-chip" + (active ? " active" : "") + (needsDownload ? " pending" : "")}
                  disabled={disabled}
                  aria-pressed={active}
                  title={
                    providerUnavailable ? t("Set {{key}} to enable {{label}}", { key: p?.envKey ?? "", label: p?.label ?? m.provider })
                    : needsDownload ? t("{{name}} isn't downloaded yet - click for setup", { name: m.name })
                    : t("Use {{name}} for research", { name: m.name })
                  }
                  onClick={() => {
                    if (providerUnavailable || busy) return;
                    if (needsDownload) review.onModelDownload(m, p?.configured !== false);
                    else review.onModelChange(m.id);
                  }}
                >
                  <span className="gap-model-mono" style={p ? { background: p.color } : undefined}>{p?.mono ?? "+"}</span>
                  <span className="gap-model-name">{m.name}</span>
                  {active && <Ic.check size={12} />}
                  {needsDownload && <span className="gap-model-tag">{t("Download")}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="gap-external">
        {!review.consent ? (
          <div className="gap-consent">
            <span>{t("External search can send this query to OpenCLI providers for this browser session.")}</span>
            <button type="button" onClick={review.onConsent}>{t("Enable external search")}</button>
          </div>
        ) : review.loading ? null : review.error ? (
          <div className="gap-setup">{review.error}</div>
        ) : review.caps?.setupRequired ? (
          <div className="gap-setup">
            {review.caps.message}
            {review.caps.doctor?.output && <code>{review.caps.doctor.output}</code>}
          </div>
        ) : review.caps ? (
          <div className="gap-providers">
            <div className="gap-provider-label">{t("Available providers")}</div>
            <div className="gap-provider-row">
              {review.caps.providers.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="gap-provider"
                  disabled={!!review.searching || !p.available || !hasQuery}
                  title={p.reason}
                  onClick={() => review.onSearch(p.id)}
                >
                  {review.searching === p.id ? <span className="file-spin" /> : <Ic.search size={12} />} {p.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {review.cards.length > 0 && (
          <div className="gap-cards">
            {review.cards.map((card) => {
              const selected = review.selectedIds.has(card.id);
              const expanded = review.expandedIds.has(card.id);
              return (
                <div key={card.id} className={"gap-card" + (selected ? " selected" : "")}>
                  <label className="gap-card-select">
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={review.filing}
                      onChange={() => review.onToggleSelected(card.id)}
                    />
                    <span className="gap-card-title">{card.title}</span>
                    <span className={"gap-confidence " + card.confidence}>{card.confidence}</span>
                  </label>
                  <div className="gap-card-fit">{card.fit}</div>
                  <div className="gap-card-evidence">{card.evidence}</div>
                  {card.caveats.length > 0 && <div className="gap-card-caveat">{card.caveats.join(" ")}</div>}
                  <button type="button" className="gap-evidence-toggle" onClick={() => review.onToggleEvidence(card.id)}>
                    <Ic.link size={12} /> {expanded ? t("Hide evidence") : t("Show evidence")}
                  </button>
                  {expanded && (
                    <div className="gap-evidence-drawer">
                      {card.sources.map((s, i) => (
                        <a key={`${s.url}-${i}`} className="gap-evidence-source" href={s.url} target="_blank" rel="noopener noreferrer">
                          <span className="gap-result-title">{s.title}</span>
                          <span className="gap-result-meta">{sourceMeta(s, t)}</span>
                          {s.snippet && <span className="gap-result-snippet">{s.snippet}</span>}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="gap-review-actions">
        <button type="button" className="gap-action primary" disabled={!selectedCount || review.filing} onClick={review.onFileSelected}>
          {review.filing ? <><span className="file-spin" /> {t("Filing...")}</> : <>{selectedCount ? t("File selected findings ({{n}})", { n: selectedCount }) : t("File selected findings")}</>}
        </button>
        <button
          type="button"
          className="gap-action"
          disabled={!canSearchAgain}
          onClick={() => review.provider && review.onSearch(review.provider)}
        >
          {t("Search again")}
        </button>
        {review.onRevisePlan && (
          <button type="button" className="gap-action" disabled={busy} onClick={review.onRevisePlan}>{t("Revise plan with new research")}</button>
        )}
        <button type="button" className="gap-action quiet" onClick={review.onDismiss}>{t("Dismiss")}</button>
      </div>
    </div>
  );
}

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
        if ("href" in part) return <a key={i} className="elink" href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>;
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
  const { t } = useLocale();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setShown(true), 10);
    return () => clearTimeout(timeout);
  }, []);
  if (!data) return null;
  const { entry, rect } = data;
  if (!entry) return null;
  const top = Math.min(rect.bottom + 8, window.innerHeight - 180);
  let left = rect.left;
  if (left + 280 > window.innerWidth - 16) left = window.innerWidth - 296;
  return (
    <div className={"preview" + (shown ? " show" : "")} style={{ top, left }}>
      <div className="pv-kind">{kindLabel(entry.kind, t)}</div>
      <div className="pv-title">{entry.title}</div>
      {entry.summary && <div className="pv-sum">{entry.summary}</div>}
      <div className="pv-path">{entry.path}</div>
    </div>
  );
}

function kindLabel(kind: string, t: (key: string, params?: Record<string, string | number>) => string): string {
  switch (kind) {
    case "answer": return t("Filed answer");
    case "source": return t("Source");
    case "index": return t("Index");
    case "page": return t("Page");
    // A schema type id ("entity", "location", …) is its own singular label — just
    // capitalized — so custom taxonomies need no label plumbing here.
    default: return kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : t("Page");
  }
}

function kindIcon(kind: string): Icon {
  switch (kind) {
    case "entity": return Ic.entity;
    case "concept": return Ic.concept;
    case "plan": return Ic.book;
    case "source": return Ic.file;
    case "index": return Ic.home;
    default: return Ic.file;
  }
}

// ---- Sidebar (built from the live page catalog) ----
// The knowledge groups come from the topic's schema (Phase 7) — one per type, in
// schema order — followed by the fixed engine-kind groups. "Pages" is the catch-all
// for wiki pages without a parseable `**Type:**` line (kind fallback "page"), so they
// stay reachable from the sidebar instead of only via links/collections/search.
// Schema groups are the user's defined KNOWLEDGE elements, so they render even while
// empty (`always`) — a fresh vault shows its structure; engine groups appear on use.
function buildGroups(types: TopicType[], tr: (key: string) => string): { label: string; kinds: string[]; always: boolean }[] {
  return [
    ...types.map((t) => ({ label: t.label, kinds: [t.id], always: true })),
    { label: tr("Filed answers"), kinds: ["answer"], always: false },
    { label: tr("Plans"), kinds: ["plan"], always: false },
    { label: tr("Pages"), kinds: ["page"], always: false },
  ];
}

// Shared drag bus: a page row is the source, a collection is the drop target. Dropping only
// adds a reference — it never changes the page's kind or the LLM's structure.
type DragState = { enabled: boolean; dragPath: string | null; onStart: (p: string) => void; onEnd: () => void };

// ---- A page row. Knowledge rows are drag sources (grip handle); collection members render
// the same row with a hover × to remove; source rows get a hover pencil that edits the
// filename in place. Clicking always just navigates. ----
function PageRow({
  p,
  current,
  nav,
  drag,
  onRemove,
  onRename,
}: {
  p: PageSummary;
  current: string;
  nav: (path: string) => void;
  drag?: DragState;
  onRemove?: (path: string) => void;
  onRename?: (path: string, name: string) => void;
}) {
  const { t } = useLocale();
  const IconC = kindIcon(p.kind);
  const canDrag = !!drag && drag.enabled;
  const [editing, setEditing] = useState(false);
  const stem = (p.path.split("/").pop() ?? "").replace(/\.md$/i, "");
  const [name, setName] = useState(stem);

  if (editing && onRename) {
    const commit = () => {
      const n = name.trim();
      if (n && n !== stem) onRename(p.path, n);
      setEditing(false);
    };
    return (
      <div className="side-item-wrap">
        <input
          className="sec-input row-rename-input"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
        />
      </div>
    );
  }

  return (
    <div className={"side-item-wrap" + (onRemove ? " removable" : "") + (onRename ? " renamable" : "")}>
      <button
        className={"side-item" + (current === p.path ? " active" : "") + (drag && drag.dragPath === p.path ? " dragging" : "")}
        draggable={canDrag}
        onDragStart={canDrag ? (e) => { e.dataTransfer.effectAllowed = "copy"; e.dataTransfer.setData("text/plain", p.path); drag!.onStart(p.path); } : undefined}
        onDragEnd={canDrag ? () => drag!.onEnd() : undefined}
        onClick={() => nav(p.path)}
      >
        {canDrag && <span className="drag-grip"><Ic.grip size={13} /></span>}
        {IconC({ className: "ic", size: 16 })}
        <span>{p.group === "raw" ? stem : p.title}</span>
      </button>
      {onRemove && <button className="row-remove" title={t("Remove from collection")} onClick={() => onRemove(p.path)}><Ic.x size={13} /></button>}
      {onRename && <button className="row-rename" title={t("Rename source file")} onClick={() => { setName(stem); setEditing(true); }}><Ic.pencil size={12} /></button>}
    </div>
  );
}

// ---- The LLM's kind-group: read-only, collapsible, and a drag source. ----
function KnowledgeGroup({
  label,
  rows,
  current,
  nav,
  drag,
  collapsed,
  onToggle,
}: {
  label: string;
  rows: PageSummary[];
  current: string;
  nav: (path: string) => void;
  drag: DragState;
  collapsed: boolean;
  onToggle: (id: string, val: boolean) => void;
}) {
  const { t } = useLocale();
  return (
    <div className={"side-group side-knowledge-grp" + (collapsed ? " collapsed" : "")}>
      <div className="side-label sec-label">
        <button className="sec-toggle" title={collapsed ? t("Expand") : t("Collapse")} onClick={() => onToggle("grp:" + label, !collapsed)}>
          <Ic.chevR className="sec-caret" size={12} />
          <span className="sec-name">{label}</span>
        </button>
        <span className="sec-count">{rows.length}</span>
      </div>
      {!collapsed && (
        <div className="side-sub">
          {rows.map((p) => <PageRow key={p.path} p={p} current={current} nav={nav} drag={drag} />)}
        </div>
      )}
    </div>
  );
}

// ---- A user collection: collapsible, a drop target, and editable in place (rename, recolour,
// reorder, delete). Membership changes are pure references — the pages are never touched. ----
function CollectionGroup({
  col,
  rows,
  allPages,
  current,
  filtering,
  nav,
  drag,
  onDropPage,
  onSetMember,
  onRename,
  onSetColor,
  onReorder,
  onDelete,
  isFirst,
  isLast,
  collapsed,
  onToggle,
}: {
  col: Collection;
  /** Member pages that pass the active search (all members when not filtering). */
  rows: PageSummary[];
  /** Every page in the topic — the candidate pool for the "Add pages" picker. */
  allPages: PageSummary[];
  current: string;
  filtering: boolean;
  nav: (path: string) => void;
  drag: DragState;
  onDropPage: (path: string, colId: string) => void;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  onRename: (id: string, name: string) => void;
  onSetColor: (id: string, color: string) => void;
  onReorder: (id: string, dir: number) => void;
  onDelete: (id: string) => void;
  isFirst: boolean;
  isLast: boolean;
  collapsed: boolean;
  onToggle: (id: string, val: boolean) => void;
}) {
  const { t } = useLocale();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(col.name);
  const [over, setOver] = useState(false);
  const [picking, setPicking] = useState(false);

  const open = () => { setName(col.name); setEditing(true); };
  const commit = () => { if (name.trim()) onRename(col.id, name.trim()); setEditing(false); };

  const dragActive = drag.dragPath;
  const alreadyHere = !!dragActive && col.members.includes(dragActive);
  const canDrop = !!dragActive && !alreadyHere;

  const dropProps = canDrop
    ? {
        onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
        onDragEnter: () => { setOver(true); if (collapsed) onToggle(col.id, false); }, // auto-expand to drop precisely
        onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); },
        onDrop: (e: React.DragEvent) => { e.preventDefault(); const path = e.dataTransfer.getData("text/plain"); if (path) onDropPage(path, col.id); setOver(false); },
      }
    : {};

  // Only the collection's own collapse state drives visibility. Crucially we do NOT reveal
  // lists/hints for every collection the instant a drag starts — that grows the COLLECTIONS
  // area above the dragged row and the browser cancels the native drag. The hovered target
  // reveals itself via `over` (+ onDragEnter auto-expand), once the drag is already in flight.
  const showList = !collapsed;

  return (
    <div
      className={"side-group coll" + (canDrop ? " droppable" : "") + (over && canDrop ? " drop-over" : "") + (collapsed ? " collapsed" : "")}
      {...dropProps}
    >
      {!editing ? (
        <div className="side-label sec-label">
          <button className="sec-toggle" title={collapsed ? t("Expand") : t("Collapse")} onClick={() => onToggle(col.id, !collapsed)}>
            <Ic.chevR className="sec-caret" size={12} />
            <span className="coll-dot" style={{ background: col.color }} />
            <span className="sec-name">{col.name}</span>
          </button>
          <span className="sec-count">{col.members.length}</span>
          <button className="sec-edit" title={t("Add pages")} onClick={() => setPicking(true)}><Ic.plus size={14} /></button>
          <button className="sec-edit" title={t("Manage collection")} onClick={open}><Ic.pencil size={13} /></button>
        </div>
      ) : (
        <div className="sec-editor">
          <div className="sec-editrow">
            <span className="coll-dot lg" style={{ background: col.color }} />
            <input
              className="sec-input"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
            />
          </div>
          <div className="coll-swatches">
            {TOPIC_COLORS.map((c) => (
              <button
                key={c}
                className={"tp-sw" + (c === col.color ? " on" : "")}
                style={{ background: c }}
                title={t("Colour")}
                onClick={() => onSetColor(col.id, c)}
              />
            ))}
          </div>
          <div className="sec-actions">
            <button className="sec-act" disabled={isFirst} title={t("Move up")} onClick={() => onReorder(col.id, -1)}><Ic.arrowUp size={14} /></button>
            <button className="sec-act" disabled={isLast} title={t("Move down")} onClick={() => onReorder(col.id, 1)}><Ic.arrowUp size={14} style={{ transform: "rotate(180deg)" }} /></button>
            <button className="sec-act danger" title={t("Delete collection")} onClick={() => { onDelete(col.id); setEditing(false); }}><Ic.x size={14} /></button>
            <span style={{ flex: 1 }} />
            <button className="sec-done" onClick={commit}>{t("Done")}</button>
          </div>
        </div>
      )}
      {showList && (
        <div className="side-sub">
          {rows.map((p) => (
            <PageRow key={p.path} p={p} current={current} nav={nav} drag={drag} onRemove={(path) => onSetMember(col.id, path, "remove")} />
          ))}
          {!filtering && col.members.length === 0 && !over && <div className="sec-empty-row">{t("Empty — ＋ Add pages, or drag here")}</div>}
          {over && canDrop && <div className="drop-hint">{t('Drop to add to "{{name}}"', { name: col.name })}</div>}
        </div>
      )}
      {picking && (
        <AddPagesPicker col={col} allPages={allPages} onSetMember={onSetMember} onClose={() => setPicking(false)} />
      )}
    </div>
  );
}

// ---- "Add pages" picker: a searchable, multi-toggle list of every page in the topic, for
// filing many pages into a collection at once (the scalable alternative to dragging one by
// one). Toggling is live and only edits the reference list — pages are never moved/copied. ----
function AddPagesPicker({
  col,
  allPages,
  onSetMember,
  onClose,
}: {
  col: Collection;
  allPages: PageSummary[];
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  // Only real content pages are filable: skip the structural index.md (kind "index") and
  // log.md (kind "log"), and the immutable raw sources (group "raw").
  const candidates = allPages.filter(
    (p) =>
      p.kind !== "index" && p.kind !== "log" && p.group !== "raw" &&
      (!needle || p.title.toLowerCase().includes(needle) || p.path.toLowerCase().includes(needle)),
  );
  const members = new Set(col.members);

  return (
    <>
      <div className="picker-backdrop" onClick={onClose} />
      <div className="picker" role="dialog" aria-label={t("Add pages to {{name}}", { name: col.name })}>
        <div className="picker-head">
          <span className="picker-title"><span className="coll-dot" style={{ background: col.color }} /> {t("Add pages to {{name}}", { name: col.name })}</span>
          <button className="picker-x" title={t("Done")} onClick={onClose}><Ic.x size={15} /></button>
        </div>
        <div className="picker-search">
          <Ic.search />
          <input autoFocus placeholder={t("Search pages…")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="picker-list">
          {candidates.map((p) => {
            const IconC = kindIcon(p.kind);
            const on = members.has(p.path);
            return (
              <button
                key={p.path}
                className={"picker-item" + (on ? " on" : "")}
                onClick={() => onSetMember(col.id, p.path, on ? "remove" : "add")}
              >
                <span className={"picker-check" + (on ? " on" : "")}>{on && <Ic.check size={12} />}</span>
                {IconC({ className: "ic", size: 15 })}
                <span className="picker-item-title">{p.title}</span>
                <span className={"picker-kind " + p.kind}>{kindLabel(p.kind, t)}</span>
              </button>
            );
          })}
          {candidates.length === 0 && <div className="picker-empty">{t('No pages match "{{q}}".', { q })}</div>}
        </div>
        <div className="picker-foot">
          <span className="picker-count">{t('{{count}} in "{{name}}"', { count: col.members.length, name: col.name })}</span>
          <button className="sec-done" onClick={onClose}>{t("Done")}</button>
        </div>
      </div>
    </>
  );
}

function NewCollectionRow({ onAdd }: { onAdd: (name: string) => void }) {
  const { t } = useLocale();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const save = () => { if (!name.trim()) return; onAdd(name.trim()); setName(""); setAdding(false); };
  if (!adding) {
    return <button className="sec-add" onClick={() => setAdding(true)}><Ic.plus size={14} /> {t("New collection")}</button>;
  }
  return (
    <div className="sec-editor newsec">
      <input
        className="sec-input"
        autoFocus
        value={name}
        placeholder={t("Name, e.g. Europe")}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setAdding(false); }}
      />
      <div className="sec-actions">
        <span style={{ flex: 1 }} />
        <button className="sec-cancel" onClick={() => setAdding(false)}>{t("Cancel")}</button>
        <button className="sec-done" disabled={!name.trim()} onClick={save}>{t("Add")}</button>
      </div>
    </div>
  );
}

export function Sidebar({
  pages,
  types,
  current,
  nav,
  collections,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  onSetMember,
  onSetCollectionColor,
  onReorderCollection,
  onRenameSource,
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
  onDeleteTopic,
}: {
  pages: PageSummary[];
  /** The topic's schema types (from listPages) — the knowledge groups derive from them. */
  types: TopicType[];
  current: string;
  nav: (path: string) => void;
  collections: Collection[];
  onCreateCollection: (name: string) => void;
  onRenameCollection: (id: string, name: string) => void;
  onDeleteCollection: (id: string) => void;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  onSetCollectionColor: (id: string, color: string) => void;
  onReorderCollection: (id: string, dir: number) => void;
  onRenameSource: (path: string, name: string) => void;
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
  onAddTopic: (name: string, elements: KnowledgeElementDraft[]) => void | Promise<void>;
  onSetTopicColor: (id: string, color: string) => void;
  onDeleteTopic: (id: string) => void;
}) {
  const { t } = useLocale();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const match = (p: PageSummary) => !needle || p.title.toLowerCase().includes(needle) || p.path.toLowerCase().includes(needle);

  // Drag bus: a page can be dragged from a Knowledge group into a Collection. Enabled only
  // when there's at least one collection to drop into.
  const [dragPath, setDragPath] = useState<string | null>(null);
  const drag: DragState = { enabled: collections.length > 0, dragPath, onStart: setDragPath, onEnd: () => setDragPath(null) };
  const onDropPage = (path: string, colId: string) => { setDragPath(null); onSetMember(colId, path, "add"); };

  // Collapsed groups/collections — persisted per topic + id so each workspace remembers its
  // own layout across reloads. Knowledge groups are keyed "grp:<label>"; collections by id.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem("wikinest.collapsed") || "{}"); } catch { return {}; }
  });
  const ckey = (id: string) => activeTopicId + ":" + id;
  const isCollapsed = (id: string) => !!collapsed[ckey(id)];
  const persist = (next: Record<string, boolean>) => {
    try { localStorage.setItem("wikinest.collapsed", JSON.stringify(next)); } catch { /* storage full/blocked — non-fatal */ }
    return next;
  };
  const toggleCollapse = (id: string, val: boolean) =>
    setCollapsed((prev) => {
      const next = { ...prev };
      if (val) next[ckey(id)] = true; else delete next[ckey(id)];
      return persist(next);
    });
  const collapseMany = (ids: string[], val: boolean) =>
    setCollapsed((prev) => {
      const next = { ...prev };
      ids.forEach((id) => { if (val) next[ckey(id)] = true; else delete next[ckey(id)]; });
      return persist(next);
    });

  const index = pages.find((p) => p.kind === "index");
  const sources = pages.filter((p) => p.group === "raw" && match(p));
  const byPath = new Map(pages.map((p) => [p.path, p]));

  // Knowledge kind-groups (+ search filter). Schema groups (the topic's KNOWLEDGE
  // elements) always render so a new vault shows its structure; while searching,
  // empty groups are hidden to keep results legible.
  const knowledge = buildGroups(types, t).map((g) => ({
    label: g.label,
    always: g.always,
    rows: pages.filter((p) => g.kinds.includes(p.kind) && match(p)),
  })).filter((g) => (g.always && !needle) || g.rows.length > 0);

  // Collections to show, each with its member rows (filtered during search). When searching,
  // a collection with no matching member is hidden so results stay legible.
  const shownCollections = collections
    .map((c) => ({ col: c, rows: c.members.map((m) => byPath.get(m)).filter((p): p is PageSummary => !!p && match(p)) }))
    .filter(({ rows }) => !needle || rows.length > 0);

  const grpIds = knowledge.map((g) => "grp:" + g.label);
  const anyGrpCollapsed = grpIds.some(isCollapsed);
  const collIds = collections.map((c) => c.id);
  const anyCollCollapsed = collIds.some(isCollapsed);

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">W</div>
        <div className="brand-name">WikiNest<small>personal</small></div>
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
        onDelete={onDeleteTopic}
      />
      <div className="side-search">
        <Ic.search />
        <input placeholder={t("Search this topic…")} value={q} onChange={(e) => setQ(e.target.value)} disabled={emptyTopic} />
      </div>
      <div className="side-scroll">
        {/* Collections and Knowledge render even for a fresh, empty vault — the user
            just defined its KNOWLEDGE elements and should see that structure. */}
        <>
            {index && match(index) && (
              <div className="side-group">
                <PageRow p={index} current={current} nav={nav} />
              </div>
            )}

            {/* ===== Collections — the user's private area (placed first) ===== */}
            <div className="side-area">
              <div className="area-head">
                <span className="area-title"><Ic.bookmark size={12} /> {t("Collections")}</span>
                {collections.length > 0 && (
                  <button className="sec-collapse-all" onClick={() => collapseMany(collIds, !anyCollCollapsed)}>
                    {anyCollCollapsed ? t("Expand all") : t("Collapse all")}
                  </button>
                )}
              </div>
              <div className="area-note">{t("Organized by you · doesn't affect answers")}</div>
              {shownCollections.map(({ col, rows }, i) => (
                <CollectionGroup
                  key={col.id}
                  col={col}
                  rows={rows}
                  allPages={pages}
                  current={current}
                  filtering={!!needle}
                  nav={nav}
                  drag={drag}
                  onDropPage={onDropPage}
                  onSetMember={onSetMember}
                  onRename={onRenameCollection}
                  onSetColor={onSetCollectionColor}
                  onReorder={onReorderCollection}
                  onDelete={onDeleteCollection}
                  isFirst={i === 0}
                  isLast={i === shownCollections.length - 1}
                  collapsed={isCollapsed(col.id)}
                  onToggle={toggleCollapse}
                />
              ))}
              <NewCollectionRow onAdd={onCreateCollection} />
            </div>

            {/* ===== Knowledge — the LLM's structure (read-only) ===== */}
            {knowledge.length > 0 && (
              <div className="side-area">
                <div className="area-head">
                  <span className="area-title"><Ic.layers size={12} /> {t("Knowledge")}</span>
                  <button className="sec-collapse-all" onClick={() => collapseMany(grpIds, !anyGrpCollapsed)}>
                    {anyGrpCollapsed ? t("Expand all") : t("Collapse all")}
                  </button>
                </div>
                <div className="area-note">{t("Organized by the wiki · read-only")}</div>
                {knowledge.map((g) => (
                  <KnowledgeGroup
                    key={g.label}
                    label={g.label}
                    rows={g.rows}
                    current={current}
                    nav={nav}
                    drag={drag}
                    collapsed={isCollapsed("grp:" + g.label)}
                    onToggle={toggleCollapse}
                  />
                ))}
              </div>
            )}

            {sources.length > 0 && (
              <div className="side-group">
                <div className="side-label">{t("Sources")} <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}>· {t("raw")}</span></div>
                <div className="side-sub">{sources.map((p) => <PageRow key={p.path} p={p} current={current} nav={nav} onRename={onRenameSource} />)}</div>
              </div>
            )}
        </>
      </div>
      <div className="side-foot">
        <button className="foot-btn primary" onClick={onIngest}><Ic.plus size={15} /> {t("Add source")}</button>
        <button className="foot-btn" onClick={onHistory} title={t("History & undo")}><Ic.clock size={15} /></button>
      </div>
      {/* Floating drop tray: while dragging, collections dock here as always-reachable targets
          so you never have to scroll the (possibly long) page list to find the one you want.
          It's an absolute overlay — it doesn't grow the scroll flow, so it can't cancel the
          in-flight drag (see the showList note in CollectionGroup). */}
      {dragPath && collections.length > 0 && (
        <div className="drop-tray" role="group" aria-label={t("Drop into a collection")}>
          <div className="drop-tray-label"><Ic.bookmark size={12} /> {t("Drop into a collection")}</div>
          <div className="drop-tray-chips">
            {collections.map((c) => (
              <TrayChip key={c.id} col={c} dragPath={dragPath} onDropPage={onDropPage} />
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

// ---- A single drop target in the floating tray. Shows a check + dims when the dragged page
// is already a member (no-op drop). ----
function TrayChip({
  col,
  dragPath,
  onDropPage,
}: {
  col: Collection;
  dragPath: string;
  onDropPage: (path: string, colId: string) => void;
}) {
  const { t } = useLocale();
  const [over, setOver] = useState(false);
  const alreadyHere = col.members.includes(dragPath);
  return (
    <div
      className={"tray-chip" + (alreadyHere ? " here" : "") + (over && !alreadyHere ? " over" : "")}
      onDragOver={alreadyHere ? undefined : (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
      onDragEnter={alreadyHere ? undefined : () => setOver(true)}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={alreadyHere ? undefined : (e) => { e.preventDefault(); const path = e.dataTransfer.getData("text/plain"); if (path) onDropPage(path, col.id); setOver(false); }}
      title={alreadyHere ? t("Already in {{name}}", { name: col.name }) : t("Add to {{name}}", { name: col.name })}
    >
      <span className="coll-dot" style={{ background: col.color }} />
      <span className="tray-chip-name">{col.name}</span>
      {alreadyHere && <Ic.check size={12} />}
    </div>
  );
}

// ---- Phase 8: stylized, on-brand trip map (no live tiles). The plan's ```map fence
// gives regions + schematic pin positions; streets and parks are procedural, seeded
// per region so a map's texture is stable across renders. ----
function mapSeed(data: TripMapData): number {
  if (typeof data.seed === "number") return data.seed;
  let h = 0;
  for (let i = 0; i < data.region.length; i++) h = (h * 31 + data.region.charCodeAt(i)) | 0;
  return h >>> 0;
}

function buildCanvas(seed: number) {
  let t = seed >>> 0;
  const rnd = () => { t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  const j = (n: number) => (rnd() * 2 - 1) * n;
  const arter: string[] = [];
  for (let i = 0; i < 4; i++) { const y = 70 + i * 150 + j(24); const y2 = y + j(70); arter.push(`M -20,${y | 0} C 300,${(y + j(80)) | 0} 700,${(y2 + j(80)) | 0} 1020,${y2 | 0}`); }
  for (let i = 0; i < 3; i++) { const x = 200 + i * 300 + j(40); const x2 = x + j(90); arter.push(`M ${x | 0},-20 C ${(x + j(70)) | 0},220 ${(x2 + j(70)) | 0},420 ${x2 | 0},620`); }
  const minor: string[] = [];
  for (let i = 0; i < 15; i++) { const x = 50 + i * 64 + j(12); minor.push(`M ${x | 0},${(10 + rnd() * 70) | 0} L ${(x + j(18)) | 0},${(560 - rnd() * 70) | 0}`); }
  for (let k = 0; k < 9; k++) { const y = 45 + k * 62 + j(12); minor.push(`M ${(15 + rnd() * 50) | 0},${y | 0} L ${(985 - rnd() * 50) | 0},${(y + j(12)) | 0}`); }
  const parks: number[][] = [];
  for (let i = 0; i < 3; i++) parks.push([(80 + rnd() * 840) | 0, (70 + rnd() * 440) | 0, (50 + rnd() * 70) | 0, (36 + rnd() * 50) | 0]);
  return { arter, minor, parks };
}

function TripMap({ data }: { data: TripMapData }) {
  const { t } = useLocale();
  const [active, setActive] = useState<number | null>(null);
  // A legend click recentres the real map on that stop; `k` bumps each click so
  // re-clicking the same stop re-fires the effect (only meaningful on real tiles).
  const [focus, setFocus] = useState<{ i: number; k: number } | null>(null);
  // Phase 12: real tiles failed at runtime (offline / style fetch / no WebGL) —
  // drop the cluster back to the stylized canvas for this render.
  const [tilesFailed, setTilesFailed] = useState(false);
  const canvas = useRef(buildCanvas(mapSeed(data))).current;
  // Phase 9: pins carrying real lat/lng are projected (exact relative geography);
  // the rest keep their schematic x/y.
  const pos = projectPins(data.pins);
  // Phase 12: the degradation ladder's top rung — every pin geocoded → real tiles.
  const real = !tilesFailed && allPinsGeo(data.pins);
  // The stops keeping this cluster off real tiles (schematic x/y, no stored coords).
  const coordless = data.pins.filter((p) => !pinIsGeo(p));
  // The stylized canvas can't pan/zoom, so clicking a stop only recentres real tiles.
  const focusStop = (i: number) => { setActive(i); if (real) setFocus((f) => ({ i, k: (f?.k ?? 0) + 1 })); };
  return (
    <div className="tripmap">
      <div className="tripmap-head">
        <span className="tripmap-region"><Ic.pin className="ic" size={15} /> {data.region}</span>
        {data.note && <span className="tripmap-note">{data.note}</span>}
      </div>
      <div className="mp-canvas">
        {real ? (
          <RealMap pins={data.pins} active={active} focus={focus} onActive={setActive} onFail={() => setTilesFailed(true)} />
        ) : (
          <>
            <svg className="mp-svg" viewBox="0 0 1000 580" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
              <rect x="-20" y="-20" width="1040" height="620" fill="#f3efe7" />
              {canvas.parks.map((p, i) => <ellipse key={i} cx={p[0]} cy={p[1]} rx={p[2]} ry={p[3]} fill="#e2ead5" />)}
              <g stroke="#e7e3d8" strokeWidth="2" fill="none" strokeLinecap="round">{canvas.minor.map((d, i) => <path key={i} d={d} />)}</g>
              <g stroke="#ccd6dd" strokeWidth="5.5" fill="none" strokeLinecap="round">{canvas.arter.map((d, i) => <path key={i} d={d} />)}</g>
              <g stroke="#fbfaf6" strokeWidth="1.4" fill="none" strokeLinecap="round" opacity="0.5">{canvas.arter.map((d, i) => <path key={i} d={d} />)}</g>
            </svg>
            {data.pins.map((p, i) => (
              <div key={i} className={"mp-pin " + (p.kind || "") + (active === i ? " active" : "")}
                style={{ left: pos[i].x * 100 + "%", top: pos[i].y * 100 + "%" }}
                onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive((a) => (a === i ? null : a))}>
                <span className="lbl">{p.title}</span>
                <span className="bub">{p.n}</span>
                <span className="tail" />
              </div>
            ))}
          </>
        )}
      </div>
      <div className="tripmap-legend">
        {data.pins.map((p, i) => (
          <div key={i} className={"mp-stop " + (p.kind || "") + (active === i ? " active" : "") + (real ? " clickable" : "")}
            onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive((a) => (a === i ? null : a))}
            onClick={() => focusStop(i)}>
            <span className="mp-stop-n">{p.n}</span>
            <span className="mp-stop-body">
              <span className="mp-stop-title">{p.title}{p.day && <span className="mp-day">{t("Day {{n}}", { n: p.day })}</span>}</span>
              {p.sub && <span className="mp-stop-sub">{p.sub}</span>}
            </span>
          </div>
        ))}
      </div>
      {/* The stylized canvas otherwise looks like a rendering bug — say WHY this
          cluster isn't on real tiles, and what upgrades it (Phase 12's all-pins-geo
          bar). Coordless stops are usually plan Gaps: not place pages yet at all. */}
      {!real && (
        <div className="tripmap-why">
          <Ic.alert size={13} />
          {coordless.length > 0 ? (
            <span>
              {t("Sketch map — no stored coordinates for")}{" "}
              <strong>{coordless.map((p) => p.title).join(", ")}</strong>
              {t(". Ingest a source naming")} {coordless.length === 1 ? t("this stop") : t("these stops")}
              {t(", then ask to revise the plan — once every stop is pinned, this upgrades to a real map.")}
            </span>
          ) : (
            <span>{t("Real map tiles unavailable right now (offline?) — showing the sketch layout.")}</span>
          )}
        </div>
      )}
    </div>
  );
}

// ---- block renderer ----
export function Block({ b, ctx }: { b: BlockT; ctx: Ctx }) {
  const { t } = useLocale();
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
    case "flag": {
      const ToneIcon = b.tone === "tip" ? Ic.spark : b.tone === "gap" ? Ic.plus : Ic.alert;
      const draft = b.gap && ctx.gapResearch
        ? buildGapResearchDraft({
            topic: ctx.gapResearch.topic,
            pagePath: ctx.gapResearch.pagePath,
            heading: b.gap.heading,
            gapText: b.gap.text,
          })
        : null;
      const activeDraft = draft && sameGapDraft(ctx.gapResearch?.review?.draft ?? null, draft)
        ? ctx.gapResearch?.review?.draft
        : null;
      return (
        <div className={"callout" + (b.tone ? ` tone-${b.tone}` : "")}>
          <ToneIcon className="ic" size={19} />
          <div>
            <div className="callout-title">{b.title}</div>
            <div className="callout-body"><Inline content={b.c} ctx={ctx} /></div>
            {b.tone === "gap" && draft && (
              <div className="gap-actions">
                <button type="button" className="gap-research-btn" onClick={() => ctx.gapResearch?.onActivate(draft)}>
                  <Ic.search size={13} /> {t("Research this gap")}
                </button>
                <span className="gap-query">{activeDraft?.query ?? draft.query}</span>
              </div>
            )}
            {b.tone === "gap" && draft && <GapResearchReview draft={draft} ctx={ctx} />}
          </div>
        </div>
      );
    }
    case "table":
      return (
        <table className="md-table">
          <thead>
            <tr>{b.head.map((cell, i) => <th key={i}><Inline content={cell} ctx={ctx} /></th>)}</tr>
          </thead>
          <tbody>
            {b.rows.map((row, ri) => (
              <tr key={ri}>{row.map((cell, ci) => <td key={ci}><Inline content={cell} ctx={ctx} /></td>)}</tr>
            ))}
          </tbody>
        </table>
      );
    case "maps":
      return (
        <div className="tripmaps">
          {b.maps.map((m, i) => (
            <React.Fragment key={i}>
              {i > 0 && b.gap && (
                <div className="map-gap">
                  <span className="line" />
                  <span className="pill"><Ic.route size={13} /> {b.gap}</span>
                  <span className="line" />
                </div>
              )}
              <TripMap data={m} />
            </React.Fragment>
          ))}
        </div>
      );
    case "related":
      return (
        <div className="related">
          <div className="related-label">{t("Related pages")}</div>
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
  const { t } = useLocale();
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
        <button key={c.id} className="page-col-chip" title={t("Remove from collection")} onClick={() => onSetMember(c.id, pagePath, "remove")}>
          <Ic.layers size={12} /> {c.name} <Ic.x className="chip-x" size={11} />
        </button>
      ))}
      <span className="page-col-add-wrap">
        <button className="page-col-add" onClick={() => { setOpen((v) => !v); setCreating(false); }}>
          <Ic.plus size={12} /> {t("Collection")}
        </button>
        {open && (
          <>
            <div className="pc-backdrop" onClick={() => { setOpen(false); setCreating(false); }} />
            <div className="pc-menu">
              {outCols.length > 0 && <div className="pc-label">{t("Add to…")}</div>}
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
                    placeholder={t("New collection…")}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void createAndAdd();
                      if (e.key === "Escape") { setCreating(false); setName(""); }
                    }}
                  />
                  <button title={t("Create & add")} onMouseDown={(e) => e.preventDefault()} onClick={() => void createAndAdd()}>
                    <Ic.check size={14} />
                  </button>
                </div>
              ) : (
                <button className="pc-item pc-new" onClick={() => setCreating(true)}>
                  <Ic.plus size={13} /> {t("New collection…")}
                </button>
              )}
            </div>
          </>
        )}
      </span>
    </span>
  );
}

// ---- Rename control on an open source page. Sources keep their upload filename, which
// often says nothing about the content (IMG_4506.PNG…) — this lets the user give the
// file a telling name. The rename is a real, undoable operation server-side. ----
function SourceRename({ path, onRename }: { path: string; onRename: (path: string, name: string) => void }) {
  const { t } = useLocale();
  const [editing, setEditing] = useState(false);
  const stem = (path.split("/").pop() ?? "").replace(/\.md$/i, "");
  const [name, setName] = useState(stem);
  const commit = () => {
    const n = name.trim();
    if (n && n !== stem) onRename(path, n);
    setEditing(false);
  };
  if (!editing) {
    return (
      <button className="src-rename" title={t("Rename this source file")} onClick={() => { setName(stem); setEditing(true); }}>
        <Ic.pencil size={12} /> {t("Rename")}
      </button>
    );
  }
  return (
    <span className="src-rename-edit">
      <input
        className="sec-input"
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
      />
      <button className="sec-done" onClick={commit}>{t("Rename")}</button>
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
  topicId,
  collections,
  onCreateCollection,
  onSetMember,
  onRenameSource,
  onResearchGap,
  gapReview,
}: {
  page: { title: string; kind: string; path: string; markdown?: string } | null;
  blocks: BlockT[];
  ctx: Ctx;
  scrollRef: React.RefObject<HTMLDivElement>;
  loading: boolean;
  /** Active topic is a client-side workspace with no backend content yet. */
  emptyTopic?: boolean;
  topicName?: string;
  /** Active topic id — scopes the plan-export artifact to this vault. */
  topicId: string;
  collections: Collection[];
  onCreateCollection: (name: string) => Promise<Collection | null>;
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  onRenameSource: (path: string, name: string) => void;
  onResearchGap: (draft: GapResearchDraft) => void;
  gapReview: NonNullable<Ctx["gapResearch"]>["review"];
}) {
  const { t } = useLocale();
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
            <h2>{t("{{name}} is empty", { name: topicName ?? t("This topic") })}</h2>
            <p>
              {t("Drop in a source or ask a question and this workspace will fill up — kept separate from your other topics.")}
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
          <p className="lead" style={{ color: "var(--ink-mute)" }}>{loading ? t("Loading…") : t("Select a page from the sidebar.")}</p>
        </article>
      </div>
    );
  }

  const isSource = page.kind === "source";
  const kindClass = page.kind === "entity" ? "entity" : page.kind === "plan" ? "plan" : isSource ? "source" : "";
  // Phase 9: a place page's stored coordinate, surfaced so the user can see (and
  // judge) exactly what the maps will be drawn from.
  const coords = !isSource && page.markdown ? coordsOf(page.markdown) : null;
  const pageCtx: Ctx = page.kind === "plan"
    ? {
        ...ctx,
        gapResearch: {
          topic: topicName ?? topicId,
          pagePath: page.path,
          onActivate: onResearchGap,
          review: gapReview,
        },
      }
    : ctx;

  return (
    <div className="reader-scroll" ref={scrollRef}>
      {/* kind-plan scopes the itinerary styling (## Day bands) to Plan pages only */}
      <article className={"reader" + (page.kind === "plan" ? " kind-plan" : "")} key={page.path}>
        <div className="sheet-meta">
          <span className={"kind-tag " + kindClass}>{kindLabel(page.kind, t)}</span>
          {page.kind === "plan" && (
            <button
              className="plan-export"
              title={t("Download this plan's day-by-day tables as an Excel workbook")}
              onClick={async () => {
                try {
                  if (!(await exportPlanToExcel(page, blocks, topicId))) {
                    alert(t("This plan has no day tables to export yet."));
                  }
                } catch (e) {
                  alert(t("Couldn't export to Excel: {{msg}}", { msg: (e as Error).message }));
                }
              }}
            >
              <Ic.download size={12} /> {t("Export to Excel")}
            </button>
          )}
          {coords && (
            <span className="coords-chip" title={t("Stored coordinates — written at ingest, used to place this page on trip maps")}>
              <Ic.pin size={11} /> {coords.lat}, {coords.lng}
            </span>
          )}
          {isSource && (
            <>
              <span className="meta-sep">·</span>
              <span style={{ fontFamily: "var(--mono)", fontSize: 12 }}>{page.path}</span>
              {/* key resets the editor when navigating between sources */}
              <SourceRename key={page.path} path={page.path} onRename={onRenameSource} />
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
              <div className="callout-title" style={{ color: "var(--ink-soft)" }}>{t("Immutable source")}</div>
              <div className="callout-body" style={{ color: "var(--ink-soft)", fontSize: 15.5 }}>
                {t("The wiki reads this file but never edits it.")}
              </div>
            </div>
          </div>
        )}
        {blocks.map((b, i) => <Block key={i} b={b} ctx={pageCtx} />)}
      </article>
    </div>
  );
}
