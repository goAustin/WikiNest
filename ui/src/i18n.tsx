import React, { createContext, useContext, useState, useEffect, useCallback } from "react";

export type Locale = "en" | "zh";

/** Replace {{param}} placeholders with values from `params`. */
function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const val = params[key];
    return val != null ? String(val) : `{{${key}}}`;
  });
}

/* ------------------------------------------------------------------ */
/*  Chinese dictionary — keys are the English source strings.        */
/*  Populated incrementally as we wrap each component's strings.      */
/* ------------------------------------------------------------------ */
const zh: Record<string, string> = {
  // ===== Common / cross-file =====
  "Cancel": "取消",
  "Close": "关闭",
  "Done": "完成",
  "Delete": "删除",
  "Loading…": "加载中…",
  "Download": "下载",
  "Rename": "重命名",
  "Add": "添加",
  "Remove": "移除",
  "Save": "保存",
  "NEW": "新增",
  "UPDATED": "已更新",
  "Model": "模型",
  "Active model": "当前模型",
  "Search again": "重新搜索",
  "Dismiss": "关闭",
  "History & undo": "历史与撤销",
  "Ask your wiki": "询问你的知识库",
  "View page": "查看页面",
  "Undo": "撤销",
  "Remove from queue": "从队列移除",

  // ===== TopicSwitcher.tsx =====
  "Workspace": "工作区",
  "Switch topic": "切换主题",
  "Your topics": "你的主题",
  "Rename & recolour": "重命名与改色",
  "Set colour": "设置颜色",
  "Delete topic & all its pages?": "删除此主题及其所有页面？",
  "Delete topic": "删除主题",
  "New topic": "新主题",
  "Vault name": "存储库名称",
  "e.g. Coffee notes": "例如：咖啡笔记",
  "Knowledge elements": "知识元素",
  "· required — shown as the sidebar's Knowledge groups": "· 必填 — 显示为侧边栏的知识分组",
  "Element, e.g. Beans": "元素，例如：咖啡豆",
  "What belongs here (guides the agent)": "这里属于什么内容（指导AI代理）",
  "Add element": "添加元素",
  "Remove element": "移除元素",
  "Creating…": "正在创建…",
  "Create topic": "创建主题",
  "These elements matter: they become the vault's structure, and the agent uses them on every ingest to decide which group each page files under. A Summaries group (one page per ingested source) is always included.":
    "这些元素很重要：它们构成存储库的结构，AI代理在每次导入时都会用它们来决定每个页面归档到哪个分组。摘要分组（每个导入来源一个页面）始终包含在内。",
  "{{pages}} pages · {{sources}} sources": "{{pages}}个页面 · {{sources}}个来源",
  "Name the vault and define its KNOWLEDGE elements — the groups it organizes its pages into.":
    "命名存储库并定义其知识元素 — 即页面归属的分组。",

  // ===== Modals.tsx =====
  "Add a source": "添加来源",
  "Drop one or more files, or paste a URL / local path. The wiki reads it and updates affected pages.":
    "拖放一个或多个文件，或粘贴URL/本地路径。知识库会读取并更新受影响的页面。",
  "Integrated — one undoable change.": "已完成集成 — 一次可撤销的变更。",
  "Drop files, or click to choose": "拖放文件，或点击选择",
  "Add more, or click to choose": "添加更多，或点击选择",
  "PDF, Office docs, images, ": "PDF、Office文档、图片、",
  ", and more · drop several to batch as one source · processed locally": "等 · 可批量拖入作为一个来源 · 本地处理",
  "Queued · {{n}} file{{plural}}": "已排队 · {{n}}个文件",
  "Clear": "清空",
  "Ingest {{n}} file{{plural}}": "导入{{n}}个文件",
  "https://…  or  /path/to/report.pdf": "https://… 或 /path/to/report.pdf",
  "{{label}} is offline — start it to enable": "{{label}}离线 — 启动它以启用",
  "Reading the source": "读取来源",
  "Integrating into the wiki": "集成到知识库",
  "Committing the change": "提交变更",
  "Try another": "尝试其他",
  "Integrated · touched {{n}} file{{plural}}": "已集成 · 修改了{{n}}个文件",
  "Source captured to {{path}}": "来源已捕获至{{path}}",
  "History": "历史记录",
  "Every change is one step, and any step can be undone.": "每次变更都是一个步骤，任何步骤都可以撤销。",
  "All changes": "所有变更",
  "This page": "当前页面",
  "No changes to this page yet.": "此页面暂无变更。",
  "No history yet.": "暂无历史记录。",
  "Download {{name}}": "下载{{name}}",
  "{{name}} runs locally through {{provider}} — an optional, free download. Set it up once and it'll light up here automatically.":
    "{{name}}通过{{provider}}在本地运行 — 可选免费下载。设置一次后便会在此处自动点亮。",
  "Install Ollama (one time):": "安装Ollama（一次性）：",
  "Then pull the model:": "然后拉取模型：",
  "Ollama is running. Pull the model:": "Ollama正在运行中。拉取模型：",
  "Leave this open — {{name}} becomes selectable here the moment the download finishes. Nothing else to click.":
    "保持此页面打开 — {{name}}下载完成后即可在此处选择。无需其他操作。",
  "Nothing was committed ({{reason}}) — the wiki is unchanged.": "未提交任何内容（{{reason}}）— 知识库未变更。",
  "+{{n}} more": "+{{n}}个更多",
  "working · {{n}}s": "运行中 · {{n}}秒",
  "source": "来源",
  "Remove {{name}}": "移除{{name}}",
  "{{n}} B": "{{n}} B",
  "{{n}} KB": "{{n}} KB",
  "{{n}} MB": "{{n}} MB",

  // ===== Chat.tsx =====
  "Ask your wiki anything…": "向你的知识库提问…",
  "Try asking": "试试问这些",
  "What does this topic cover so far?": "这个主题目前涵盖了什么？",
  "Summarize my most recent source": "总结我最近的来源",
  "Trip plan": "行程计划",
  "Planned from your sources": "根据你的来源规划",
  "Grounded in your sources": "基于你的来源",
  "Planning your trip…": "正在规划你的行程…",
  "Thinking…": "思考中…",
  "Drawing the map…": "正在绘制地图…",
  "Sources · {{n}}": "来源 · {{n}}",
  "Filed into wiki": "已归档到知识库",
  "Filing…": "正在归档…",
  "File into wiki": "归档到知识库",
  "Geocoding…": "正在添加坐标…",
  "Add coordinates": "添加坐标",
  "{{n}} place page{{plural}} ha{{s}} no stored coordinates — their map pins use schematic placement.":
    "{{n}}个地点页面没有存储坐标 — 它们的地图标记只能使用示意位置。",
  "Store coordinates on those pages (one undoable operation)": "在这些页面上存储坐标（一次可撤销操作）",
  "This model is chat-only — switch to a tool-capable model to geocode.": "此模型仅限聊天 — 切换到支持工具的模型以添加坐标。",
  "This model is chat-only — switch to a tool-capable model to file.": "此模型仅限聊天 — 切换到支持工具的模型以归档。",
  "This model is chat-only — switch to a tool-capable model to plan.": "此模型仅限聊天 — 切换到支持工具的模型以规划。",
  "Keep this itinerary as a Plan page you can take on the trip": "将此行程保存为一个可随身携带的计划页面",
  "Keep this answer as a permanent, linked page": "将此答案保存为一个永久的链接页面",
  "Plan a trip": "规划行程",
  "Looks like a trip plan — switch on Plan a trip?": "看起来像旅行计划 — 开启\"规划行程\"？",
  "Looks like a trip plan — switch on": "看起来像旅行计划 — 开启",
  "Describe the trip — destination, days, vibe…": "描述旅程 — 目的地、天数、风格…",
  "Ask a follow-up…": "继续追问…",
  "Turn your saved knowledge into a day-by-day itinerary": "将你保存的知识转化为逐日行程",
  "{{name}} isn't downloaded yet — click for setup": "{{name}}尚未下载 — 点击进行设置",
  "Set {{key}} to enable {{label}}": "设置{{key}}以启用{{label}}",
  "Current chat model": "当前聊天模型",
  "Use your current chat model ({{name}}) for ingest": "使用当前聊天模型（{{name}}）进行导入",
  "LONG-CONTEXT": "长上下文",
  "LOCAL": "本地",
  "CHAT-ONLY": "仅聊天",
  "DOWNLOAD": "待下载",
  "Use {{name}} for research": "使用{{name}}进行研究",
  "set {{key}}": "设置{{key}}",
  "offline": "离线",
  " · {{name}}": " · {{name}}",

  // ===== Reader.tsx =====
  "Knowledge": "知识",
  "Default model": "默认模型",
  "Filing...": "正在归档…",
  "raw": "原始",
  "This topic": "此主题",
  "Filed answer": "归档答案",
  "Source": "来源",
  "Index": "索引",
  "Page": "页面",
  "Search this topic…": "搜索此主题…",
  "Search pages…": "搜索页面…",
  "Collections": "合集",
  "Organized by you · doesn't affect answers": "由你组织 · 不影响答案",
  "Organized by the wiki · read-only": "由知识库组织 · 只读",
  "Expand all": "全部展开",
  "Collapse all": "全部折叠",
  "New collection": "新建合集",
  "Name, e.g. Europe": "名称，例如：欧洲",
  "Empty — ＋ Add pages, or drag here": "空 — ＋ 添加页面，或拖放至此",
  "Drop to add to \"{{name}}\"": "拖放以添加到\"{{name}}\"",
  "Add pages": "添加页面",
  "Manage collection": "管理合集",
  "Colour": "颜色",
  "Move up": "上移",
  "Move down": "下移",
  "Delete collection": "删除合集",
  "Add pages to {{name}}": "添加页面到\"{{name}}\"",
  "No pages match \"{{q}}\".": "没有页面匹配\"{{q}}\"。",
  "{{count}} in \"{{name}}\"": "\"{{name}}\"中有{{count}}个",
  "Remove from collection": "从合集移除",
  "Rename source file": "重命名源文件",
  "Add source": "添加来源",
  "Sources": "来源",
  "· raw": "· 原始",
  "Drop into a collection": "拖放到合集",
  "Already in {{name}}": "已在\"{{name}}\"中",
  "Add to {{name}}": "添加到\"{{name}}\"",
  "In {{name}}": "在\"{{name}}\"中",
  "Expand": "展开",
  "Collapse": "收起",
  "Research this gap": "研究这个空白",
  "Related pages": "相关页面",
  "Select a page from the sidebar.": "从侧边栏选择页面。",
  "Immutable source": "不可变源文件",
  "The wiki reads this file but never edits it.": "知识库会读取此文件但从不编辑它。",
  "Stored coordinates — written at ingest, used to place this page on trip maps":
    "已存储坐标 — 在导入时写入，用于将此页面放置在地图上",
  "Download this plan's day-by-day tables as an Excel workbook": "将此计划的分日表格下载为Excel工作簿",
  "Export to Excel": "导出到Excel",
  "This plan has no day tables to export yet.": "此计划暂无表格可导出。",
  "Couldn't export to Excel: {{msg}}": "导出到Excel失败：{{msg}}",
  "Checking OpenCLI...": "正在检查OpenCLI…",
  "Searching {{provider}}...": "正在搜索{{provider}}…",
  "Search query": "搜索查询",
  "Topic": "主题",
  "Section": "章节",
  "External search can send this query to OpenCLI providers for this browser session.":
    "外部搜索可将此查询发送至OpenCLI提供商（仅限此浏览器会话）。",
  "Enable external search": "启用外部搜索",
  "Available providers": "可用提供商",
  "Show evidence": "显示证据",
  "Hide evidence": "隐藏证据",
  "{{comments}} comments": "{{comments}}条评论",
  "{{score}} score": "{{score}}分",
  "File selected findings ({{n}})": "归档所选发现（{{n}}）",
  "File selected findings": "归档所选发现",
  "Revise plan with new research": "用新研究修订计划",
  "Research LLM": "研究模型",
  "Collection": "合集",
  "Add to…": "添加到…",
  "New collection…": "新建合集…",
  "Create & add": "创建并添加",
  "Rename this source file": "重命名此源文件",
  "Sketch map — no stored coordinates for":
    "示意地图 — 没有存储坐标：",
  ". Ingest a source naming": "。导入一个涉及",
  "this stop": "此地点",
  "these stops": "这些地点",
  ", then ask to revise the plan — once every stop is pinned, this upgrades to a real map.":
    "的来源，然后请求修订计划 — 一旦每个地点都有坐标，即可升级为真实地图。",
  "Real map tiles unavailable right now (offline?) — showing the sketch layout.":
    "真实地图瓦片暂不可用（离线？）— 显示示意布局。",

  // ===== App.tsx =====
  "Switch to Chinese": "切换到中文",
  "Switch to English": "切换到英文",
  "just now": "刚刚",
  "second": "秒",
  "minute": "分钟",
  "hour": "小时",
  "day": "天",
  "week": "周",
  "month": "月",
  "year": "年",
  "{{n}} {{label}}{{plural}} ago": "{{n}}{{label}}前",
  "Couldn't create collection: {{msg}}": "无法创建合集：{{msg}}",
  "Rename failed: {{msg}}": "重命名失败：{{msg}}",
  "Delete failed: {{msg}}": "删除失败：{{msg}}",
  "Couldn't update collection: {{msg}}": "无法更新合集：{{msg}}",
  "Couldn't recolour collection: {{msg}}": "无法更改合集颜色：{{msg}}",
  "Couldn't reorder collection: {{msg}}": "无法重新排序合集：{{msg}}",
  "Renamed to {{name}}": "已重命名为{{name}}",
  "Deleted \"{{name}}\"": "已删除\"{{name}}\"",
  "Couldn't delete topic: {{msg}}": "无法删除主题：{{msg}}",
  "{{name}} is ready — select it anytime.": "{{name}}已就绪 — 随时可以选择。",
  "Couldn't check OpenCLI: {{msg}}": "无法检查OpenCLI：{{msg}}",
  "Enter a search query first.": "请先输入搜索查询。",
  "Found {{n}} {{provider}} result{{plural}}.": "在{{provider}}上找到{{n}}条结果。",
  "Search failed: {{msg}}": "搜索失败：{{msg}}",
  "Recommendation synthesis failed: {{msg}}": "建议合成失败：{{msg}}",
  "Not filed ({{reason}}) — nothing added.": "未归档（{{reason}}）— 无内容添加。",
  "Filed research into wiki — source and summary added": "研究已归档到知识库 — 已添加来源和摘要",
  "Filing failed: {{msg}}": "归档失败：{{msg}}",
  "Filed into wiki — a new linked page": "已归档到知识库 — 一个新链接页面",
  "Nothing to undo.": "没有可撤销的操作。",
  "Nothing reverted — later changes already cover \"{{subject}}\".": "未撤销任何内容 — 后续变更已覆盖\"{{subject}}\"。",
  "Reverted: {{subject}}{{kept}}": "已撤销：{{subject}}{{kept}}",
  "Undo failed: {{msg}}": "撤销失败：{{msg}}",
  "Switched to {{name}}": "已切换到{{name}}",
  "Created \"{{name}}\"": "已创建\"{{name}}\"",
  "Now using {{model}}": "正在使用{{model}}",
  "Filing {{n}} finding{{plural}}...": "正在归档{{n}}条发现…",
  "Stored coordinates on {{n}} place{{plural}} — future maps will use them.": "已存储{{n}}个地点的坐标 — 未来的地图将使用它们。",
  "No coordinates added — the model wasn't confident of any location.": "未添加坐标 — 模型对任何位置都不够确定。",
  "Geocoding failed: {{msg}}": "添加坐标失败：{{msg}}",
  "maps updated": "地图已更新",
  "map": "地图",
  "pin": "标记",
  "{{name}} is empty": "\"{{name}}\"是空的",
  "Drop in a source or ask a question and this workspace will fill up — kept separate from your other topics.":
    "拖入一个来源或提出一个问题，此工作区便会充实起来 — 与你的其他主题相互独立。",
};

const DICT: Record<Locale, Record<string, string> | undefined> = { en: undefined, zh };
const STORAGE_KEY = "wikinest.locale";

function loadLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh") return saved;
  } catch { /* corrupt store — use default */ }
  return "en";
}

function lookup(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = DICT[locale];
  const translated = dict?.[key];
  const template = translated ?? key;
  return interpolate(template, params);
}

export interface LocaleCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const Ctx = createContext<LocaleCtx | null>(null);

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(loadLocale);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, locale); } catch { /* quota — non-fatal */ }
  }, [locale]);

  const setLocale = useCallback((l: Locale) => setLocaleState(l), []);
  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => lookup(locale, key, params),
    [locale],
  );

  return (
    <Ctx.Provider value={{ locale, setLocale, t }}>
      {children}
    </Ctx.Provider>
  );
}

export function useLocale(): LocaleCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useLocale() used outside <LocaleProvider>");
  return ctx;
}
