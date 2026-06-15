/* Ambient ask bar + docked chat pane. Wired to the real streaming query API:
   answers stream token-by-token over SSE, citations resolve to the returned source
   list, and "File into wiki" persists the answer through the real fileAnswer op. */
import React, { useState, useRef, useEffect } from "react";
import { Ic } from "./icons";
import { useLocale } from "../i18n";
import { Inline, WikiLink, Citation, Block } from "./Reader";
import { mdToBlocks, parseInline } from "../lib/markdown";
import { suggested as SUGGESTED } from "../data/models";
import type { Collection, PageSummary } from "../api/client";
import type { Ctx, GapResearchDraft, Model, Provider, Turn } from "../types";

// ---- ambient ask bar ----
export function AskBar({ onAsk, hidden, busy }: { onAsk: (q: string) => void; hidden: boolean; busy?: boolean }) {
  const { t } = useLocale();
  const [v, setV] = useState("");
  const submit = () => { if (v.trim() && !busy) { onAsk(v.trim()); setV(""); } };
  return (
    <div className="askbar-wrap" style={{ opacity: hidden ? 0 : 1, pointerEvents: hidden ? "none" : "auto" }}>
      <div className="askbar">
        <Ic.spark className="spark" size={19} />
        <input
          value={v}
          placeholder={t("Ask your wiki anything…")}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <button className="ask-send" disabled={!v.trim() || busy} onClick={submit}><Ic.arrowUp size={18} /></button>
      </div>
    </div>
  );
}

// Plan-shaped phrasing: an explicit itinerary ask, or "plan" near trip vocabulary.
// Drives the non-blocking nudge below the input — mode stays an explicit toggle
// (the Phase 6 never-infer decision), this only suggests flipping it. Deliberately
// conservative: a nudge that fires wrongly trains the user to ignore it.
const looksLikePlan = (t: string): boolean =>
  /\bitinerar/i.test(t) ||
  t.includes("行程") ||
  (/\bplan(ning)?\b/i.test(t) && /\b(trip|days?|travel|visit|weekend)\b/i.test(t));

const hasBlockMarkdown = (text: string): boolean =>
  /(^|\n)\s*(#{2,6}\s+|[-*]\s+|>\s+|\|.+\||```)/.test(text);

// ---- chat pane ----
export function ChatPane({
  open,
  turns,
  pages,
  onAsk,
  onFile,
  onGeocode,
  collections,
  onSetMember,
  topicName,
  onResearchGap,
  gapReview,
  nav,
  ctx,
  onClose,
  activeModel,
  models,
  providers,
  onModelChange,
  onModelDownload,
}: {
  open: boolean;
  turns: Turn[];
  pages: PageSummary[];
  onAsk: (q: string, opts?: { mode?: "plan" }) => void;
  onFile: (turnId: number) => void;
  onGeocode: (turnId: number) => void;
  /** The user's Collections — drive the post-filing "Add to collection" chips. */
  collections: Collection[];
  onSetMember: (id: string, path: string, op: "add" | "remove") => void;
  topicName: string;
  onResearchGap: (draft: GapResearchDraft) => void;
  gapReview: NonNullable<Ctx["gapResearch"]>["review"];
  nav: (path: string) => void;
  ctx: Ctx;
  onClose: () => void;
  activeModel: string;
  models: Model[];
  providers: Provider[];
  onModelChange: (id: string) => void;
  onModelDownload: (model: Model, reachable: boolean) => void;
}) {
  const { t } = useLocale();
  const [v, setV] = useState("");
  // Plan mode (Phase 6): the next message asks for a KB-grounded travel itinerary.
  // Explicit toggle, never inferred — one-shot: it arms one message, then disarms.
  const [planMode, setPlanMode] = useState(false);
  const streaming = turns.some((t) => !t.done);
  const submit = () => {
    if (!v.trim() || streaming) return;
    onAsk(v.trim(), planMode ? { mode: "plan" } : undefined);
    setV("");
    setPlanMode(false);
  };

  // Keep the thread pinned to the bottom as turns append and answers stream.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && open) el.scrollTop = el.scrollHeight;
  }, [turns, open]);

  // Resolve a source id ("file.md#heading") to a display title + navigable path.
  const titleForSource = (id: string): string => {
    const file = id.split("#")[0];
    const path = file.startsWith("wiki/") || file.startsWith("raw/") ? file : `wiki/${file}`;
    return pages.find((p) => p.path === path)?.title ?? file.replace(/\.md$/, "");
  };
  const navSource = (id: string) => {
    const file = id.split("#")[0];
    nav(file.startsWith("wiki/") || file.startsWith("raw/") ? file : `wiki/${file}`);
  };

  // Citation numbering scoped to one turn's source list — a per-turn ctx copy, so one
  // answer's numbering can't bleed into another turn (or back into the Reader).
  const ctxFor = (turn: Turn): Ctx =>
    !turn.grounded
      ? ctx
      : {
          ...ctx,
          gapResearch: {
            topic: topicName,
            onActivate: onResearchGap,
            review: gapReview,
          },
          citeNum: (ref) => {
            const exact = turn.sources.findIndex((s) => s.source === ref);
            if (exact >= 0) return exact + 1;
            const file = ref.split("#")[0];
            const loose = turn.sources.findIndex((s) => s.source.split("#")[0] === file);
            return loose >= 0 ? loose + 1 : "•";
          },
        };

  // Filing runs the agent loop, so a chat-only model (tools:false) can't file —
  // querying needs no tools, so Q&A stays enabled regardless.
  const activeToolCapable = models.find((m) => m.id === activeModel)?.tools !== false;

  return (
    <section className={"chat" + (open ? " open" : "")}>
      <div className="chat-head">
        <Ic.spark className="spark" size={18} />
        <span className="chat-title">{t("Ask your wiki")}</span>
        <ModelPicker activeId={activeModel} onPick={onModelChange} onDownload={onModelDownload} models={models} providers={providers} />
        <button className="icon-btn" onClick={onClose}><Ic.x size={16} /></button>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        {turns.length === 0 && (
          <>
            <div className="chat-empty-label">{t("Try asking")}</div>
            <div className="chat-suggest">
              {SUGGESTED.map((s, i) => (
                <button key={i} className="suggest-chip" onClick={() => onAsk(s)}>{s}</button>
              ))}
            </div>
          </>
        )}

        {turns.map((turn) => {
          const tctx = ctxFor(turn);
          const turnStreaming = !turn.done;
          // Thinking = streaming but no visible answer yet. The model is working
          // (reasoning, or the agent reading pages / calling tools) but hasn't
          // emitted answer text — especially common now that <think> reasoning is
          // stripped from the stream, which would otherwise leave dead air.
          const thinking = turnStreaming && !turn.answerText.trim();
          return (
            <React.Fragment key={turn.id}>
              <div className="q-bubble">
                {turn.mode === "plan" && <span className="q-plan-tag"><Ic.book size={12} /> {t("Trip plan")}</span>}
                {turn.q}
              </div>
              {turn.error ? (
                <div className="a-block">
                  <div className="a-refuse">
                    <Ic.alert className="ic" size={18} />
                    <span className="a-text">{turn.error}</span>
                  </div>
                </div>
              ) : turn.grounded || turnStreaming ? (
                <div className="a-block">
                  <div className="a-by">
                    <Ic.spark size={14} /> {turn.mode === "plan" ? t("Planned from your sources") : t("Grounded in your sources")}
                    {turn.modelName && <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}> · {turn.modelName}</span>}
                  </div>
                  {/* A finished plan re-parses into blocks so its day bands, tables, and
                      callouts render in-thread; while streaming, plain text (half a table
                      is noise) — except map fences, which StreamingPlan lifts out so raw
                      JSON never shows. Finished non-plan answers also use block rendering
                      when the model returned block-level Markdown. */}
                  {thinking ? (
                    <ThinkingDots label={turn.mode === "plan" ? t("Planning your trip…") : t("Thinking…")} />
                  ) : turn.mode === "plan" && turn.done ? (
                    <div className="a-plan kind-plan">
                      {mdToBlocks(turn.answerText).map((b, i) => <Block key={i} b={b} ctx={tctx} />)}
                    </div>
                  ) : turn.mode === "plan" ? (
                    <StreamingPlan text={turn.answerText} ctx={tctx} />
                  ) : turn.done && hasBlockMarkdown(turn.answerText) ? (
                    <div className="a-plan kind-plan">
                      {mdToBlocks(turn.answerText).map((b, i) => <Block key={i} b={b} ctx={tctx} />)}
                    </div>
                  ) : (
                    <span className="a-text">
                      <Inline content={turn.parts} ctx={tctx} />
                      {turnStreaming && <span className="cursor-blink" />}
                    </span>
                  )}
                  {turn.done && turn.grounded && (
                    <>
                      {turn.sources.length > 0 && (
                        <div className="sources-box">
                          <div className="sources-head"><Ic.quote size={13} /> {t("Sources · {{n}}", { n: turn.sources.length })}</div>
                          {turn.sources.map((s, i) => (
                            <button key={i} className="src-item" onClick={() => navSource(s.source)}>
                              <span className="src-num">{i + 1}</span>
                              <span>
                                <div className="src-title">
                                  {titleForSource(s.source)}
                                  {s.score != null && <span className="src-score">{s.score}</span>}
                                </div>
                                {s.heading && <div className="src-heading">{s.heading}</div>}
                                <div className="src-path">{s.source}</div>
                                {s.content && <div className="src-snippet">{s.content}</div>}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {/* Phase 13 — files produced by skill runs: plain download links,
                          served by GET /api/artifact (already resolved to URLs in App). */}
                      {!!turn.artifacts?.length && (
                        <div className="artifact-row">
                          {turn.artifacts.map((a, i) => (
                            <a key={i} className="artifact-chip" href={a.url} download={a.name}>
                              <Ic.download size={15} />
                              <span className="artifact-name">{a.name}</span>
                              <span className="artifact-hint">{t("Download")}</span>
                            </a>
                          ))}
                        </div>
                      )}
                      {/* Phase 10 — lazy geocode backfill: a plan that found place pages
                          without stored coordinates offers to fill them in (one undoable
                          op); their pins fall back to schematic placement until then. */}
                      {turn.mode === "plan" && !!turn.ungeocoded && (
                        <div className="geo-cta">
                          <Ic.pin size={13} />
                          <span className="geo-text">
                            {t("{{n}} place page{{plural}} ha{{s}} no stored coordinates — their map pins use schematic placement.", { n: turn.ungeocoded, plural: turn.ungeocoded === 1 ? "" : "s", s: turn.ungeocoded === 1 ? "s" : "ve" })}
                          </span>
                          <button
                            className="geo-btn"
                            disabled={turn.geocoding || !activeToolCapable}
                            title={activeToolCapable
                              ? t("Store coordinates on those pages (one undoable operation)")
                              : t("This model is chat-only — switch to a tool-capable model to geocode.")}
                            onClick={() => onGeocode(turn.id)}
                          >
                            {turn.geocoding
                              ? <><span className="file-spin" /> {t("Geocoding…")}</>
                              : <>{t("Add coordinates")}</>}
                          </button>
                        </div>
                      )}
                      <div className="file-cta">
                        <button
                          className={"btn-file" + (turn.filed ? " filed" : "")}
                          onClick={() => { if (!turn.filed && !turn.filing && activeToolCapable) onFile(turn.id); }}
                          disabled={turn.filed || turn.filing || !activeToolCapable}
                        >
                          {turn.filed ? <><Ic.check size={15} /> {t("Filed into wiki")}</>
                            : turn.filing ? <><span className="file-spin" /> {t("Filing…")}</>
                            : <><Ic.plus size={15} /> {t("File into wiki")}</>}
                        </button>
                        {!turn.filed && !turn.filing && (
                          <span className="file-hint">
                            {!activeToolCapable
                              ? t("This model is chat-only — switch to a tool-capable model to file.")
                              : turn.mode === "plan"
                                ? t("Keep this itinerary as a Plan page you can take on the trip")
                                : t("Keep this answer as a permanent, linked page")}
                          </span>
                        )}
                      </div>
                      {/* A filed plan can join the user's Collections — one click per
                          collection, the user's action (the agent never writes them). */}
                      {turn.filed && turn.mode === "plan" && turn.filedPage && collections.length > 0 && (
                        <div className="coll-cta">
                          {collections.map((c) => {
                            const member = c.members.includes(turn.filedPage!);
                            return (
                              <button
                                key={c.id}
                                className={"coll-chip" + (member ? " in" : "")}
                                disabled={member}
                                title={member ? t("Already in {{name}}", { name: c.name }) : t("Add this plan to {{name}}", { name: c.name })}
                                onClick={() => onSetMember(c.id, turn.filedPage!, "add")}
                              >
                                <span className="coll-dot" style={{ background: c.color }} />
                                {member ? <>{t("In {{name}}", { name: c.name })} <Ic.check size={12} /></> : <>{t("Add to {{name}}", { name: c.name })}</>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="a-block">
                  <div className="a-refuse">
                    <Ic.alert className="ic" size={18} />
                    <span className="a-text"><Inline content={turn.parts} ctx={tctx} /></span>
                  </div>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      <div className="chat-foot">
        <div className="chat-modes">
          <button
            className={"mode-chip" + (planMode ? " on" : "")}
            disabled={!activeToolCapable}
            title={activeToolCapable
              ? t("Turn your saved knowledge into a day-by-day itinerary")
              : t("This model is chat-only — switch to a tool-capable model to plan.")}
            onClick={() => setPlanMode((m) => !m)}
          >
            <Ic.book size={13} /> {t("Plan a trip")}
          </button>
          {/* Plan-shaped message typed with the toggle off → suggest arming it (a plain
              query turn gets no maps, day tables, or skill files). Click = arm, nothing
              auto-switches; ignoring it sends the message as a normal question. */}
          {!planMode && activeToolCapable && looksLikePlan(v) && (
            <button className="plan-nudge" onClick={() => setPlanMode(true)}>
              {t("Looks like a trip plan — switch on")} <strong>{t("Plan a trip")}</strong>?
            </button>
          )}
        </div>
        <div className="chat-input">
          <input
            value={v}
            placeholder={planMode ? t("Describe the trip — destination, days, vibe…") : t("Ask a follow-up…")}
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          <button className="ask-send" disabled={!v.trim() || streaming} onClick={submit} style={{ width: 32, height: 32 }}>
            <Ic.arrowUp size={16} />
          </button>
        </div>
      </div>
    </section>
  );
}

// ---- "the model is working" indicator ----
// Shown while a turn streams but has no answer text yet (reasoning / tool calls).
// Animated dots + a label; pairs with the cursor-blink that takes over once text arrives.
function ThinkingDots({ label }: { label: string }) {
  return (
    <div className="thinking" aria-live="polite">
      <span className="think-dots"><i /><i /><i /></span>
      <span className="think-label">{label}</span>
    </div>
  );
}

// ---- model picker (grouped by provider; switch in ≤2 clicks) ----
export function ModelPicker({
  activeId,
  onPick,
  onDownload,
  models,
  providers,
}: {
  activeId: string;
  onPick: (id: string) => void;
  /** A not-yet-downloaded local model was clicked; `reachable` = the local daemon is up. */
  onDownload: (model: Model, reachable: boolean) => void;
  models: Model[];
  providers: Provider[];
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const active = models.find((m) => m.id === activeId) || models[0];
  const prov = (id: string) => providers.find((p) => p.id === id);
  const ap = active ? prov(active.provider) : undefined;

  const toggle = () => {
    if (!open && btnRef.current) setRect(btnRef.current.getBoundingClientRect());
    setOpen((o) => !o);
  };
  const pick = (m: Model) => { onPick(m.id); setOpen(false); };
  const download = (m: Model, reachable: boolean) => { onDownload(m, reachable); setOpen(false); };

  const Mono = ({ p, dashed }: { p?: Provider; dashed?: boolean }) => (
    <span className="pmono" style={dashed || !p ? {} : { background: p.color }}>{p ? p.mono : "+"}</span>
  );

  let popStyle: React.CSSProperties = {};
  if (rect) {
    let left = rect.right - 286;
    if (left < 12) left = 12;
    popStyle = { top: rect.bottom + 8, left };
  }

  return (
    <>
      <button ref={btnRef} className="model-btn" onClick={toggle} title={t("Active model")}>
        <Mono p={ap} />
        <span className="mn">{active ? active.name : t("Model")}</span>
        <Ic.chevR className="chev" size={12} style={{ transform: "rotate(90deg)" }} />
      </button>

      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 69 }} onClick={() => setOpen(false)} />
          <div className="model-pop" style={popStyle}>
            {providers.map((p) => {
              const ms = models.filter((m) => m.provider === p.id);
              if (!ms.length) return null;
              // Hosted (keyed) providers grey the whole group when their key is missing.
              // Local providers (Ollama) never grey at the group level — a not-yet-pulled
              // model is greyed individually with a Download affordance instead.
              const groupOff = !!p.envKey && p.configured === false;
              return (
                <div className={"mp-group" + (groupOff ? " mp-off" : "")} key={p.id}>
                  <div className="mp-glabel">
                    <Mono p={p} /> {p.label}
                    {groupOff && <span className="mp-need">{t("set {{key}}", { key: p.envKey ?? "" })}</span>}
                  </div>
                  {ms.map((m) => {
                    const needsDownload = !!m.local && m.available === false;
                    return (
                      <button
                        key={m.id}
                        className={"mp-item" + (needsDownload ? " mp-pending" : "")}
                        disabled={groupOff}
                        title={
                          groupOff ? t("Set {{key}} to enable {{label}}", { key: p.envKey ?? "", label: p.label })
                          : needsDownload ? t("{{name}} isn't downloaded yet — click for setup", { name: m.name })
                          : undefined
                        }
                        onClick={() => {
                          if (groupOff) return;
                          if (needsDownload) download(m, p.configured !== false);
                          else pick(m);
                        }}
                      >
                        <span>
                          <span className="mp-name">
                            {m.name}
                            {m.longContext && <span className="mp-lc">{t("LONG-CONTEXT")}</span>}
                            {m.local && <span className="mp-local">{t("LOCAL")}</span>}
                            {m.tools === false && <span className="mp-chatonly">{t("CHAT-ONLY")}</span>}
                            {needsDownload && <span className="mp-download">{t("DOWNLOAD")}</span>}
                          </span>
                          <span className="mp-ctx">{m.ctx}</span>
                        </span>
                        {m.id === activeId && <Ic.check className="mp-check" size={16} />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

// ---- Phase 8: a streaming plan turn with map fences lifted out of the text ----
// Raw fence JSON never reaches the reader: an open (still-streaming) fence shows a
// quiet "drawing the map" placeholder, and the moment the fence closes its maps
// render for real — the map draws in mid-answer, so the user can follow along.
const STREAM_FENCE = /```maps?[^\S\n]*\n[\s\S]*?(\n```|$)/g;

function StreamingPlan({ text, ctx }: { text: string; ctx: Ctx }) {
  const { t } = useLocale();
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  STREAM_FENCE.lastIndex = 0;
  while ((m = STREAM_FENCE.exec(text))) {
    if (m.index > last) {
      nodes.push(
        <span key={last} className="a-text">
          <Inline content={parseInline(text.slice(last, m.index))} ctx={ctx} />
        </span>,
      );
    }
    if (m[1] === "\n```") {
      // Fence complete → render its maps now (malformed JSON parses to nothing,
      // matching the finished-plan behavior).
      nodes.push(
        <div key={m.index} className="a-plan kind-plan">
          {mdToBlocks(m[0]).map((b, i) => <Block key={i} b={b} ctx={ctx} />)}
        </div>,
      );
    } else {
      nodes.push(
        <div key={m.index} className="map-drawing">
          <Ic.pin size={14} /> {t("Drawing the map…")}
        </div>,
      );
    }
    last = STREAM_FENCE.lastIndex;
  }
  return (
    <>
      {nodes}
      <span className="a-text">
        {last < text.length && <Inline content={parseInline(text.slice(last))} ctx={ctx} />}
        <span className="cursor-blink" />
      </span>
    </>
  );
}
