/* Ambient ask bar + docked chat pane. Wired to the real streaming query API:
   answers stream token-by-token over SSE, citations resolve to the returned source
   list, and "File into wiki" persists the answer through the real fileAnswer op. */
import React, { useState, useRef } from "react";
import { Ic } from "./icons";
import { Inline, WikiLink, Citation } from "./Reader";
import { suggested as SUGGESTED } from "../data/models";
import type { PageSummary } from "../api/client";
import type { Conversation, Ctx, Model, Provider } from "../types";

// ---- ambient ask bar ----
export function AskBar({ onAsk, hidden }: { onAsk: (q: string) => void; hidden: boolean }) {
  const [v, setV] = useState("");
  const submit = () => { if (v.trim()) { onAsk(v.trim()); setV(""); } };
  return (
    <div className="askbar-wrap" style={{ opacity: hidden ? 0 : 1, pointerEvents: hidden ? "none" : "auto" }}>
      <div className="askbar">
        <Ic.spark className="spark" size={19} />
        <input
          value={v}
          placeholder="Ask your wiki anything…"
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <button className="ask-send" disabled={!v.trim()} onClick={submit}><Ic.arrowUp size={18} /></button>
      </div>
    </div>
  );
}

// ---- chat pane ----
export function ChatPane({
  open,
  conv,
  pages,
  onAsk,
  onFile,
  nav,
  ctx,
  onClose,
  activeModel,
  models,
  providers,
  onModelChange,
}: {
  open: boolean;
  conv: Conversation | null;
  pages: PageSummary[];
  onAsk: (q: string) => void;
  onFile: () => void;
  nav: (path: string) => void;
  ctx: Ctx;
  onClose: () => void;
  activeModel: string;
  models: Model[];
  providers: Provider[];
  onModelChange: (id: string) => void;
}) {
  const [v, setV] = useState("");
  const submit = () => { if (v.trim()) { onAsk(v.trim()); setV(""); } };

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

  // citation numbering bound to this answer's source list
  if (conv && conv.grounded) {
    ctx.citeNum = (ref) => {
      const exact = conv.sources.findIndex((s) => s.source === ref);
      if (exact >= 0) return exact + 1;
      const file = ref.split("#")[0];
      const loose = conv.sources.findIndex((s) => s.source.split("#")[0] === file);
      return loose >= 0 ? loose + 1 : "•";
    };
  }

  const streaming = conv ? !conv.done : false;

  return (
    <section className={"chat" + (open ? " open" : "")}>
      <div className="chat-head">
        <Ic.spark className="spark" size={18} />
        <span className="chat-title">Ask your wiki</span>
        <ModelPicker activeId={activeModel} onPick={onModelChange} models={models} providers={providers} />
        <button className="icon-btn" onClick={onClose}><Ic.x size={16} /></button>
      </div>

      <div className="chat-scroll">
        {!conv && (
          <>
            <div className="chat-empty-label">Try asking</div>
            <div className="chat-suggest">
              {SUGGESTED.map((s, i) => (
                <button key={i} className="suggest-chip" onClick={() => onAsk(s)}>{s}</button>
              ))}
            </div>
          </>
        )}

        {conv && (
          <>
            <div className="q-bubble">{conv.q}</div>
            {conv.error ? (
              <div className="a-block">
                <div className="a-refuse">
                  <Ic.alert className="ic" size={18} />
                  <span className="a-text">{conv.error}</span>
                </div>
              </div>
            ) : conv.grounded || streaming ? (
              <div className="a-block">
                <div className="a-by">
                  <Ic.spark size={14} /> Grounded in your sources
                  {conv.modelName && <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}> · {conv.modelName}</span>}
                </div>
                <span className="a-text">
                  <Inline content={conv.parts} ctx={ctx} />
                  {streaming && <span className="cursor-blink" />}
                </span>
                {conv.done && conv.grounded && (
                  <>
                    {conv.sources.length > 0 && (
                      <div className="sources-box">
                        <div className="sources-head"><Ic.quote size={13} /> Sources · {conv.sources.length}</div>
                        {conv.sources.map((s, i) => (
                          <button key={i} className="src-item" onClick={() => navSource(s.source)}>
                            <span className="src-num">{i + 1}</span>
                            <span>
                              <div className="src-title">{titleForSource(s.source)}</div>
                              <div className="src-path">{s.source}</div>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="file-cta">
                      <button className={"btn-file" + (conv.filed ? " filed" : "")} onClick={() => !conv.filed && onFile()} disabled={conv.filed}>
                        {conv.filed ? <><Ic.check size={15} /> Filed into wiki</> : <><Ic.plus size={15} /> File into wiki</>}
                      </button>
                      {!conv.filed && <span className="file-hint">Keep this answer as a permanent, linked page</span>}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="a-block">
                <div className="a-refuse">
                  <Ic.alert className="ic" size={18} />
                  <span className="a-text"><Inline content={conv.parts} ctx={ctx} /></span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="chat-foot">
        <div className="chat-input">
          <input value={v} placeholder="Ask a follow-up…" onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()} />
          <button className="ask-send" disabled={!v.trim()} onClick={submit} style={{ width: 32, height: 32 }}>
            <Ic.arrowUp size={16} />
          </button>
        </div>
      </div>
    </section>
  );
}

// ---- model picker (grouped by provider; switch in ≤2 clicks) ----
export function ModelPicker({
  activeId,
  onPick,
  models,
  providers,
}: {
  activeId: string;
  onPick: (id: string) => void;
  models: Model[];
  providers: Provider[];
}) {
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
      <button ref={btnRef} className="model-btn" onClick={toggle} title="Active model">
        <Mono p={ap} />
        <span className="mn">{active ? active.name : "Model"}</span>
        <Ic.chevR className="chev" size={12} style={{ transform: "rotate(90deg)" }} />
      </button>

      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 69 }} onClick={() => setOpen(false)} />
          <div className="model-pop" style={popStyle}>
            {providers.map((p) => {
              const ms = models.filter((m) => m.provider === p.id);
              if (!ms.length) return null;
              const off = p.configured === false;
              return (
                <div className={"mp-group" + (off ? " mp-off" : "")} key={p.id}>
                  <div className="mp-glabel">
                    <Mono p={p} /> {p.label}
                    {off && <span className="mp-need">set {p.envKey ?? "API key"}</span>}
                  </div>
                  {ms.map((m) => (
                    <button
                      key={m.id}
                      className="mp-item"
                      disabled={off}
                      title={off ? `Set ${p.envKey ?? "the API key"} to enable ${p.label}` : undefined}
                      onClick={() => { if (!off) pick(m); }}
                    >
                      <span>
                        <span className="mp-name">
                          {m.name}
                          {m.longContext && <span className="mp-lc">LONG-CONTEXT</span>}
                          {m.local && <span className="mp-local">LOCAL</span>}
                        </span>
                        <span className="mp-ctx">{m.ctx}</span>
                      </span>
                      {m.id === activeId && <Ic.check className="mp-check" size={16} />}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
