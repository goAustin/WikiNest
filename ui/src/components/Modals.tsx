/* Ingest modal, history/undo modal, and toast. */
import { useState, useEffect } from "react";
import { Ic } from "./icons";
import type { HistEntry } from "../types";

// ---- Ingest: drop -> integrate -> touched pages (3 steps) ----
export function IngestModal({
  onClose,
  onFiled,
  nav,
}: {
  onClose: () => void;
  onFiled: () => void;
  nav: (path: string) => void;
}) {
  const [phase, setPhase] = useState<"drop" | "working" | "done">("drop");
  const [hot, setHot] = useState(false);
  const [step, setStep] = useState(0);

  const steps = ["Converting to markdown", "Reading source", "Integrating into wiki", "Committing change"];
  const touched = [
    { tag: "new", name: "wiki/concepts/water-chemistry.md" },
    { tag: "upd", name: "wiki/concepts/extraction.md" },
    { tag: "upd", name: "wiki/index.md" },
  ];

  const begin = () => {
    setPhase("working");
    setStep(0);
    let i = 0;
    const adv = () => {
      i++;
      if (i < steps.length) { setStep(i); setTimeout(adv, 720); }
      else { setStep(steps.length); setTimeout(() => setPhase("done"), 500); }
    };
    setTimeout(adv, 720);
  };

  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.plus size={19} /></div>
          <div>
            <div className="modal-title">Add a source</div>
            <div className="modal-sub">
              {phase === "done"
                ? "Integrated — one undoable change."
                : "Drop a file; the wiki reads it and updates affected pages."}
            </div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        <div className="modal-body">
          {phase === "drop" && (
            <div
              className={"dropzone" + (hot ? " hot" : "")}
              onDragOver={(e) => { e.preventDefault(); setHot(true); }}
              onDragLeave={() => setHot(false)}
              onDrop={(e) => { e.preventDefault(); setHot(false); begin(); }}
              onClick={begin}
            >
              <div className="dz-ic"><Ic.upload /></div>
              <div className="dz-title">Drop a PDF, web page, or image</div>
              <div className="dz-sub">or <span className="dz-pick">browse your files</span> · processed locally</div>
            </div>
          )}

          {phase === "working" && (
            <div>
              <div className="ingest-row">
                <div className="ingest-file">PDF</div>
                <div>
                  <div className="ingest-name">water-and-coffee.pdf</div>
                  <div className="ingest-meta">1.2 MB · local</div>
                </div>
              </div>
              <div className="progress"><div className="progress-bar" style={{ width: `${(step / steps.length) * 100}%` }} /></div>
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

          {phase === "done" && (
            <div>
              <div className="step-line done" style={{ color: "#3f7d5a", fontWeight: 500, marginBottom: 6 }}>
                <Ic.check className="ic" size={17} /> Added “water-and-coffee.pdf” · touched 3 pages
              </div>
              <div className="touched">
                {touched.map((t, i) => (
                  <button key={i} className="touched-item" onClick={() => { nav(t.name); onClose(); }}>
                    <span className={"touched-tag " + (t.tag === "new" ? "tag-new" : "tag-upd")}>{t.tag === "new" ? "NEW" : "UPDATED"}</span>
                    <span className="touched-name">{t.name}</span>
                    <Ic.chevR style={{ marginLeft: "auto", color: "var(--ink-faint)" }} />
                  </button>
                ))}
              </div>
              <div className="modal-foot">
                <button className="btn" onClick={() => { onFiled(); onClose(); }}>Undo this</button>
                <button className="btn primary" onClick={onClose}>Done</button>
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
}: {
  onClose: () => void;
  items: HistEntry[];
  onUndo: () => void;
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
              {i === 0 && (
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
  useEffect(() => {
    const t = setTimeout(onDone, 4200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
