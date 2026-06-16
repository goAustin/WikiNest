/* Topic (workspace) switcher — top of the sidebar.
   Different kinds of knowledge (coffee notes, a trip, a message log…) stay in
   separate topics, each its own self-contained backend vault (own pages, git history
   and search index). Topic metadata (name/colour/order) is client-side (localStorage);
   the vault itself is auto-provisioned server-side the first time a topic is used.
   Switch / rename / recolour / add are all ≤3 steps. */
import React, { useEffect, useRef, useState } from "react";
import { Ic } from "./icons";
import { useLocale } from "../i18n";
import { listTopics as listServerTopics } from "../api/client";

export interface Topic {
  id: string;
  name: string;
  color: string;
}

/** The built-in topic id, mapped to the server's `default` vault (migrated legacy wiki). */
export const DEFAULT_ID = "default";

/** Curated, warm-paper-friendly mark colours (white text sits on them). */
export const TOPIC_COLORS = [
  "#c2683f", "#3f7d5a", "#3a6ea5", "#6b5bd1",
  "#b0832c", "#a85470", "#8a5fb0", "#5c6b7a",
];

const STORE_KEY = "wikinest.topics";
const ACTIVE_KEY = "wikinest.activeTopic";

/** One KNOWLEDGE element being defined in the new-topic pop-up (mirrors the API's
 *  shape): the label becomes a sidebar Knowledge group; the rule guides the agent. */
export interface KnowledgeElementDraft {
  label: string;
  rule: string;
}

/** A fresh client-side topic id (the opaque vault id the server provisions under). */
export function newTopicId(): string {
  return "topic-" + Date.now().toString(36);
}

function defaultTopic(): Topic {
  return { id: DEFAULT_ID, name: "My Wiki", color: "#3a6ea5" };
}

function nameFromTopicId(id: string): string {
  if (id === "trips") return "Trips";
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || "New topic";
}

function loadTopics(): Topic[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Topic[];
      if (Array.isArray(parsed) && parsed.some((t) => t.id === DEFAULT_ID)) return parsed;
    }
  } catch {
    /* corrupt store → fall back to a fresh default topic */
  }
  return [defaultTopic()];
}

export interface TopicsApi {
  topics: Topic[];
  activeId: string;
  active: Topic;
  switchTopic: (id: string) => void;
  renameTopic: (id: string, name: string) => void;
  setTopicColor: (id: string, color: string) => void;
  /** Adds + switches to a topic. Pass the id when the caller provisioned the vault
   *  up front (so the catalog fetch on switch sees its schema); generated otherwise. */
  addTopic: (name: string, id?: string) => string;
  deleteTopic: (id: string) => void;
}

/** Owns the topic list + active selection, persisted to localStorage. */
export function useTopics(): TopicsApi {
  const [topics, setTopics] = useState<Topic[]>(loadTopics);
  const [activeId, setActiveId] = useState<string>(() => {
    const saved = localStorage.getItem(ACTIVE_KEY);
    return saved && loadTopics().some((t) => t.id === saved) ? saved : DEFAULT_ID;
  });

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(topics)); } catch { /* quota — non-fatal */ }
  }, [topics]);
  useEffect(() => {
    try { localStorage.setItem(ACTIVE_KEY, activeId); } catch { /* non-fatal */ }
  }, [activeId]);
  useEffect(() => {
    let cancelled = false;
    listServerTopics()
      .then(({ topics: serverTopics }) => {
        if (cancelled) return;
        setTopics((current) => {
          let next = current;
          for (const serverTopic of serverTopics) {
            if (next.some((t) => t.id === serverTopic.id)) continue;
            next = [
              ...next,
              {
                id: serverTopic.id,
                name: nameFromTopicId(serverTopic.id),
                color: TOPIC_COLORS[next.length % TOPIC_COLORS.length],
              },
            ];
          }
          return next;
        });
      })
      .catch(() => {
        /* API unavailable during early dev-server startup — local topics still work. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const switchTopic = (id: string) => setActiveId(id);
  const renameTopic = (id: string, name: string) =>
    setTopics((ts) => (name.trim() ? ts.map((t) => (t.id === id ? { ...t, name: name.trim() } : t)) : ts));
  const setTopicColor = (id: string, color: string) =>
    setTopics((ts) => ts.map((t) => (t.id === id ? { ...t, color } : t)));
  const addTopic = (name: string, id: string = newTopicId()): string => {
    const color = TOPIC_COLORS[topics.length % TOPIC_COLORS.length];
    setTopics((ts) => [...ts, { id, name: name.trim() || "New topic", color }]);
    setActiveId(id);
    return id;
  };
  // Drop the topic's metadata; if it was active, fall back to the built-in default. The
  // built-in default itself is never removable (it's the fallback vault). The server-side
  // vault is deleted separately by the caller (App) via the API.
  const deleteTopic = (id: string) => {
    if (id === DEFAULT_ID) return;
    setTopics((ts) => ts.filter((t) => t.id !== id));
    setActiveId((cur) => (cur === id ? DEFAULT_ID : cur));
  };

  const active = topics.find((t) => t.id === activeId) ?? topics[0];
  return { topics, activeId, active, switchTopic, renameTopic, setTopicColor, addTopic, deleteTopic };
}

export function TopicSwitcher({
  topics,
  activeId,
  activePages,
  activeSources,
  onSwitch,
  onRename,
  onAdd,
  onSetColor,
  onDelete,
}: {
  topics: Topic[];
  activeId: string;
  /** Live page/source counts for the *active* topic (from the loaded catalog). Other
      topics' counts aren't fetched, so only the active row shows them. */
  activePages: number;
  activeSources: number;
  onSwitch: (id: string) => void;
  onRename: (id: string, name: string) => void;
  /** Create the topic from the pop-up's fields; awaited so the pop-up can show progress. */
  onAdd: (name: string, elements: KnowledgeElementDraft[]) => void | Promise<void>;
  onSetColor: (id: string, color: string) => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [rname, setRname] = useState("");
  // Two-step confirm for deletion — destroying a vault is irreversible, unlike rename/recolour.
  const [confirmDel, setConfirmDel] = useState(false);
  // "New topic" opens a dedicated pop-up (name + KNOWLEDGE), not an inline form.
  const [creating, setCreating] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const { t: tr } = useLocale();

  const active = topics.find((t) => t.id === activeId) ?? topics[0];

  const toggle = () => {
    if (!open && btnRef.current) setRect(btnRef.current.getBoundingClientRect());
    setOpen((o) => !o);
    setRenaming(null);
    setConfirmDel(false);
  };
  const choose = (id: string) => { if (id !== activeId) onSwitch(id); setOpen(false); };
  const startRename = (e: React.MouseEvent, t: Topic) => { e.stopPropagation(); setRenaming(t.id); setRname(t.name); setConfirmDel(false); };
  const saveRename = (id: string) => { onRename(id, rname); setRenaming(null); };

  let popStyle: React.CSSProperties = {};
  if (rect) {
    let left = rect.left;
    if (left + 268 > window.innerWidth - 12) left = window.innerWidth - 280;
    popStyle = { top: rect.bottom + 6, left };
  }

  return (
    <>
      <div className="topic-kicker">{tr("Workspace")}</div>
      <button ref={btnRef} className="topic-switch" onClick={toggle} title={tr("Switch topic")}>
        <span className="topic-mark" style={{ background: active.color }}>{active.name.charAt(0)}</span>
        <span className="topic-info">
          <span className="topic-name">{active.name}</span>
          <span className="topic-sub">{tr("{{pages}} pages · {{sources}} sources", { pages: activePages, sources: activeSources })}</span>
        </span>
        <Ic.chevR className="sw-chev" size={13} style={{ transform: "rotate(90deg)" }} />
      </button>

      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 89 }} onClick={() => setOpen(false)} />
          <div className="topic-pop" style={popStyle}>
            <div className="tp-label">{tr("Your topics")}</div>
            {topics.map((t) => (
              <div
                key={t.id}
                className={"tp-item" + (t.id === activeId ? " active" : "") + (renaming === t.id ? " editing" : "")}
                onClick={() => (renaming === t.id ? null : choose(t.id))}
              >
                {renaming === t.id ? (
                  <div className="tp-editor" onClick={(e) => e.stopPropagation()}>
                    <div className="tp-editrow">
                      <span className="tp-mark" style={{ background: t.color }}>{(rname || t.name).charAt(0)}</span>
                      <input
                        className="tp-rename"
                        autoFocus
                        value={rname}
                        onChange={(e) => setRname(e.target.value)}
                        onBlur={() => saveRename(t.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(t.id);
                          if (e.key === "Escape") setRenaming(null);
                        }}
                      />
                      <button
                        className="tp-done"
                        title={tr("Done")}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => saveRename(t.id)}
                      >
                        <Ic.check size={15} />
                      </button>
                    </div>
                    <div className="tp-swatches">
                      {TOPIC_COLORS.map((c) => (
                        <button
                          key={c}
                          className={"tp-sw" + (c === t.color ? " on" : "")}
                          style={{ background: c }}
                          title={tr("Set colour")}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => onSetColor(t.id, c)}
                        />
                      ))}
                    </div>
                    {t.id !== DEFAULT_ID && (
                      <div className="tp-delrow">
                        {confirmDel ? (
                          <>
                            <span className="tp-delq">{tr("Delete topic & all its pages?")}</span>
                            <button
                              className="tp-del-yes"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => { onDelete(t.id); setRenaming(null); setConfirmDel(false); }}
                            >
                              {tr("Delete")}
                            </button>
                            <button
                              className="tp-del-no"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setConfirmDel(false)}
                            >
                              {tr("Cancel")}
                            </button>
                          </>
                        ) : (
                          <button
                            className="tp-del"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setConfirmDel(true)}
                          >
                            <Ic.x size={13} /> {tr("Delete topic")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <span className="tp-mark" style={{ background: t.color }}>{t.name.charAt(0)}</span>
                    <span className="tp-name">{t.name}</span>
                    {t.id === activeId && <Ic.check className="tp-check" size={16} />}
                    <button className="tp-edit" title={tr("Rename & recolour")} onClick={(e) => startRename(e, t)}>
                      <Ic.pencil size={14} />
                    </button>
                  </>
                )}
              </div>
            ))}
            <div className="tp-div" />
            <button className="tp-add" onClick={() => { setOpen(false); setCreating(true); }}>
              <span className="tp-mark"><Ic.plus size={15} /></span> New topic
            </button>
          </div>
        </>
      )}

      {creating && <NewTopicModal onClose={() => setCreating(false)} onCreate={onAdd} />}
    </>
  );
}

/** A blank KNOWLEDGE element row for the pop-up's editor. */
const blankElement = (): KnowledgeElementDraft => ({ label: "", rule: "" });

/* The new-topic pop-up: name the vault and define its KNOWLEDGE elements — they become
   the sidebar's Knowledge groups (and the agent's categorize rules). At least one
   element is required; a Summaries group is always added by the engine. */
function NewTopicModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string, elements: KnowledgeElementDraft[]) => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [elements, setElements] = useState<KnowledgeElementDraft[]>([blankElement()]);
  const [busy, setBusy] = useState(false);
  const { t } = useLocale();

  const filled = elements.filter((e) => e.label.trim());
  const ready = !!name.trim() && filled.length > 0;

  const setElement = (i: number, patch: Partial<KnowledgeElementDraft>) =>
    setElements((es) => es.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  const removeElement = (i: number) => setElements((es) => es.filter((_, j) => j !== i));

  const create = async () => {
    if (!ready || busy) return;
    setBusy(true); // the vault is provisioned before the switch — show that briefly
    try {
      await onCreate(name.trim(), filled);
    } finally {
      onClose();
    }
  };

  return (
    <div className="scrim" onClick={busy ? undefined : onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="mh-ic"><Ic.layers size={19} /></div>
          <div>
            <div className="modal-title">{t("New topic")}</div>
            <div className="modal-sub">
              {t("Name the vault and define its KNOWLEDGE elements — the groups it organizes its pages into.")}
            </div>
          </div>
          <button className="icon-btn modal-x" onClick={onClose}><Ic.x size={17} /></button>
        </div>
        <div className="modal-body">
          <label className="nt-label">{t("Vault name")}</label>
          <input
            className="nt-input"
            autoFocus
            value={name}
            placeholder={t("e.g. Coffee notes")}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
          />

          <label className="nt-label">
            {t("Knowledge elements")} <span className="nt-label-sub">{t("· required — shown as the sidebar's Knowledge groups")}</span>
          </label>
          {elements.map((el, i) => (
            <div className="nt-el" key={i}>
              <input
                value={el.label}
                placeholder={t("Element, e.g. Beans")}
                onChange={(e) => setElement(i, { label: e.target.value })}
              />
              <input
                value={el.rule}
                placeholder={t("What belongs here (guides the agent)")}
                onChange={(e) => setElement(i, { rule: e.target.value })}
              />
              {elements.length > 1 && (
                <button className="nt-el-x" title={t("Remove element")} onClick={() => removeElement(i)}>
                  <Ic.x size={13} />
                </button>
              )}
            </div>
          ))}
          <button className="nt-el-add" onClick={() => setElements((es) => [...es, blankElement()])}>
            <Ic.plus size={13} /> {t("Add element")}
          </button>

          <div className="nt-hint">
            {t("These elements matter: they become the vault's structure, and the agent uses them on every ingest to decide which group each page files under. A Summaries group (one page per ingested source) is always included.")}
          </div>

          <div className="modal-foot">
            <button className="btn" onClick={onClose} disabled={busy}>{t("Cancel")}</button>
            <button className="btn primary" onClick={create} disabled={!ready || busy}>
              {busy ? t("Creating…") : t("Create topic")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
