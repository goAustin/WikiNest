/* Ambient ask bar + docked chat pane with grounded, cited answers and file-back. */
import React, { useState, useEffect, useRef } from "react";
import { Ic } from "./icons";
import { Inline, WikiLink, Citation } from "./Reader";
import { WIKI } from "../data/wiki";
import type { Answer, Conversation, Ctx, InlinePart, Model, Provider } from "../types";

// pick a canned answer from the question text
export function resolveAnswer(q: string): Answer {
  const t = q.toLowerCase();
  if (t.includes("cold brew") || (t.includes("caffeine") && !t.includes("temp"))) return WIKI.answers.refuse;
  return WIKI.answers.temp;
}

// flatten answer parts into stream tokens (word-chunks for strings, whole objects otherwise)
function tokenize(parts: InlinePart[]): InlinePart[] {
  const toks: InlinePart[] = [];
  parts.forEach((p) => {
    if (typeof p === "string") {
      const words = p.split(/(\s+)/);
      let buf = "";
      let count = 0;
      words.forEach((w) => {
        buf += w;
        if (w.trim()) count++;
        if (count >= 3) { toks.push(buf); buf = ""; count = 0; }
      });
      if (buf) toks.push(buf);
    } else {
      toks.push(p);
    }
  });
  return toks;
}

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

// ---- streamed answer body ----
function StreamedAnswer({ ans, ctx, onDone }: { ans: Answer; ctx: Ctx; onDone?: () => void }) {
  const toks = useRef(tokenize(ans.answer)).current;
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    let i = 0;
    const tick = () => {
      i++;
      setN(i);
      if (i >= toks.length) { onDone && onDone(); return; }
      setTimeout(tick, 55 + Math.random() * 55);
    };
    const start = setTimeout(tick, 260);
    return () => clearTimeout(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const shown = toks.slice(0, n);
  const streaming = n < toks.length;
  return (
    <span className="a-text">
      {shown.map((tk, i) =>
        typeof tk === "string"
          ? <React.Fragment key={i}>{tk}</React.Fragment>
          : "strong" in tk ? <strong key={i}>{tk.strong}</strong>
          : "link" in tk ? <WikiLink key={i} to={tk.link} ctx={ctx}>{tk.text}</WikiLink>
          : "cite" in tk ? <Citation key={i} ref_={tk.cite} ctx={ctx} />
          : null
      )}
      {streaming && <span className="cursor-blink" />}
    </span>
  );
}

// ---- chat pane ----
export function ChatPane({
  open,
  conv,
  onAsk,
  onFile,
  nav,
  ctx,
  onClose,
  activeModel,
  onModelChange,
  onAddEndpoint,
}: {
  open: boolean;
  conv: Conversation | null;
  onAsk: (q: string) => void;
  onFile: (ans: Answer) => void;
  nav: (path: string) => void;
  ctx: Ctx;
  onClose: () => void;
  activeModel: string;
  onModelChange: (id: string) => void;
  onAddEndpoint: (e: { name: string; endpoint: string }) => void;
}) {
  const [v, setV] = useState("");
  const [done, setDone] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setDone(false); }, [conv && conv.q]);

  const submit = () => { if (v.trim()) { onAsk(v.trim()); setV(""); } };
  const ans = conv ? resolveAnswer(conv.q) : null;

  // citation numbering bound to answer's source list
  if (ans && ans.grounded) {
    ctx.citeNum = (p) => {
      const idx = ans.sources.findIndex((s) => s.path === p);
      return idx >= 0 ? idx + 1 : "•";
    };
  }

  return (
    <section className={"chat" + (open ? " open" : "")}>
      <div className="chat-head">
        <Ic.spark className="spark" size={18} />
        <span className="chat-title">Ask your wiki</span>
        <ModelPicker
          activeId={activeModel}
          onPick={onModelChange}
          models={WIKI.models}
          providers={WIKI.providers}
          onAddEndpoint={onAddEndpoint}
        />
        <button className="icon-btn" onClick={onClose}><Ic.x size={16} /></button>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        {!conv && (
          <>
            <div className="chat-empty-label">Try asking</div>
            <div className="chat-suggest">
              {WIKI.suggested.map((s, i) => (
                <button key={i} className="suggest-chip" onClick={() => onAsk(s)}>{s}</button>
              ))}
            </div>
          </>
        )}

        {conv && ans && (
          <>
            <div className="q-bubble">{conv.q}</div>
            {ans.grounded ? (
              <div className="a-block">
                <div className="a-by">
                  <Ic.spark size={14} /> Grounded in your sources
                  {conv.modelName && <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}> · {conv.modelName}</span>}
                </div>
                <StreamedAnswer ans={ans} ctx={ctx} onDone={() => setDone(true)} />
                {done && (
                  <>
                    <div className="sources-box">
                      <div className="sources-head"><Ic.quote size={13} /> Sources · {ans.sources.length}</div>
                      {ans.sources.map((s, i) => (
                        <button key={i} className="src-item" onClick={() => nav(s.path)}>
                          <span className="src-num">{i + 1}</span>
                          <span>
                            <div className="src-title">{s.title}</div>
                            <div className="src-path">{s.path}#{s.heading.toLowerCase().replace(/\s+/g, "-")}</div>
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="file-cta">
                      <button
                        className={"btn-file" + (conv.filed ? " filed" : "")}
                        onClick={() => !conv.filed && onFile(ans)}
                        disabled={conv.filed}
                      >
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
                  <span className="a-text"><Inline content={ans.answer} ctx={ctx} /></span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="chat-foot">
        <div className="chat-input">
          <input
            value={v}
            placeholder="Ask a follow-up…"
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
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
  onAddEndpoint,
}: {
  activeId: string;
  onPick: (id: string) => void;
  models: Model[];
  providers: Provider[];
  onAddEndpoint: (e: { name: string; endpoint: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("http://localhost:8000/v1");
  const [mname, setMname] = useState("");
  const btnRef = useRef<HTMLButtonElement>(null);

  const active = models.find((m) => m.id === activeId) || models[0];
  const prov = (id: string) => providers.find((p) => p.id === id);
  const ap = prov(active.provider);

  const toggle = () => {
    if (!open && btnRef.current) setRect(btnRef.current.getBoundingClientRect());
    setOpen((o) => !o);
    setAdding(false);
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

  const saveEndpoint = () => {
    if (!mname.trim()) return;
    onAddEndpoint({ name: mname.trim(), endpoint: url.trim() });
    setOpen(false);
    setAdding(false);
    setMname("");
  };

  return (
    <>
      <button ref={btnRef} className="model-btn" onClick={toggle} title="Active model">
        <Mono p={ap} />
        <span className="mn">{active.name}</span>
        <Ic.chevR className="chev" size={12} style={{ transform: "rotate(90deg)" }} />
      </button>

      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 69 }} onClick={() => setOpen(false)} />
          <div className="model-pop" style={popStyle}>
            {!adding ? (
              <>
                {providers.map((p) => {
                  const ms = models.filter((m) => m.provider === p.id);
                  if (!ms.length) return null;
                  return (
                    <div className="mp-group" key={p.id}>
                      <div className="mp-glabel"><Mono p={p} /> {p.label}</div>
                      {ms.map((m) => (
                        <button key={m.id} className="mp-item" onClick={() => pick(m)}>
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
                      {p.id === "compatible" && (
                        <button className="mp-add" onClick={() => setAdding(true)}>
                          <span className="pmono">+</span> Add custom endpoint…
                        </button>
                      )}
                    </div>
                  );
                })}
              </>
            ) : (
              <div className="mp-form">
                <div className="mp-glabel" style={{ paddingLeft: 0 }}>OpenAI-compatible endpoint</div>
                <label>Base URL</label>
                <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
                <label>Model name</label>
                <input
                  value={mname}
                  onChange={(e) => setMname(e.target.value)}
                  placeholder="e.g. mixtral-8x7b"
                  spellCheck={false}
                  onKeyDown={(e) => e.key === "Enter" && saveEndpoint()}
                />
                <div className="mp-form-row">
                  <button className="btn" onClick={() => setAdding(false)}>Back</button>
                  <button className="btn primary" disabled={!mname.trim()} onClick={saveEndpoint}>Add &amp; use</button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
