/* Ingest modal (wired to the real ingest op), history/undo modal, and toast. */
import { useState, useEffect, useRef } from "react";
import { Ic } from "./icons";
import type { IngestResultDto } from "../api/client";
import type { HistEntry } from "../types";

// ---- Ingest: source -> integrate -> touched pages ----
// Ingest takes an http(s) URL or a local file PATH. The core converts rich formats
// (PDF, Office docs, images, audio, HTML, CSV, …) to markdown via markitdown, and reads
// .md/.txt verbatim. Dropping raw file *bytes* still needs the desktop shell or an upload
// endpoint (the browser can't supply a path), so the field drives the real op via path/URL.
export function IngestModal({
  onClose,
  runIngest,
  nav,
  knownPaths,
}: {
  onClose: () => void;
  runIngest: (source: string) => Promise<IngestResultDto>;
  nav: (path: string) => void;
  knownPaths: Set<string>;
}) {
  const [phase, setPhase] = useState<"drop" | "working" | "done" | "error">("drop");
  const [hot, setHot] = useState(false);
  const [src, setSrc] = useState("");
  const [result, setResult] = useState<IngestResultDto | null>(null);
  const [err, setErr] = useState("");
  const [step, setStep] = useState(0);

  const steps = ["Reading the source", "Integrating into the wiki", "Committing the change"];

  // Indeterminate progress while the agent works (real events aren't a fixed 4 steps).
  useEffect(() => {
    if (phase !== "working") return;
    const t = setInterval(() => setStep((s) => (s + 1) % steps.length), 900);
    return () => clearInterval(t);
  }, [phase]);

  const begin = async (source: string) => {
    const s = source.trim();
    if (!s) return;
    setPhase("working");
    setStep(0);
    try {
      const r = await runIngest(s);
      if (!r.committed) {
        setErr(`Nothing was committed (${r.terminal}) — the wiki is unchanged.`);
        setPhase("error");
        return;
      }
      setResult(r);
      setPhase("done");
    } catch (e) {
      setErr((e as Error).message || String(e));
      setPhase("error");
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setHot(false);
    // A dragged link/URL arrives as text; file bytes can't yield a path in the browser.
    const uri = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
    if (uri) begin(uri);
  };

  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.plus size={19} /></div>
          <div>
            <div className="modal-title">Add a source</div>
            <div className="modal-sub">
              {phase === "done" ? "Integrated — one undoable change." : "Give a URL or local file path; the wiki reads it and updates affected pages."}
            </div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        <div className="modal-body">
          {phase === "drop" && (
            <>
              <div
                className={"dropzone" + (hot ? " hot" : "")}
                onDragOver={(e) => { e.preventDefault(); setHot(true); }}
                onDragLeave={() => setHot(false)}
                onDrop={onDrop}
              >
                <div className="dz-ic"><Ic.upload /></div>
                <div className="dz-title">Drop a URL, or enter a source below</div>
                <div className="dz-sub">http(s) URL or a local file path — PDF, Office docs, images, <span style={{ fontFamily: "var(--mono)" }}>.md</span>, and more · processed locally</div>
              </div>
              <div className="chat-input" style={{ marginTop: 14 }}>
                <input
                  value={src}
                  placeholder="https://…  or  /path/to/report.pdf"
                  spellCheck={false}
                  onChange={(e) => setSrc(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && begin(src)}
                />
                <button className="ask-send" disabled={!src.trim()} onClick={() => begin(src)} style={{ width: 32, height: 32 }}>
                  <Ic.arrow size={16} />
                </button>
              </div>
            </>
          )}

          {phase === "working" && (
            <div>
              <div className="ingest-row">
                <div className="ingest-file">SRC</div>
                <div>
                  <div className="ingest-name" style={{ wordBreak: "break-all" }}>{src || "source"}</div>
                  <div className="ingest-meta">reading · local</div>
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                {steps.map((s, i) => (
                  <div key={i} className={"step-line" + (i < step ? " done" : "")}>
                    {i < step ? <Ic.check className="ic" size={16} style={{ color: "#3f7d5a" }} />
                      : i === step ? <span className="step-dot active" />
                      : <span className="step-dot" />}
                    {s}
                  </div>
                ))}
              </div>
            </div>
          )}

          {phase === "done" && result && (
            <div>
              <div className="step-line done" style={{ color: "#3f7d5a", fontWeight: 500, marginBottom: 6 }}>
                <Ic.check className="ic" size={17} /> Integrated · touched {result.touched.length} {result.touched.length === 1 ? "file" : "files"}
              </div>
              <div className="touched">
                {result.touched.map((path, i) => {
                  const isNew = !knownPaths.has(path);
                  return (
                    <button key={i} className="touched-item" onClick={() => { nav(path); onClose(); }}>
                      <span className={"touched-tag " + (isNew ? "tag-new" : "tag-upd")}>{isNew ? "NEW" : "UPDATED"}</span>
                      <span className="touched-name">{path}</span>
                      <Ic.chevR style={{ marginLeft: "auto", color: "var(--ink-faint)" }} />
                    </button>
                  );
                })}
              </div>
              <div className="modal-foot">
                <button className="btn primary" onClick={onClose}>Done</button>
              </div>
            </div>
          )}

          {phase === "error" && (
            <div>
              <div className="a-refuse" style={{ marginBottom: 14 }}>
                <Ic.alert className="ic" size={18} />
                <span className="a-text" style={{ fontSize: 15 }}>{err}</span>
              </div>
              <div className="modal-foot">
                <button className="btn" onClick={() => { setPhase("drop"); setErr(""); }}>Try another</button>
                <button className="btn primary" onClick={onClose}>Close</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- History / undo ----
export function HistoryModal({
  onClose,
  items,
  onUndo,
  loading,
}: {
  onClose: () => void;
  items: HistEntry[];
  onUndo: () => void;
  loading: boolean;
}) {
  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.clock size={19} /></div>
          <div>
            <div className="modal-title">History</div>
            <div className="modal-sub">Every change is one step. Undo restores the wiki exactly.</div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        <div className="modal-body" style={{ maxHeight: 420, overflowY: "auto" }}>
          {loading && <div className="hist-when" style={{ padding: "8px 4px" }}>Loading…</div>}
          {!loading && items.length === 0 && <div className="hist-when" style={{ padding: "8px 4px" }}>No history yet.</div>}
          {items.map((h, i) => (
            <div key={i} className="hist-item">
              <div className="hist-rail">
                <span className={"hist-node" + (i === 0 ? "" : " old")} />
                {i < items.length - 1 && <span className="hist-line" />}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="hist-op">{h.op}</div>
                <div className="hist-when">{h.when}</div>
                <div className="hist-files">{h.files}</div>
              </div>
              {/* Undo is only offered on the newest operation, and not on the baseline. */}
              {i === 0 && items.length > 1 && (
                <button className="hist-undo" onClick={onUndo}>
                  <Ic.undo size={13} style={{ verticalAlign: -2, marginRight: 3 }} />Undo
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---- toast ----
export function Toast({
  msg,
  action,
  onAction,
  onDone,
}: {
  msg: string;
  action?: string;
  onAction: () => void;
  onDone: () => void;
}) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), 4200);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="toast-wrap">
      <div className="toast">
        <Ic.check className="ic" size={16} />
        <span>{msg}</span>
        {action && <button onClick={onAction}>{action}</button>}
      </div>
    </div>
  );
}
