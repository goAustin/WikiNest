/* Topic (workspace) switcher — top of the sidebar.
   Different kinds of knowledge (coffee notes, a trip, a message log…) stay in
   separate topics, each its own self-contained backend vault (own pages, git history
   and search index). Topic metadata (name/colour/order) is client-side (localStorage);
   the vault itself is auto-provisioned server-side the first time a topic is used.
   Switch / rename / recolour / add are all ≤3 steps. */
import React, { useEffect, useRef, useState } from "react";
import { Ic } from "./icons";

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

const STORE_KEY = "llmwiki.topics";
const ACTIVE_KEY = "llmwiki.activeTopic";

/** The built-in schema templates (mirrors src/api/schema.ts TEMPLATES — the server
 *  owns the real types; this is just the picker's display copy). */
export const SCHEMA_TEMPLATES = [
  { id: "knowledge", label: "Knowledge", hint: "Concepts · Entities · Summaries" },
  { id: "travel", label: "Travel", hint: "Locations · Attractions · Cuisine" },
  { id: "message-log", label: "Message log", hint: "People · Events · Key Notes" },
];

function defaultTopic(): Topic {
  return { id: DEFAULT_ID, name: "My Wiki", color: "#3a6ea5" };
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
  /** Returns the new topic's id (the caller provisions its vault server-side). */
  addTopic: (name: string) => string;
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

  const switchTopic = (id: string) => setActiveId(id);
  const renameTopic = (id: string, name: string) =>
    setTopics((ts) => (name.trim() ? ts.map((t) => (t.id === id ? { ...t, name: name.trim() } : t)) : ts));
  const setTopicColor = (id: string, color: string) =>
    setTopics((ts) => ts.map((t) => (t.id === id ? { ...t, color } : t)));
  const addTopic = (name: string): string => {
    const id = "topic-" + Date.now().toString(36);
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
  onAdd: (name: string, template: string) => void;
  onSetColor: (id: string, color: string) => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [rname, setRname] = useState("");
  // Two-step confirm for deletion — destroying a vault is irreversible, unlike rename/recolour.
  const [confirmDel, setConfirmDel] = useState(false);
  const [adding, setAdding] = useState(false);
  const [aname, setAname] = useState("");
  const [atpl, setAtpl] = useState(SCHEMA_TEMPLATES[0].id);
  const btnRef = useRef<HTMLButtonElement>(null);

  const active = topics.find((t) => t.id === activeId) ?? topics[0];

  const toggle = () => {
    if (!open && btnRef.current) setRect(btnRef.current.getBoundingClientRect());
    setOpen((o) => !o);
    setRenaming(null);
    setConfirmDel(false);
    setAdding(false);
    setAname("");
  };
  const choose = (id: string) => { if (id !== activeId) onSwitch(id); setOpen(false); };
  const startRename = (e: React.MouseEvent, t: Topic) => { e.stopPropagation(); setRenaming(t.id); setRname(t.name); setConfirmDel(false); };
  const saveRename = (id: string) => { onRename(id, rname); setRenaming(null); };
  const saveAdd = () => { if (!aname.trim()) return; onAdd(aname.trim(), atpl); setOpen(false); setAdding(false); setAname(""); setAtpl(SCHEMA_TEMPLATES[0].id); };

  let popStyle: React.CSSProperties = {};
  if (rect) {
    let left = rect.left;
    if (left + 268 > window.innerWidth - 12) left = window.innerWidth - 280;
    popStyle = { top: rect.bottom + 6, left };
  }

  return (
    <>
      <div className="topic-kicker">Workspace</div>
      <button ref={btnRef} className="topic-switch" onClick={toggle} title="Switch topic">
        <span className="topic-mark" style={{ background: active.color }}>{active.name.charAt(0)}</span>
        <span className="topic-info">
          <span className="topic-name">{active.name}</span>
          <span className="topic-sub">{activePages} pages · {activeSources} sources</span>
        </span>
        <Ic.chevR className="sw-chev" size={13} style={{ transform: "rotate(90deg)" }} />
      </button>

      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 89 }} onClick={() => setOpen(false)} />
          <div className="topic-pop" style={popStyle}>
            <div className="tp-label">Your topics</div>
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
                        title="Done"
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
                          title="Set colour"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => onSetColor(t.id, c)}
                        />
                      ))}
                    </div>
                    {t.id !== DEFAULT_ID && (
                      <div className="tp-delrow">
                        {confirmDel ? (
                          <>
                            <span className="tp-delq">Delete topic & all its pages?</span>
                            <button
                              className="tp-del-yes"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => { onDelete(t.id); setRenaming(null); setConfirmDel(false); }}
                            >
                              Delete
                            </button>
                            <button
                              className="tp-del-no"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setConfirmDel(false)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            className="tp-del"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setConfirmDel(true)}
                          >
                            <Ic.x size={13} /> Delete topic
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
                    <button className="tp-edit" title="Rename & recolour" onClick={(e) => startRename(e, t)}>
                      <Ic.pencil size={14} />
                    </button>
                  </>
                )}
              </div>
            ))}
            <div className="tp-div" />
            {adding ? (
              <div className="tp-addwrap">
                <div className="tp-addform">
                  <input
                    autoFocus
                    value={aname}
                    placeholder="Topic name…"
                    onChange={(e) => setAname(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveAdd();
                      if (e.key === "Escape") setAdding(false);
                    }}
                  />
                  <button disabled={!aname.trim()} onClick={saveAdd}>Add</button>
                </div>
                {/* How the new topic organizes its pages (the vault's schema template). */}
                <div className="tp-templates">
                  {SCHEMA_TEMPLATES.map((t) => (
                    <button
                      key={t.id}
                      className={"tp-tpl" + (t.id === atpl ? " on" : "")}
                      title={t.hint}
                      onClick={() => setAtpl(t.id)}
                    >
                      <span className="tp-tpl-name">{t.label}</span>
                      <span className="tp-tpl-hint">{t.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <button className="tp-add" onClick={() => setAdding(true)}>
                <span className="tp-mark"><Ic.plus size={15} /></span> New topic
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
