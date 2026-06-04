/* LLM-Wiki — mock knowledge base content.
   A personal research wiki on coffee science: concepts, entities, and raw sources.
   The shape mirrors the architecture: wiki/ (LLM-owned) + raw/ (immutable sources).

   This is the static/mock data layer from the design handoff. When the Phase 3.1
   Core↔UI API lands, this module is replaced by real calls (listPages/getPage/
   query/ingest/...) — the component tree stays unchanged. */

import type { Answer, Model, Page, Provider, Source } from "../types";

// ---- Raw sources (immutable; the LLM reads but never edits) ----
const sources: Record<string, Source> = {
  "raw/world-atlas-of-coffee.md": {
    kind: "source",
    title: "The World Atlas of Coffee",
    sourceType: "Book · James Hoffmann",
    added: "Mar 14",
    path: "raw/world-atlas-of-coffee.md",
    summary:
      "Reference book covering origins, processing, roasting and brewing. Primary source for origin and varietal pages.",
  },
  "raw/hoffmann-brew-guide.md": {
    kind: "source",
    title: "The Ultimate V60 Technique",
    sourceType: "Video transcript · YouTube",
    added: "Mar 14",
    path: "raw/hoffmann-brew-guide.md",
    summary:
      "Transcript of a pour-over brewing tutorial. Covers ratio, grind, bloom and water temperature.",
  },
  "raw/rao-roasting.md": {
    kind: "source",
    title: "The Coffee Roaster's Companion",
    sourceType: "Book · Scott Rao",
    added: "Mar 21",
    path: "raw/rao-roasting.md",
    summary:
      "Technical roasting reference. Source for roast development, first crack and roast-level definitions.",
  },
  "raw/sca-water-standard.pdf.md": {
    kind: "source",
    title: "SCA Water Quality Standard",
    sourceType: "PDF · Specialty Coffee Assoc.",
    added: "Mar 28",
    path: "raw/sca-water-standard.pdf.md",
    summary:
      "Specifications for water used in brewing: TDS, hardness, alkalinity and the ideal extraction window.",
  },
};

// ---- Wiki pages (LLM-owned synthesis) ----
// body is an array of blocks rendered by the ReadingPane.
const pages: Record<string, Page> = {
  "wiki/index.md": {
    kind: "index",
    title: "Knowledge Base",
    path: "wiki/index.md",
    meta: { sources: 4, pages: 7, updated: "today" },
    body: [
      { t: "lead", c: "Your wiki is a living synthesis of everything you've added. Browse a concept, follow a link, or ask a question — answers are grounded in your sources and can be filed back as new pages." },
      { t: "h2", c: "Concepts" },
      { t: "cards", c: [
        { to: "wiki/concepts/extraction.md", title: "Coffee Extraction", note: "The 18–22% window and what controls it" },
        { to: "wiki/concepts/roast-levels.md", title: "Roast Levels", note: "Light to dark, and how development shifts flavour" },
      ]},
      { t: "h2", c: "Entities" },
      { t: "cards", c: [
        { to: "wiki/entities/ethiopia.md", title: "Ethiopia", note: "Origin · floral, tea-like, the birthplace of coffee" },
        { to: "wiki/entities/geisha.md", title: "Geisha Varietal", note: "Prized aromatic varietal from Gesha, Ethiopia" },
        { to: "wiki/entities/james-hoffmann.md", title: "James Hoffmann", note: "Author, World Barista Champion 2007" },
      ]},
    ],
  },

  "wiki/concepts/extraction.md": {
    kind: "concept",
    title: "Coffee Extraction",
    path: "wiki/concepts/extraction.md",
    meta: { sources: 4, pages: 7, updated: "2 days ago", from: ["raw/world-atlas-of-coffee.md", "raw/hoffmann-brew-guide.md", "raw/sca-water-standard.pdf.md"] },
    body: [
      { t: "lead", c: [
        "Extraction is the process of dissolving the soluble compounds of ",
        { link: "wiki/concepts/roast-levels.md", text: "roasted coffee" },
        " into water. About 30% of a roasted bean is water-soluble, but only a fraction should actually be dissolved for a balanced cup.",
      ]},
      { t: "h2", c: "The ideal window" },
      { t: "p", c: [
        "The ",
        { link: "raw/sca-water-standard.pdf.md", text: "SCA" },
        " defines an ideal extraction as dissolving ",
        { strong: "18–22%" },
        " of the coffee's mass. Below that the cup is under-developed; above it, harsh compounds dominate.",
        { cite: "raw/sca-water-standard.pdf.md#extraction-window" },
      ]},
      { t: "h2", c: "What controls it" },
      { t: "p", c: "Four levers move extraction up or down: grind size, water temperature, contact time, and the coffee-to-water ratio. Grinding finer or brewing longer pushes extraction up; coarsening or shortening pulls it down." },
      { t: "flag", title: "Sources disagree — brew temperature for light roasts", c: [
        { link: "wiki/entities/james-hoffmann.md", text: "James Hoffmann" },
        " recommends water just off the boil, around 93–96 °C, for most coffees",
        { cite: "raw/hoffmann-brew-guide.md#water-temp" },
        ". But The World Atlas of Coffee notes that some competition brewers use full boiling water for very light roasts to raise extraction.",
        { cite: "raw/world-atlas-of-coffee.md#temperature" },
      ]},
      { t: "h2", c: "Under- vs over-extraction" },
      { t: "p", c: "Under-extracted coffee tastes sour, sharp and salty; over-extracted coffee tastes bitter, hollow and dry. The sweet spot in between is where acidity, sweetness and body balance." },
      { t: "related", c: [
        { link: "wiki/concepts/roast-levels.md", text: "Roast Levels" },
        { link: "wiki/entities/geisha.md", text: "Geisha Varietal" },
        { link: "wiki/entities/ethiopia.md", text: "Ethiopia" },
      ]},
    ],
  },

  "wiki/concepts/roast-levels.md": {
    kind: "concept",
    title: "Roast Levels",
    path: "wiki/concepts/roast-levels.md",
    meta: { sources: 2, pages: 7, updated: "5 days ago", from: ["raw/rao-roasting.md", "raw/world-atlas-of-coffee.md"] },
    body: [
      { t: "lead", c: [
        "Roast level describes how far coffee is taken in the roaster, from light to dark. It is the single biggest factor in a coffee's flavour after origin, and it changes how the bean behaves during ",
        { link: "wiki/concepts/extraction.md", text: "extraction" },
        ".",
      ]},
      { t: "h2", c: "The spectrum" },
      { t: "p", c: [
        "Light roasts are dropped shortly after first crack and preserve origin character — florals, fruit and acidity. Dark roasts push past second crack, trading origin nuance for roast-driven flavours: chocolate, smoke and body.",
        { cite: "raw/rao-roasting.md#development" },
      ]},
      { t: "p", c: [
        "Because lighter roasts are denser and less soluble, they typically need a finer grind and hotter water to reach the same ",
        { link: "wiki/concepts/extraction.md", text: "ideal window" },
        ".",
      ]},
      { t: "related", c: [
        { link: "wiki/concepts/extraction.md", text: "Coffee Extraction" },
        { link: "wiki/entities/ethiopia.md", text: "Ethiopia" },
      ]},
    ],
  },

  "wiki/entities/ethiopia.md": {
    kind: "entity",
    title: "Ethiopia",
    path: "wiki/entities/ethiopia.md",
    meta: { sources: 1, pages: 7, updated: "1 week ago", from: ["raw/world-atlas-of-coffee.md"] },
    body: [
      { t: "lead", c: [
        "Ethiopia is the birthplace of ",
        "Coffea arabica",
        " and one of the most celebrated origins. Coffees here are typically floral, tea-like and brightly acidic.",
      ]},
      { t: "h2", c: "Why it matters" },
      { t: "p", c: [
        "Ethiopian coffees are often grown from thousands of indigenous ",
        { strong: "heirloom" },
        " varietals, including the ancestors of the ",
        { link: "wiki/entities/geisha.md", text: "Geisha varietal" },
        ".",
        { cite: "raw/world-atlas-of-coffee.md#ethiopia" },
      ]},
      { t: "related", c: [
        { link: "wiki/entities/geisha.md", text: "Geisha Varietal" },
      ]},
    ],
  },

  "wiki/entities/geisha.md": {
    kind: "entity",
    title: "Geisha Varietal",
    path: "wiki/entities/geisha.md",
    meta: { sources: 1, pages: 7, updated: "1 week ago", from: ["raw/world-atlas-of-coffee.md"] },
    body: [
      { t: "lead", c: [
        "Geisha (or Gesha) is an aromatic varietal originally collected near Gesha, ",
        { link: "wiki/entities/ethiopia.md", text: "Ethiopia" },
        ", and made famous by farms in Panama. It is prized for intense jasmine and bergamot aromatics.",
      ]},
      { t: "related", c: [
        { link: "wiki/entities/ethiopia.md", text: "Ethiopia" },
      ]},
    ],
  },

  "wiki/entities/james-hoffmann.md": {
    kind: "entity",
    title: "James Hoffmann",
    path: "wiki/entities/james-hoffmann.md",
    meta: { sources: 2, pages: 7, updated: "4 days ago", from: ["raw/world-atlas-of-coffee.md", "raw/hoffmann-brew-guide.md"] },
    body: [
      { t: "lead", c: "James Hoffmann is a coffee author, YouTuber and the 2007 World Barista Champion. He is a primary source in this wiki for brewing technique and origin reference." },
      { t: "related", c: [
        { link: "wiki/concepts/extraction.md", text: "Coffee Extraction" },
      ]},
    ],
  },
};

// ---- Canned chat answers (keyed loosely by question) ----
const answers: Record<string, Answer> = {
  temp: {
    grounded: true,
    // tokens streamed in; objects are inline citations/links
    answer: [
      "For a light roast, your sources point to water just off the boil — roughly ",
      { strong: "93–96 °C" },
      ". ",
      { link: "wiki/entities/james-hoffmann.md", text: "James Hoffmann" },
      " recommends this range for most coffees",
      { cite: "raw/hoffmann-brew-guide.md#water-temp" },
      ". \n\nThere is one disagreement worth knowing: The World Atlas of Coffee notes that some competition brewers go all the way to full boiling water for very light roasts, to push ",
      { link: "wiki/concepts/extraction.md", text: "extraction" },
      " higher",
      { cite: "raw/world-atlas-of-coffee.md#temperature" },
      ". Since light roasts are denser and less soluble, hotter water helps you reach the ",
      { strong: "18–22%" },
      " ideal window.",
    ],
    sources: [
      { path: "raw/hoffmann-brew-guide.md", heading: "Water temperature", title: "The Ultimate V60 Technique" },
      { path: "raw/world-atlas-of-coffee.md", heading: "Temperature", title: "The World Atlas of Coffee" },
      { path: "wiki/concepts/extraction.md", heading: "The ideal window", title: "Coffee Extraction" },
    ],
    fileTitle: "Brew temperature for light roasts",
  },
  refuse: {
    grounded: false,
    answer: [
      "I can't confirm this from your knowledge base — none of your current sources cover cold brew or caffeine content. \n\nIf you add a source on cold brew, I'll be able to answer and link it in.",
    ],
    sources: [],
  },
};

const suggested = [
  "What water temperature should I use for a light roast?",
  "Does cold brew have more caffeine?",
];

// ---- Model providers (thin adapter, one impl per provider; no gateway) ----
// mirrors §3.4: Anthropic / OpenAI / Google + an OpenAI-compatible adapter.
const providers: Provider[] = [
  { id: "anthropic", label: "Anthropic", mono: "A", color: "#c2683f" },
  { id: "openai", label: "OpenAI", mono: "O", color: "#3f7d5a" },
  { id: "google", label: "Google", mono: "G", color: "#3a6ea5" },
  { id: "compatible", label: "OpenAI-compatible", mono: "•", color: "#7a7263" },
];

const models: Model[] = [
  { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic", ctx: "200K context", longContext: true, isDefault: true },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic", ctx: "200K context" },
  { id: "gpt-5", name: "GPT-5", provider: "openai", ctx: "256K context" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai", ctx: "128K context" },
  { id: "gemini-2-5-pro", name: "Gemini 2.5 Pro", provider: "google", ctx: "1M context", longContext: true },
  { id: "gemini-2-5-flash", name: "Gemini 2.5 Flash", provider: "google", ctx: "1M context" },
  { id: "local-llama-3-3", name: "Llama 3.3 70B", provider: "compatible", ctx: "Local · Ollama", local: true, endpoint: "http://localhost:11434/v1" },
];

export const WIKI = {
  sources,
  pages,
  answers,
  suggested,
  home: "wiki/concepts/extraction.md",
  providers,
  models,
  defaultModel: "claude-sonnet-4-5",
};
