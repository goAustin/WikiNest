/* Ingest modal (wired to the real ingest op), history/undo modal, and toast. */
import { useState, useEffect, useRef } from "react";
import { Ic } from "./icons";
import { uploadFiles } from "../api/client";
import type { IngestResultDto } from "../api/client";
import type { HistEntry, Model, Provider } from "../types";
import { useLocale } from "../i18n";

/** Compact human-readable file size for the queue list. */
function fmtSize(bytes: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (bytes < 1024) return t("{{n}} B", { n: bytes });
  if (bytes < 1024 * 1024) return t("{{n}} KB", { n: (bytes / 1024).toFixed(0) });
  return t("{{n}} MB", { n: (bytes / 1024 / 1024).toFixed(1) });
}

// ---- Ingest: source -> integrate -> touched pages ----
// Two ways in, mutually exclusive: drop/choose one or more FILES (a queue; the agent
// sees the batch as one logical source — useful for a long screenshot split across
// pieces), OR type a URL/local path. Dropped/picked file bytes are uploaded to a
// server-side temp path first (api.uploadFiles -> parallel POST /api/upload), then
// the returned paths are ingested as a batch. The core converts rich formats (PDF,
// Office docs, images, audio, HTML, CSV, …) via markitdown / PyMuPDF / vision OCR.
export function IngestModal({
  onClose,
  runIngest,
  nav,
  knownPaths,
  models,
  providers,
  activeId,
  onPick,
  chatModel,
}: {
  onClose: () => void;
  runIngest: (
    sources: string[],
    opts?: { signal?: AbortSignal; onEvent?: (event: unknown) => void },
  ) => Promise<IngestResultDto>;
  nav: (path: string) => void;
  knownPaths: Set<string>;
  /** Curated importer-eligible models (registry `ingest:true`). */
  models: Model[];
  providers: Provider[];
  /** Currently selected importer model id; "" means "use the current chat model". */
  activeId: string;
  onPick: (id: string) => void;
  /** The user's current chat model, offered as an always-available ingest option
   *  (selected when activeId is ""). Lets them drive ingest with the chat model even
   *  when an OpenAI/MiniMax key is configured. */
  chatModel?: Model;
}) {
  const { t } = useLocale();
  const [phase, setPhase] = useState<"drop" | "working" | "done" | "error">("drop");
  const [hot, setHot] = useState(false);
  const [src, setSrc] = useState("");
  /** Files queued for batch ingest. Cleared on close; preserved across cancel/error
   *  so the user can retry without re-picking. */
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<IngestResultDto | null>(null);
  const [err, setErr] = useState("");
  const [step, setStep] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const ctrl = useRef<AbortController | null>(null);

  const steps = [t("Reading the source"), t("Integrating into the wiki"), t("Committing the change")];

  // Elapsed-time ticker while working, so a slow-but-live ingest reads as "working",
  // not "stuck" (this replaces the old fake step-cycler).
  useEffect(() => {
    if (phase !== "working") return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // Closing the Importer (unmount) cancels any in-flight op → server rolls back atomically.
  useEffect(() => () => ctrl.current?.abort(), []);

  // Advance progress monotonically from REAL agent events — never loops/resets.
  const onAgentEvent = (ev: unknown) => {
    const e = ev as { type?: string; stopReason?: string };
    setStep((s) => {
      if (e.type === "turn_end" && e.stopReason === "end_turn") return 2; // final turn → committing
      if (e.type === "text_delta" || e.type === "tool_call" || e.type === "tool_use_start" || e.type === "tool_result") {
        return Math.max(s, 1); // the agent is integrating
      }
      return s;
    });
  };

  // Run ingest for one or more source paths with the active controller; apply the
  // result unless cancelled.
  const runWith = async (sources: string[], controller: AbortController) => {
    const r = await runIngest(sources, { signal: controller.signal, onEvent: onAgentEvent });
    if (controller.signal.aborted) return; // cancelled — already left the working phase
    if (!r.committed) {
      setErr(t("Nothing was committed ({{reason}}) — the wiki is unchanged.", { reason: r.terminal }));
      setPhase("error");
      return;
    }
    setResult(r);
    setPhase("done");
  };

  // Ingest a single URL or local path (the text-input path). One-element batch.
  // Also clears any queued files — the two input modes are mutually exclusive, and
  // a stray drag-and-drop of a URL while the queue is loaded shouldn't fire both.
  const begin = async (source: string) => {
    const s = source.trim();
    if (!s) return;
    setFiles([]);
    const controller = new AbortController();
    ctrl.current = controller;
    setSrc(s);
    setStep(0);
    setPhase("working");
    try {
      await runWith([s], controller);
    } catch (e) {
      if (controller.signal.aborted) return; // user cancelled — not an error
      setErr((e as Error).message || String(e));
      setPhase("error");
    }
  };

  // Upload the queued files in parallel, then ingest the returned server paths as
  // one batched source. The abort signal cascades through both the uploads and the
  // subsequent ingest — cancelling mid-upload leaves the server no files to ingest.
  const beginFiles = async (queue: File[]) => {
    if (queue.length === 0) return;
    const controller = new AbortController();
    ctrl.current = controller;
    // Display the first file name in the working header; the "+N more" suffix
    // shows when the batch is larger.
    setSrc(queue[0].name);
    setStep(0);
    setPhase("working");
    try {
      const paths = await uploadFiles(queue, controller.signal);
      await runWith(paths, controller);
    } catch (e) {
      if (controller.signal.aborted) return; // user cancelled — not an error
      setErr((e as Error).message || String(e));
      setPhase("error");
    }
  };

  // Cancel the in-flight op: aborts the request, which the server turns into an atomic
  // rollback (no commit, raw/ removed). Returns to the drop screen so the user can retry.
  // The file queue is preserved across cancel — re-picking after a mid-batch abort is
  // tedious, and a re-click of "Ingest" should be a single action.
  const cancel = () => {
    ctrl.current?.abort();
    setStep(0);
    setSrc("");
    setPhase("drop");
  };

  // Append files to the queue (deduped by name+size+lastModified — re-drops of the
  // same file don't bloat the list). URL drops and typed text clear the queue: one
  // source per ingest, picked at ingest-time.
  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    setSrc("");
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}|${f.size}|${f.lastModified}`));
      const next = [...prev];
      for (const f of incoming) {
        const key = `${f.name}|${f.size}|${f.lastModified}`;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(f);
      }
      return next;
    });
  };

  const removeFile = (i: number) => setFiles((prev) => prev.filter((_, j) => j !== i));

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setHot(false);
    // Drag-and-drop of OS files → append to the queue (a drop of N files builds a
    // batched source). A dragged link/URL → ingest it directly.
    const dropped = e.dataTransfer.files;
    if (dropped && dropped.length > 0) {
      addFiles(Array.from(dropped));
      return;
    }
    const uri = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
    if (uri) begin(uri);
  };

  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.plus size={19} /></div>
          <div>
            <div className="modal-title">{t("Add a source")}</div>
            <div className="modal-sub">
              {phase === "done" ? t("Integrated — one undoable change.") : t("Drop one or more files, or paste a URL / local path. The wiki reads it and updates affected pages.")}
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
                onClick={() => fileInput.current?.click()}
                role="button"
              >
                <div className="dz-ic"><Ic.upload /></div>
                <div className="dz-title">{files.length > 0 ? t("Add more, or click to choose") : t("Drop files, or click to choose")}</div>
                <div className="dz-sub">{t("PDF, Office docs, images, ")}<span style={{ fontFamily: "var(--mono)" }}>.md</span>{t(", and more · drop several to batch as one source · processed locally")}</div>
              </div>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  // Snapshot to an array before the value reset: e.target.files is a
                  // live FileList that mutates to empty when the input is cleared, so
                  // reading .length after the reset would silently drop the pick.
                  const list = Array.from(e.target.files ?? []);
                  e.target.value = ""; // allow re-choosing the same file
                  if (list.length > 0) addFiles(list);
                }}
              />
              {files.length > 0 ? (
                <>
                  <div className="file-queue">
                    <div className="fq-head">
                      {t("Queued · {{n}} file{{plural}}", { n: files.length, plural: files.length === 1 ? "" : "s" })}
                    </div>
                    {files.map((f, i) => (
                      <div key={i} className="fq-item">
                        <Ic.file size={13} style={{ color: "var(--ink-faint)", flex: "none" }} />
                        <span className="fq-name" title={f.name}>{f.name}</span>
                        <span className="fq-size">{fmtSize(f.size, t)}</span>
                        <button
                          className="fq-rm"
                          type="button"
                          aria-label={t("Remove {{name}}", { name: f.name })}
                          title={t("Remove from queue")}
                          onClick={() => removeFile(i)}
                        >
                          <Ic.x size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="modal-foot">
                    <button className="btn" onClick={() => setFiles([])} disabled={files.length === 0}>
                      {t("Clear")}
                    </button>
                    <button className="btn primary" onClick={() => void beginFiles(files)}>
                      {t("Ingest {{n}} file{{plural}}", { n: files.length, plural: files.length === 1 ? "" : "s" })}
                    </button>
                  </div>
                </>
              ) : (
                <div className="chat-input" style={{ marginTop: 14 }}>
                  <input
                    value={src}
                    placeholder={t("https://…  or  /path/to/report.pdf")}
                    spellCheck={false}
                    onChange={(e) => setSrc(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && begin(src)}
                  />
                  <button className="ask-send" disabled={!src.trim()} onClick={() => begin(src)} style={{ width: 32, height: 32 }}>
                    <Ic.arrow size={16} />
                  </button>
                </div>
              )}

              {/* Importer's model selector — the curated OpenAI/MiniMax subset
                  (registry `ingest:true`), plus the always-available current chat model. */}
              {(models.length > 0 || chatModel) && (
                <div className="ingest-model">
                  <span className="im-label">{t("Model")}</span>
                  <div className="im-opts">
                    {models.map((m) => {
                      const p = providers.find((pp) => pp.id === m.provider);
                      const off = p?.configured === false;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className={"im-opt" + (m.id === activeId ? " on" : "")}
                          disabled={off}
                          title={off ? (p?.envKey ? t("Set {{key}} to enable {{label}}", { key: p.envKey, label: p?.label ?? m.provider }) : t("{{label}} is offline — start it to enable", { label: p?.label ?? m.provider })) : m.name}
                          onClick={() => onPick(m.id)}
                        >
                          <span className="pmono" style={!off && p ? { background: p.color } : {}}>{p?.mono ?? "+"}</span>
                          {m.name}
                          {off && <span className="im-need">{p?.envKey ? t("set {{key}}", { key: p.envKey }) : t("offline")}</span>}
                        </button>
                      );
                    })}
                    {/* Use whatever model the user is currently chatting with. Selected when
                        no specific importer model is pinned (activeId === ""), so it tracks
                        the chat model dynamically. Always usable — no provider-key check. */}
                    {chatModel && (() => {
                      const p = providers.find((pp) => pp.id === chatModel.provider);
                      return (
                        <button
                          type="button"
                          className={"im-opt" + (activeId ? "" : " on")}
                          title={t("Use your current chat model ({{name}}) for ingest", { name: chatModel.name })}
                          onClick={() => onPick("")}
                        >
                          <span className="pmono" style={p ? { background: p.color } : {}}>{p?.mono ?? "+"}</span>
                          {t("Current chat model")}
                          <span className="im-need">{chatModel.name}</span>
                        </button>
                      );
                    })()}
                  </div>
                </div>
              )}
            </>
          )}

          {phase === "working" && (
            <div>
              <div className="ingest-row">
                <div className="ingest-file">{files.length > 1 ? `${files.length}×` : "SRC"}</div>
                <div>
                  <div className="ingest-name" style={{ wordBreak: "break-all" }}>
                    {src || t("source")}
                    {files.length > 1 && (
                      <span className="ingest-more">{t("+{{n}} more", { n: files.length - 1 })}</span>
                    )}
                  </div>
                  <div className="ingest-meta">{t("working · {{n}}s", { n: elapsed })}</div>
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
              <div className="modal-foot">
                <button className="btn" onClick={cancel}>{t("Cancel")}</button>
              </div>
            </div>
          )}

          {phase === "done" && result && (
            <div>
              <div className="step-line done" style={{ color: "#3f7d5a", fontWeight: 500, marginBottom: 6 }}>
                <Ic.check className="ic" size={17} /> {t("Integrated · touched {{n}} file{{plural}}", { n: result.touched.length, plural: result.touched.length === 1 ? "" : "s" })}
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
              {(result.rawPaths?.length ?? 0) > 1 ? (
                <div className="raw-list">
                  {result.rawPaths!.map((rp, i) => (
                    <button key={i} className="raw-captured" onClick={() => { nav(rp); onClose(); }}>
                      <Ic.file size={13} />
                      <span>{t("Source captured to {{path}}", { path: rp })}</span>
                      <Ic.chevR style={{ marginLeft: "auto", color: "var(--ink-faint)" }} />
                    </button>
                  ))}
                </div>
              ) : result.rawPath && (
                <button className="raw-captured" onClick={() => { nav(result.rawPath!); onClose(); }}>
                  <Ic.file size={13} />
                  <span>{t("Source captured to {{path}}", { path: result.rawPath })}</span>
                  <Ic.chevR style={{ marginLeft: "auto", color: "var(--ink-faint)" }} />
                </button>
              )}
              <div className="modal-foot">
                <button className="btn primary" onClick={onClose}>{t("Done")}</button>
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
                <button className="btn" onClick={() => { setPhase("drop"); setErr(""); }}>{t("Try another")}</button>
                <button className="btn primary" onClick={onClose}>{t("Close")}</button>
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
  scope,
  onScope,
  canScopePage,
}: {
  onClose: () => void;
  items: HistEntry[];
  onUndo: (oid: string) => void;
  loading: boolean;
  scope: "all" | "page";
  onScope: (scope: "all" | "page") => void;
  /** Whether a page is open to scope to (false → only "All changes" is offered). */
  canScopePage: boolean;
}) {
  const { t } = useLocale();
  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.clock size={19} /></div>
          <div>
            <div className="modal-title">{t("History")}</div>
            <div className="modal-sub">{t("Every change is one step, and any step can be undone.")}</div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        {canScopePage && (
          <div className="hist-scope">
            <button className={"hist-pill" + (scope === "all" ? " on" : "")} onClick={() => onScope("all")}>{t("All changes")}</button>
            <button className={"hist-pill" + (scope === "page" ? " on" : "")} onClick={() => onScope("page")}>{t("This page")}</button>
          </div>
        )}
        <div className="modal-body" style={{ maxHeight: 420, overflowY: "auto" }}>
          {loading && <div className="hist-when" style={{ padding: "8px 4px" }}>{t("Loading…")}</div>}
          {!loading && items.length === 0 && (
            <div className="hist-when" style={{ padding: "8px 4px" }}>
              {scope === "page" ? t("No changes to this page yet.") : t("No history yet.")}
            </div>
          )}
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
                {h.maps && <div className="hist-maps"><Ic.pin size={11} /> {h.maps}</div>}
              </div>
              {/* Any operation can be undone: the newest is dropped in place, older ones
                  get an inverse commit that leaves files later operations changed alone.
                  Only the baseline (last item in the all-changes view) is excluded. */}
              {(scope === "page" || i < items.length - 1) && (
                <button className="hist-undo" onClick={() => onUndo(h.oid)}>
                  <Ic.undo size={13} style={{ verticalAlign: -2, marginRight: 3 }} />{t("Undo")}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---- Download a local model (Ollama) ----
// We never bundle or auto-install Ollama (a system app the OS install handles) nor pull
// models for the user; this panel just shows the one-time setup. The picker polls and
// re-enables the model automatically once it's downloaded, so no "I'm done" button.
export function DownloadModal({
  name,
  modelId,
  providerLabel,
  reachable,
  onClose,
}: {
  name: string;
  modelId: string;
  providerLabel: string;
  /** Whether the local daemon is already running (so only the model pull remains). */
  reachable: boolean;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.download size={19} /></div>
          <div>
            <div className="modal-title">{t("Download {{name}}", { name })}</div>
            <div className="modal-sub">
              {t("{{name}} runs locally through {{provider}} — an optional, free download. Set it up once and it'll light up here automatically.", { name, provider: providerLabel })}
            </div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        <div className="modal-body">
          <ol className="dl-steps">
            {!reachable && (
              <li>
                <span>{t("Install Ollama (one time):")}</span>
                <a className="dl-link" href="https://ollama.com/download" target="_blank" rel="noreferrer">
                  ollama.com/download <Ic.arrow size={13} />
                </a>
              </li>
            )}
            <li>
              <span>{reachable ? t("Ollama is running. Pull the model:") : t("Then pull the model:")}</span>
              <code className="dl-cmd">ollama pull {modelId}</code>
            </li>
          </ol>
          <div className="dl-note">
            <Ic.spark size={13} /> {t("Leave this open — {{name}} becomes selectable here the moment the download finishes. Nothing else to click.", { name })}
          </div>
          <div className="modal-foot">
            <button className="btn primary" onClick={onClose}>{t("Done")}</button>
          </div>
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
