/* App shell: routing, hover-preview, chat, ingest, history. */
import React, { useState, useRef } from "react";
import { Ic } from "./icons";
import { Sidebar, Reader, PreviewCard } from "./Reader";
import { AskBar, ChatPane } from "./Chat";
import { IngestModal, HistoryModal, Toast } from "./Modals";
import { WIKI } from "../data/wiki";
import type { Answer, Conversation, Ctx, Entry, HistEntry, Page, ToastState } from "../types";

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

export function App() {
  const [view, setView] = useState(WIKI.home);
  const [chatOpen, setChatOpen] = useState(false);
  const [conv, setConv] = useState<Conversation | null>(null);
  const [preview, setPreview] = useState<{ entry: Entry; rect: DOMRect } | null>(null);
  const [modal, setModal] = useState<"ingest" | "history" | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [activeModel, setActiveModel] = useState(WIKI.defaultModel);
  const [, forceTick] = useState(0);
  const modelName = (id: string) => {
    const m = WIKI.models.find((x) => x.id === id);
    return m ? m.name : id;
  };
  const [hist, setHist] = useState<HistEntry[]>([
    { op: "Ingested “The Coffee Roaster's Companion”", when: "2 days ago", files: "+1 source · 3 pages updated" },
    { op: "Filed answer: “Ideal grind size for V60”", when: "4 days ago", files: "wiki/answers/grind-size-v60.md" },
    { op: "Ingested “SCA Water Quality Standard”", when: "1 week ago", files: "+1 source · 2 pages updated" },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const lookup = (path: string): Entry | null => WIKI.pages[path] || WIKI.sources[path] || null;

  const nav = (path: string) => {
    if (!lookup(path)) return;
    setView(path);
    setPreview(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const showPreview = (target: string, el: HTMLElement | null) => {
    clearTimeout(hoverTimer.current);
    const entry = lookup(target);
    if (!entry || !el) return;
    const rect = el.getBoundingClientRect();
    hoverTimer.current = setTimeout(() => setPreview({ entry, rect }), 280);
  };
  const endPreview = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setPreview(null), 120);
  };

  const ctx: Ctx = { nav, preview: showPreview, previewEnd: endPreview, citeNum: () => "•" };

  const ask = (q: string) => {
    setConv({ q, filed: false, modelName: modelName(activeModel) });
    setChatOpen(true);
  };

  const switchModel = (id: string) => {
    setActiveModel(id);
    setToast({ msg: "Now using " + modelName(id) });
  };

  const addEndpoint = ({ name, endpoint }: { name: string; endpoint: string }) => {
    const id = "custom-" + slug(name);
    if (!WIKI.models.find((m) => m.id === id)) {
      WIKI.models.push({ id, name, provider: "compatible", ctx: endpoint.replace(/^https?:\/\//, ""), local: true, endpoint });
    }
    setActiveModel(id);
    forceTick((n) => n + 1);
    setToast({ msg: "Added " + name + " · now active" });
  };

  const fileAnswer = (ans: Answer) => {
    const path = "wiki/answers/" + slug(ans.fileTitle || "answer") + ".md";
    const page: Page = {
      kind: "answer",
      title: ans.fileTitle || "Answer",
      path,
      meta: {
        sources: ans.sources.length,
        pages: 8,
        updated: "just now",
        from: ans.sources.filter((s) => s.path.startsWith("raw/")).map((s) => s.path),
      },
      body: [
        { t: "lead", c: ans.answer },
        { t: "related", c: ans.sources.filter((s) => WIKI.pages[s.path]).map((s) => ({ link: s.path, text: WIKI.pages[s.path].title })) },
      ],
    };
    WIKI.pages[path] = page;
    setConv((c) => (c ? { ...c, filed: true } : c));
    setHist((h) => [{ op: "Filed answer: “" + (ans.fileTitle || "Answer") + "”", when: "just now", files: path }, ...h]);
    setToast({ msg: "Filed into wiki — a new linked page", action: "View page", target: path });
  };

  const onIngestUndo = () => {
    setToast({ msg: "Ingest reverted — wiki restored" });
  };
  const onHistoryUndo = () => {
    setHist((h) => h.slice(1));
    setModal(null);
    setToast({ msg: "Reverted last change" });
  };

  const page = lookup(view);
  const crumb = view.split("/");

  return (
    <div className="app">
      <Sidebar current={view} nav={nav} onIngest={() => setModal("ingest")} onHistory={() => setModal("history")} />

      <div className="main">
        <div className="topbar">
          <div className="crumb">
            {crumb.map((c, i) => (
              <React.Fragment key={i}>
                {i > 0 && <Ic.chevR size={12} style={{ color: "var(--ink-faint)" }} />}
                {i === crumb.length - 1 ? <b>{c}</b> : <span>{c}</span>}
              </React.Fragment>
            ))}
          </div>
          <div className="topbar-spacer" />
          <button className="icon-btn" title="History & undo" onClick={() => setModal("history")}><Ic.clock size={18} /></button>
          <button className="icon-btn has-badge" title="Ask your wiki" onClick={() => setChatOpen((o) => !o)}>
            <Ic.spark size={18} style={{ color: chatOpen ? "var(--accent)" : undefined }} />
            {conv && !chatOpen && <span className="badge-dot" />}
          </button>
        </div>

        <Reader page={page} ctx={ctx} scrollRef={scrollRef} />

        {!chatOpen && <AskBar onAsk={ask} hidden={false} />}
      </div>

      <ChatPane
        open={chatOpen}
        conv={conv}
        onAsk={ask}
        onFile={fileAnswer}
        nav={nav}
        ctx={ctx}
        onClose={() => setChatOpen(false)}
        activeModel={activeModel}
        onModelChange={switchModel}
        onAddEndpoint={addEndpoint}
      />

      {preview && (
        <div onMouseEnter={() => clearTimeout(hoverTimer.current)}>
          <PreviewCard data={preview} />
        </div>
      )}

      {modal === "ingest" && <IngestModal onClose={() => setModal(null)} onFiled={onIngestUndo} nav={nav} />}
      {modal === "history" && <HistoryModal onClose={() => setModal(null)} items={hist} onUndo={onHistoryUndo} />}

      {toast && (
        <Toast
          msg={toast.msg}
          action={toast.action}
          onAction={() => { if (toast.target) nav(toast.target); setToast(null); }}
          onDone={() => setToast(null)}
        />
      )}
    </div>
  );
}
