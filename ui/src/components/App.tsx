/* App shell: real data flow over the Phase 3.1 API. Loads the page catalog and page
   bodies from the core, streams query answers, files answers, ingests sources, and
   drives undo/history — all through ui/src/api/client.ts. No mock content remains. */
import React, { useState, useRef, useEffect, useCallback } from "react";
import { Ic } from "./icons";
import { Sidebar, Reader, PreviewCard } from "./Reader";
import { newTopicId, useTopics } from "./TopicSwitcher";
import { AskBar, ChatPane } from "./Chat";
import { IngestModal, HistoryModal, DownloadModal, Toast } from "./Modals";
import * as api from "../api/client";
import { mdToBlocks, parseInline, summaryOf } from "../lib/markdown";
import { useLocale } from "../i18n";
import type { Block, Ctx, GapResearchDraft, HistEntry, Model, PreviewEntry, Provider, ToastState, Turn } from "../types";

/** "2 days ago" style relative time from an ISO date. */
function relTime(iso: string, t: (key: string, params?: Record<string, string | number>) => string): string {
  const then = new Date(iso).getTime();
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  const units: [number, string][] = [
    [60, "second"], [60, "minute"], [24, "hour"], [7, "day"], [4.345, "week"], [12, "month"], [Infinity, "year"],
  ];
  let n = secs;
  let label = "second";
  for (const [span, name] of units) {
    if (n < span) { label = name; break; }
    n = Math.floor(n / span);
    label = name;
  }
  if (label === "second" && n < 45) return t("just now");
  return t("{{n}} {{label}}{{plural}} ago", { n, label: t(label), plural: n === 1 ? "" : "s" });
}

export function App() {
  const [pages, setPages] = useState<api.PageSummary[]>([]);
  const [types, setTypes] = useState<api.TopicType[]>([]);
  const [view, setView] = useState<string>("");
  const [curPage, setCurPage] = useState<api.PageContent | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [pageLoading, setPageLoading] = useState(false);

  const [chatOpen, setChatOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextTurnId = useRef(1);
  const [preview, setPreview] = useState<{ entry: PreviewEntry; rect: DOMRect } | null>(null);
  const [modal, setModal] = useState<"ingest" | "history" | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  // Model lineup + which providers have a key — served by the core (§3.3).
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [activeModel, setActiveModel] = useState("");
  // The Importer picks its own model (curated `ingest:true` subset), independent of the
  // chat/query model above.
  const [ingestModel, setIngestModel] = useState("");
  // A not-yet-downloaded local model the user clicked → shows one-time setup instructions.
  const [download, setDownload] = useState<{ name: string; modelId: string; providerLabel: string; reachable: boolean } | null>(null);
  const [gapDraft, setGapDraft] = useState<GapResearchDraft | null>(null);
  const [externalConsent, setExternalConsent] = useState(false);
  const [externalCaps, setExternalCaps] = useState<api.ExternalCapabilitiesResult | null>(null);
  const [externalLoading, setExternalLoading] = useState(false);
  const [externalError, setExternalError] = useState("");
  const [externalSearching, setExternalSearching] = useState<api.ExternalProvider | null>(null);
  const [externalFiling, setExternalFiling] = useState(false);
  const [filingProgress, setFilingProgress] = useState(0);
  const [externalProvider, setExternalProvider] = useState<api.ExternalProvider | null>(null);
  const [recommendationCards, setRecommendationCards] = useState<api.RecommendationCard[]>([]);
  const [selectedRecommendationIds, setSelectedRecommendationIds] = useState<Set<string>>(() => new Set());
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<Set<string>>(() => new Set());
  const [externalRevisePrompt, setExternalRevisePrompt] = useState("");

  const [hist, setHist] = useState<HistEntry[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histScope, setHistScope] = useState<"all" | "page">("all");

  // Topics (workspaces): each is its own backend vault (own pages/git/index). Metadata
  // is client-side (localStorage); the vault is auto-provisioned server-side on first use.
  const topics = useTopics();
  const topicId = topics.activeId;
  // Becomes true after the first catalog load, so the empty-state doesn't flash on boot.
  const [pagesLoaded, setPagesLoaded] = useState(false);
  // User collections (display-only page groupings), loaded per active topic.
  const [collections, setCollections] = useState<api.Collection[]>([]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Cache of fetched page bodies (also feeds the hover-preview summary).
  const cache = useRef<Map<string, api.PageContent>>(new Map());
  const { t, locale, setLocale } = useLocale();

  // Collection edits are read-modify-write on one JSON file server-side, so rapid concurrent
  // calls (e.g. multi-ticking the Add-pages picker) would race and drop writes. Funnel every
  // mutation through a promise chain so each finishes before the next begins.
  const mutChain = useRef<Promise<unknown>>(Promise.resolve());
  const serialize = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = mutChain.current.then(fn, fn);
    mutChain.current = run.then(() => undefined, () => undefined);
    return run as Promise<T>;
  }, []);

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id;
  const usableDefaultModel = (caps: api.ProvidersResult): string => {
    const providerOk = (model: Model) => caps.providers.find((p) => p.id === model.provider)?.configured !== false;
    const modelOk = (model: Model) => !model.local || model.available !== false;
    return caps.models.find((m) => m.id === caps.defaultModel && providerOk(m) && modelOk(m))?.id
      ?? caps.models.find((m) => providerOk(m) && modelOk(m))?.id
      ?? caps.defaultModel;
  };
  const knownPaths = () => new Set(pages.map((p) => p.path));

  const loadPages = useCallback(async (): Promise<api.PageSummary[]> => {
    const { pages: list, types: schemaTypes } = await api.listPages(topicId);
    setPages(list);
    setTypes(schemaTypes ?? []);
    setPagesLoaded(true);
    return list;
  }, [topicId]);

  // Collections (display-only) for the active topic. Absence is non-fatal — the feature
  // is additive, so a failed/empty load just means "no collections yet".
  const loadCollections = useCallback(async () => {
    try {
      const { collections: list } = await api.listCollections(topicId);
      setCollections(list);
    } catch {
      setCollections([]);
    }
  }, [topicId]);

  // Each handler updates state from the server's returned (pruned) listing, so the UI
  // always reflects what's actually persisted. Create returns the new row so the caller
  // can immediately add the current page to it.
  const onCreateCollection = useCallback((name: string): Promise<api.Collection | null> =>
    serialize(async () => {
      try {
        const col = await api.createCollection(name, topicId);
        await loadCollections();
        return col;
      } catch (e) {
        setToast({ msg: t("Couldn't create collection: {{msg}}", { msg: (e as Error).message }) });
        return null;
      }
    }), [topicId, loadCollections, serialize, t]);

  const onRenameCollection = useCallback((id: string, name: string) =>
    serialize(async () => {
      try { setCollections((await api.renameCollection(id, name, topicId)).collections); }
      catch (e) { setToast({ msg: t("Rename failed: {{msg}}", { msg: (e as Error).message }) }); }
    }), [topicId, serialize, t]);

  const onDeleteCollection = useCallback((id: string) =>
    serialize(async () => {
      try { setCollections((await api.deleteCollection(id, topicId)).collections); }
      catch (e) { setToast({ msg: t("Delete failed: {{msg}}", { msg: (e as Error).message }) }); }
    }), [topicId, serialize, t]);

  const onSetMember = useCallback((id: string, path: string, op: "add" | "remove") =>
    serialize(async () => {
      try { setCollections((await api.setCollectionMember(id, path, op, topicId)).collections); }
      catch (e) { setToast({ msg: t("Couldn't update collection: {{msg}}", { msg: (e as Error).message }) }); }
    }), [topicId, serialize, t]);

  const onSetCollectionColor = useCallback((id: string, color: string) =>
    serialize(async () => {
      try { setCollections((await api.setCollectionColor(id, color, topicId)).collections); }
      catch (e) { setToast({ msg: t("Couldn't recolour collection: {{msg}}", { msg: (e as Error).message }) }); }
    }), [topicId, serialize, t]);

  const onReorderCollection = useCallback((id: string, dir: number) =>
    serialize(async () => {
      try { setCollections((await api.reorderCollection(id, dir, topicId)).collections); }
      catch (e) { setToast({ msg: t("Couldn't reorder collection: {{msg}}", { msg: (e as Error).message }) }); }
    }), [topicId, serialize, t]);

  // Rename a raw source file. A real, undoable operation server-side (the file moves,
  // wiki references follow); on success reload the catalog and follow the page to its
  // new path. Serialized because it also rewrites collections.json member paths.
  const onRenameSource = useCallback((path: string, name: string) =>
    serialize(async () => {
      try {
        const r = await api.renameSource(path, name, topicId);
        if (!r.committed) return; // same name — nothing changed
        cache.current.clear();
        await loadPages();
        void loadCollections();
        setView((v) => (v === path ? r.path : v));
        setToast({ msg: t("Renamed to {{name}}", { name: r.path.split("/").pop() ?? r.path }) });
      } catch (e) {
        setToast({ msg: t("Rename failed: {{msg}}", { msg: (e as Error).message }) });
      }
    }), [topicId, serialize, loadPages, loadCollections, t]);

  // Permanently delete a topic: drop the server-side vault, then its client-side metadata.
  // useTopics.deleteTopic falls back to the default topic if the deleted one was active,
  // which re-keys loadPages/loadCollections and reloads the new active topic. The default
  // topic isn't deletable. Order the API call first so a failure leaves the topic intact.
  const onDeleteTopic = useCallback((id: string) => {
    const name = topics.topics.find((t) => t.id === id)?.name ?? "topic";
    void (async () => {
      try {
        await api.deleteTopic(id);
        topics.deleteTopic(id);
        setToast({ msg: t('Deleted "{{name}}"', { name }) });
      } catch (e) {
        setToast({ msg: t("Couldn't delete topic: {{msg}}", { msg: (e as Error).message }) });
      }
    })();
  }, [topics, t]);

  const fetchPage = useCallback(async (path: string): Promise<api.PageContent | null> => {
    const hit = cache.current.get(path);
    if (hit) return hit;
    try {
      const page = await api.getPage(path, topicId);
      cache.current.set(path, page);
      return page;
    } catch {
      return null;
    }
  }, [topicId]);

  // Load the model lineup + key-configuration status for the picker (§3.3).
  useEffect(() => {
    void (async () => {
      try {
        const caps = await api.getProviders();
        setProviders(caps.providers);
        setModels(caps.models);
        setActiveModel((cur) => cur || usableDefaultModel(caps));
        // Empty ingestModel means "use the current chat model"; leave it empty on boot
        // so research filing and manual ingest follow the user's chat picker.
      } catch {
        /* picker stays empty if the capability endpoint is unreachable */
      }
    })();
  }, []);

  // Re-fetch the model lineup (provider keys + local-model availability). Used by the
  // availability poll below; only touches the model/provider lists, not the selection.
  const refreshProviders = useCallback(async () => {
    try {
      const caps = await api.getProviders();
      setProviders(caps.providers);
      setModels(caps.models);
    } catch {
      /* transient — keep the last good snapshot */
    }
  }, []);

  // Auto-detect a local model finishing its download (the user just `ollama pull`ed it).
  // Poll only while the picker / download panel is visible and something's still pending,
  // so it stops on its own once everything local is ready (and never runs when idle).
  const pendingLocal = models.some((m) => m.local && m.available === false);
  useEffect(() => {
    if (!(chatOpen || download) || !pendingLocal) return;
    const t = setInterval(() => { void refreshProviders(); }, 5000);
    return () => clearInterval(t);
  }, [chatOpen, download, pendingLocal, refreshProviders]);

  // When the model the user is waiting on becomes available, close the panel + confirm.
  useEffect(() => {
    if (download && models.some((m) => m.id === download.modelId && m.available)) {
      const { name } = download;
      setDownload(null);
      setToast({ msg: t("{{name}} is ready — select it anytime.", { name }) });
    }
  }, [models, download]);

  const onModelDownload = useCallback((model: Model, reachable: boolean) => {
    setDownload({
      name: model.name,
      modelId: model.id,
      providerLabel: providers.find((p) => p.id === model.provider)?.label ?? model.provider,
      reachable,
    });
  }, [providers]);

  const onResearchGap = useCallback((draft: GapResearchDraft) => {
    setGapDraft(draft);
    setExternalConsent(false);
    setExternalCaps(null);
    setExternalError("");
    setExternalSearching(null);
    setExternalFiling(false);
    setFilingProgress(0);
    setExternalProvider(null);
    setRecommendationCards([]);
    setSelectedRecommendationIds(new Set());
    setExpandedEvidenceIds(new Set());
    setExternalRevisePrompt("");
    setExternalLoading(false);
  }, []);

  const updateGapQuery = useCallback((query: string) => {
    setGapDraft((draft) => draft ? { ...draft, query } : draft);
    setExternalError("");
    setRecommendationCards([]);
    setSelectedRecommendationIds(new Set());
    setExpandedEvidenceIds(new Set());
    setExternalRevisePrompt("");
  }, []);

  const enableExternalSearch = useCallback(() => {
    setExternalConsent(true);
    setExternalCaps(null);
    setExternalError("");
    setExternalLoading(true);
    void api.getExternalCapabilities()
      .then((caps) => setExternalCaps(caps))
      .catch((e) => setExternalError(t("Couldn't check OpenCLI: {{msg}}", { msg: (e as Error).message })))
      .finally(() => setExternalLoading(false));
  }, [t]);

  const runExternalSearch = useCallback((provider: api.ExternalProvider) => {
    if (!gapDraft || externalSearching) return;
    const query = gapDraft.query.trim();
    if (!query) {
      setExternalError(t("Enter a search query first."));
      return;
    }
    setExternalError("");
    setExternalSearching(provider);
    setExternalRevisePrompt("");
    setExternalProvider(provider);
    setRecommendationCards([]);
    setSelectedRecommendationIds(new Set());
    setExpandedEvidenceIds(new Set());
    void api.externalSearch({
      ...gapDraft,
      query,
      provider,
      limit: 5,
      model: activeModel,
    })
      .then((r) => {
        setRecommendationCards(r.cards);
        if (r.synthesisError) setExternalError(t("Recommendation synthesis failed: {{err}}", { err: r.synthesisError }));
        setToast({ msg: t("Found {{n}} {{provider}} result{{plural}}.", { n: r.results.length, provider, plural: r.results.length === 1 ? "" : "s" }) });
      })
      .catch((e) => setExternalError(t("Search failed: {{msg}}", { msg: (e as Error).message })))
      .finally(() => setExternalSearching(null));
  }, [gapDraft, externalSearching, activeModel, t]);

  const toggleRecommendationSelected = useCallback((id: string) => {
    setSelectedRecommendationIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleEvidence = useCallback((id: string) => {
    setExpandedEvidenceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const dismissGapResearch = useCallback(() => {
    setGapDraft(null);
    setExternalCaps(null);
    setExternalError("");
    setExternalSearching(null);
    setExternalFiling(false);
    setFilingProgress(0);
    setExternalProvider(null);
    setRecommendationCards([]);
    setSelectedRecommendationIds(new Set());
    setExpandedEvidenceIds(new Set());
    setExternalRevisePrompt("");
  }, []);

  const fileSelectedRecommendations = useCallback(() => {
    if (!gapDraft || !externalProvider || !selectedRecommendationIds.size || externalFiling) return;
    const cards = recommendationCards.filter((card) => selectedRecommendationIds.has(card.id));
    setExternalError("");
    setExternalFiling(true);
    setFilingProgress(5);
    void api.fileExternalResearch({
      topic: topicId,
      topicName: gapDraft.topic,
      provider: externalProvider,
      query: gapDraft.query,
      context: gapDraft.context,
      cards,
      model: ingestModel || activeModel,
    }, {
      onEvent: () => setFilingProgress((p) => {
        if (p < 30) return 30;
        if (p < 70) return p + 15;
        return p;
      }),
    })
      .then(async (result) => {
        if (!result.committed) {
          setToast({ msg: t("Not filed ({{terminal}}) — nothing added.", { terminal: result.terminal }) });
          return;
        }
        cache.current.clear();
        await loadPages();
        setExternalRevisePrompt(result.revisePrompt);
        setToast({ msg: t("Filed research into wiki — source and summary added"), action: result.page ? t("View page") : undefined, target: result.page });
      })
      .catch((e) => setExternalError(t("Filing failed: {{msg}}", { msg: (e as Error).message })))
      .finally(() => { setExternalFiling(false); setFilingProgress(0); });
  }, [gapDraft, externalProvider, selectedRecommendationIds, externalFiling, recommendationCards, topicId, ingestModel, activeModel, loadPages, t]);

  // Initial load + reload on topic switch (loadPages is keyed by topicId). Page bodies
  // are cached by path, which collides across topics (every vault has wiki/index.md), so
  // clear the cache and reopen the new topic's index.
  useEffect(() => {
    void (async () => {
      cache.current.clear();
      const list = await loadPages();
      const home = list.find((p) => p.kind === "index") ?? list.find((p) => p.group === "wiki") ?? list[0];
      setView(home ? home.path : "");
    })();
  }, [loadPages]);

  // Collections load alongside pages, and reload on topic switch (keyed by topicId).
  useEffect(() => { void loadCollections(); }, [loadCollections]);

  // Whenever the viewed path changes, load + render its markdown.
  useEffect(() => {
    if (!view) return;
    let live = true;
    setPageLoading(true);
    void (async () => {
      const page = await fetchPage(view);
      if (!live) return;
      setCurPage(page);
      setBlocks(page ? mdToBlocks(page.markdown) : []);
      setPageLoading(false);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    })();
    return () => { live = false; };
  }, [view, fetchPage]);

  const nav = useCallback((path: string) => {
    // Only navigate to pages that actually exist (dead wikilinks are inert).
    if (!pages.some((p) => p.path === path)) return;
    setView(path);
    setPreview(null);
  }, [pages]);

  const showPreview = useCallback((target: string, el: HTMLElement | null) => {
    clearTimeout(hoverTimer.current);
    if (!el || !pages.some((p) => p.path === target)) return;
    const rect = el.getBoundingClientRect();
    hoverTimer.current = setTimeout(async () => {
      const meta = pages.find((p) => p.path === target);
      const body = await fetchPage(target);
      setPreview({
        entry: { kind: meta?.kind ?? "page", title: meta?.title ?? target, path: target, summary: body ? summaryOf(body.markdown) : "" },
        rect,
      });
    }, 280);
  }, [pages, fetchPage]);

  const endPreview = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setPreview(null), 120);
  }, []);

  const ctx: Ctx = { nav, preview: showPreview, previewEnd: endPreview, citeNum: () => "•" };

  // ---- query (streamed) ----
  // Appends a turn to the chat thread; prior completed turns ride along as `history` so
  // follow-ups carry context. `reset` starts a fresh conversation (the ambient AskBar).
  const ask = useCallback((q: string, opts?: { reset?: boolean; mode?: "plan" }) => {
    if (turns.some((t) => !t.done)) return; // one answer streams at a time
    setChatOpen(true);
    const id = nextTurnId.current++;
    const prior = opts?.reset ? [] : turns;
    const history = prior
      .filter((t) => t.done && !t.error && t.answerText)
      .slice(-6)
      .map((t) => ({ q: t.q, a: t.answerText }));
    const upd = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    setTurns([...prior, { id, q, mode: opts?.mode, modelName: modelName(activeModel), parts: [], answerText: "", sources: [], grounded: true, done: false, filing: false, filed: false }]);
    void (async () => {
      let acc = "";
      try {
        const result = await api.query(q, {
          model: activeModel,
          topic: topicId,
          history,
          mode: opts?.mode,
          onDelta: (t) => {
            acc += t;
            // answerText streams too, so plan turns can fence-split the raw markdown
            // (the in-thread "drawing the map…" placeholder needs the unparsed text).
            upd({ parts: parseInline(acc), answerText: acc });
          },
        });
        upd({
          parts: parseInline(result.answer),
          answerText: result.answer,
          sources: result.sources,
          grounded: result.grounded,
          done: true,
          // Skill outputs (Phase 13) resolve to download URLs here, so the chat pane
          // renders plain <a href> chips without knowing the active topic.
          artifacts: result.artifacts?.map((a) => ({ name: a.name, url: api.artifactUrl(a.id, topicId) })),
        });
        // Plan turns: surface how many place pages lack stored coordinates, so the
        // user can backfill them (Phase 10) instead of living with schematic pins.
        if (opts?.mode === "plan" && result.grounded) {
          try {
            const { places } = await api.ungeocoded(topicId);
            if (places.length > 0) upd({ ungeocoded: places.length });
          } catch { /* advisory only — a failed count just hides the banner */ }
        }
      } catch (e) {
        upd({ done: true, error: (e as Error).message });
      }
    })();
  }, [turns, activeModel, topicId]);

  // ---- file answer (per turn) ----
  const fileAnswer = useCallback((turnId: number) => {
    const turn = turns.find((t) => t.id === turnId);
    if (!turn || !turn.done || !turn.grounded || turn.filing || turn.filed) return;
    const upd = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === turnId ? { ...t, ...patch } : t)));
    upd({ filing: true });
    void (async () => {
      try {
        const result = await api.fileAnswer(turn.q, turn.answerText, {
          model: activeModel,
          topic: topicId,
          mode: turn.mode, // a plan turn files as a wiki/plans/ Plan page
          // Drive the busy state off real agent activity (mirrors the Importer).
          onEvent: () => upd({ filing: true }),
        });
        if (!result.committed) {
          upd({ filing: false });
          setToast({ msg: t("Not filed ({{terminal}}) — nothing added.", { terminal: result.terminal }) });
          return;
        }
        cache.current.clear();
        await loadPages();
        upd({ filing: false, filed: true, filedPage: result.page });
        setToast({ msg: t("Filed into wiki — a new linked page"), action: result.page ? t("View page") : undefined, target: result.page });
      } catch (e) {
        upd({ filing: false });
        setToast({ msg: t("Filing failed: {{msg}}", { msg: (e as Error).message }) });
      }
    })();
  }, [turns, loadPages, activeModel, topicId, t]);

  // ---- geocode backfill (per plan turn) ----
  // Runs the Phase 10 op: the server recomputes the ungeocoded list and the agent
  // adds Coords lines it is confident of, as one undoable commit. The banner count
  // is refreshed afterwards — the model legitimately skips places it can't pin.
  const geocodeTurn = useCallback((turnId: number) => {
    const turn = turns.find((t) => t.id === turnId);
    if (!turn || turn.geocoding) return;
    const upd = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === turnId ? { ...t, ...patch } : t)));
    upd({ geocoding: true });
    void (async () => {
      try {
        const result = await api.geocodeBackfill({ model: activeModel, topic: topicId });
        if (!result.committed) {
          upd({ geocoding: false, ungeocoded: undefined });
          setToast({ msg: t("No coordinates added — the model wasn't confident of any location.") });
          return;
        }
        cache.current.clear();
        await loadPages();
        const n = result.touched.filter((p) => p.startsWith("wiki/") && p !== "wiki/index.md" && p !== "wiki/log.md").length;
        const { places } = await api.ungeocoded(topicId);
        upd({ geocoding: false, ungeocoded: places.length || undefined });
        setToast({ msg: t("Stored coordinates on {{n}} place{{plural}} — future maps will use them.", { n, plural: n === 1 ? "" : "s" }) });
      } catch (e) {
        upd({ geocoding: false });
        setToast({ msg: t("Geocoding failed: {{msg}}", { msg: (e as Error).message }) });
      }
    })();
  }, [turns, loadPages, activeModel, topicId, t]);

  const switchModel = (id: string) => {
    setActiveModel(id);
    setToast({ msg: t("Now using {{name}}", { name: modelName(id) }) });
  };

  const gapReview = {
    draft: gapDraft,
    consent: externalConsent,
    caps: externalCaps,
    loading: externalLoading,
    error: externalError,
    searching: externalSearching,
    filing: externalFiling,
    filingProgress,
    filingLabel: t("Filing {{n}} finding{{plural}}...", { n: selectedRecommendationIds.size, plural: selectedRecommendationIds.size === 1 ? "" : "s" }),
    provider: externalProvider,
    activeModel,
    models,
    providers,
    cards: recommendationCards,
    selectedIds: selectedRecommendationIds,
    expandedIds: expandedEvidenceIds,
    onQueryChange: updateGapQuery,
    onModelChange: switchModel,
    onModelDownload,
    onConsent: enableExternalSearch,
    onSearch: runExternalSearch,
    onToggleSelected: toggleRecommendationSelected,
    onToggleEvidence: toggleEvidence,
    onFileSelected: fileSelectedRecommendations,
    onRevisePlan: externalRevisePrompt ? () => ask(externalRevisePrompt, { reset: true, mode: "plan" }) : undefined,
    onDismiss: dismissGapResearch,
  };

  // ---- ingest ----
  const runIngest = useCallback(
    async (
      sources: string[],
      opts?: { signal?: AbortSignal; onEvent?: (event: unknown) => void },
    ): Promise<api.IngestResultDto> => {
      const result = await api.ingest(sources, {
        // No dedicated importer model selected (no OpenAI/MiniMax key) ⇒ use the chat model.
        model: ingestModel || activeModel,
        topic: topicId,
        signal: opts?.signal,
        onEvent: opts?.onEvent,
      });
      if (result.committed) {
        cache.current.clear();
        await loadPages();
      }
      return result;
    },
    [loadPages, ingestModel, activeModel, topicId],
  );

  // ---- history + undo ----
  // Trip-map delta → display string: "+2 maps · +7 pins"; zero deltas mean the maps
  // were edited in place (a pin moved/retitled), shown as "maps updated".
  const fmtMapDelta = (d: { maps: number; pins: number }): string => {
    if (!d.maps && !d.pins) return t("maps updated");
    const part = (n: number, word: string) => `${n > 0 ? "+" : ""}${n} ${word}${Math.abs(n) === 1 ? "" : "s"}`;
    return [d.maps ? part(d.maps, t("map")) : "", d.pins ? part(d.pins, t("pin")) : ""].filter(Boolean).join(" · ");
  };

  // `page` scopes the log to commits touching that path (GET /history?page=).
  const loadHistory = useCallback(async (page?: string) => {
    setHistLoading(true);
    try {
      const { commits } = await api.history(page, topicId);
      setHist(commits.map((c) => ({
        oid: c.oid,
        op: c.subject,
        when: relTime(c.date, t),
        files: c.touched.length ? c.touched.join(" · ") : "—",
        ...(c.maps ? { maps: fmtMapDelta(c.maps) } : {}),
      })));
    } finally {
      setHistLoading(false);
    }
  }, [topicId, t]);

  const openHistory = useCallback(() => {
    setHistScope("all");
    setModal("history");
    void loadHistory();
  }, [loadHistory]);

  const setHistoryScope = useCallback((scope: "all" | "page") => {
    setHistScope(scope);
    void loadHistory(scope === "page" ? view : undefined);
  }, [loadHistory, view]);

  const onHistoryUndo = useCallback((oid: string) => {
    void (async () => {
      try {
        const { undone } = await api.undo(topicId, oid);
        setModal(null);
        if (!undone) {
          setToast({ msg: t("Nothing to undo.") });
          return;
        }
        // Older-operation undo: every file it touched was changed again later — nothing reverted.
        if (undone.touched.length === 0) {
          setToast({ msg: t('Nothing reverted — later changes already cover "{{subject}}".', { subject: undone.subject }) });
          return;
        }
        cache.current.clear();
        const list = await loadPages();
        void loadCollections(); // an undo may have removed pages → prune ghost members
        // If the current page was removed by the undo, fall back to the index.
        if (!list.some((p) => p.path === view)) {
          const home = list.find((p) => p.kind === "index") ?? list[0];
          if (home) setView(home.path);
        } else {
          cache.current.delete(view);
          const page = await api.getPage(view, topicId).catch(() => null);
          setCurPage(page);
          setBlocks(page ? mdToBlocks(page.markdown) : []);
        }
        const kept = undone.skipped?.length
          ? t(" ({{n}} file{{plural}} kept — changed since)", { n: undone.skipped.length, plural: undone.skipped.length > 1 ? "s" : "" })
          : "";
        setToast({ msg: t("Reverted: {{subject}}{{kept}}", { subject: undone.subject, kept }) });
      } catch (e) {
        setToast({ msg: t("Undo failed: {{msg}}", { msg: (e as Error).message }) });
      }
    })();
  }, [loadPages, loadCollections, view, topicId, t]);

  const activePages = pages.filter((p) => p.group === "wiki").length;
  const activeSources = pages.filter((p) => p.group === "raw").length;
  // "Empty" = no content yet. The skeleton vault always carries index.md + log.md,
  // so count only real pages/sources — a fresh topic should show the empty-state
  // guidance, not a lone Index row over a "No pages yet" map.
  const emptyTopic = pagesLoaded && !pages.some((p) => p.kind !== "index" && p.kind !== "log");

  // Breadcrumb is topic-aware: active workspace name, then the page path.
  const crumb = [topics.active.name, ...(view ? view.split("/") : [])];

  return (
    <div className="app">
      <Sidebar
        pages={pages}
        types={types}
        current={view}
        nav={nav}
        collections={collections}
        onCreateCollection={onCreateCollection}
        onRenameCollection={onRenameCollection}
        onDeleteCollection={onDeleteCollection}
        onSetMember={onSetMember}
        onSetCollectionColor={onSetCollectionColor}
        onReorderCollection={onReorderCollection}
        onRenameSource={onRenameSource}
        onIngest={() => setModal("ingest")}
        onHistory={openHistory}
        topics={topics.topics}
        activeTopicId={topics.activeId}
        activePages={activePages}
        activeSources={activeSources}
        emptyTopic={emptyTopic}
        onSwitchTopic={(id) => {
          if (id === topicId) return;
          topics.switchTopic(id);
          setTurns([]); // chat is per-topic
          const tp = topics.topics.find((x) => x.id === id);
          if (tp) setToast({ msg: t("Switched to {{name}}", { name: tp.name }) });
        }}
        onRenameTopic={topics.renameTopic}
        onAddTopic={async (name, elements) => {
          // Provision the vault FIRST — its KNOWLEDGE elements become the baseline
          // schema.json — so the catalog fetch after the switch renders the user's
          // defined Knowledge groups. On failure the vault still self-provisions
          // lazily (default knowledge schema) on first use.
          const id = newTopicId();
          try { await api.createTopic(id, elements); } catch { /* lazy fallback */ }
          topics.addTopic(name, id);
          setToast({ msg: t('Created "{{name}}"', { name: name.trim() || "New topic" }) });
        }}
        onSetTopicColor={topics.setTopicColor}
        onDeleteTopic={onDeleteTopic}
      />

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
          <button
            className="icon-btn"
            title={locale === "en" ? "Switch to Chinese" : "切换到英文"}
            onClick={() => setLocale(locale === "en" ? "zh" : "en")}
          >
            <Ic.globe size={18} />
          </button>
          <button className="icon-btn" title={t("History & undo")} onClick={openHistory}><Ic.clock size={18} /></button>
          <button className="icon-btn has-badge" title={t("Ask your wiki")} onClick={() => setChatOpen((o) => !o)}>
            <Ic.spark size={18} style={{ color: chatOpen ? "var(--accent)" : undefined }} />
            {turns.length > 0 && !chatOpen && <span className="badge-dot" />}
          </button>
        </div>

        <Reader
          page={curPage}
          blocks={blocks}
          ctx={ctx}
          scrollRef={scrollRef}
          loading={pageLoading}
          emptyTopic={emptyTopic}
          topicName={topics.active.name}
          topicId={topicId}
          collections={collections}
          onCreateCollection={onCreateCollection}
          onSetMember={onSetMember}
          onRenameSource={onRenameSource}
          onResearchGap={onResearchGap}
          gapReview={gapReview}
        />

        {!chatOpen && <AskBar onAsk={(q) => ask(q, { reset: true })} hidden={false} busy={turns.some((t) => !t.done)} />}
      </div>

      <ChatPane
        open={chatOpen}
        turns={turns}
        pages={pages}
        onAsk={ask}
        onFile={fileAnswer}
        onGeocode={geocodeTurn}
        collections={collections}
        onSetMember={onSetMember}
        topicName={topics.active.name}
        onResearchGap={onResearchGap}
        gapReview={gapReview}
        nav={nav}
        ctx={ctx}
        onClose={() => setChatOpen(false)}
        activeModel={activeModel}
        models={models}
        providers={providers}
        onModelChange={switchModel}
        onModelDownload={onModelDownload}
      />

      {preview && (
        <div onMouseEnter={() => clearTimeout(hoverTimer.current)}>
          <PreviewCard data={preview} />
        </div>
      )}

      {modal === "ingest" && (
        <IngestModal
          onClose={() => setModal(null)}
          runIngest={runIngest}
          nav={nav}
          knownPaths={knownPaths()}
          models={models.filter((m) => m.ingest)}
          providers={providers}
          activeId={ingestModel}
          onPick={setIngestModel}
          chatModel={models.find((m) => m.id === activeModel)}
        />
      )}
      {download && (
        <DownloadModal
          name={download.name}
          modelId={download.modelId}
          providerLabel={download.providerLabel}
          reachable={download.reachable}
          onClose={() => setDownload(null)}
        />
      )}
      {modal === "history" && (
        <HistoryModal
          onClose={() => setModal(null)}
          items={hist}
          onUndo={onHistoryUndo}
          loading={histLoading}
          scope={histScope}
          onScope={setHistoryScope}
          canScopePage={!!view}
        />
      )}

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
