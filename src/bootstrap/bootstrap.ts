/** Owns in-page matching, live CSS reconciliation, JS run guards, and SPA updates. */
import { compileBundle, snippetMatch } from "../snippet-core";
import type { BrowserInjectorApi, RunAt, Snippet, SnippetBundle } from "../types";
import { PageScripts } from "./content-scripts";

declare global {
  /** Browser Injector hooks available once the page bootstrap has run. */
  interface Window {
    /** Page-local update API installed on the first bootstrap evaluation. */
    __browserInjector?: BrowserInjectorApi;
    /** Entry point used by the host to apply a bundle; schedules scripts by default. */
    __browserInjectorBootstrap?: (
      bundle: SnippetBundle,
      runScripts?: boolean,
      functions?: Record<string, () => void>,
    ) => void;
  }
}

/** Per-document injection state shared by repeated bootstrap evaluations. */
interface PageState {
  /** Filenames of scripts already attempted in this document. */
  ran: Set<string>;
  /** Most recently applied bundle, used for navigation and phase changes. */
  bundle: SnippetBundle;
  /** Script filenames awaiting each execution phase. */
  pending: Map<RunAt, string[]>;
  /** Injector-owned stylesheets keyed by snippet filename. */
  sheets: Map<string, CSSStyleSheet>;
  /** Executable snippet functions supplied by the host, keyed by filename. */
  functions: Record<string, () => void>;
}

const stateKey = "__browserInjectorState";
const page = window as unknown as Record<string, unknown>;
const state = (page[stateKey] as PageState | undefined) ?? {
  ran: new Set<string>(),
  bundle: compileBundle([], 0),
  pending: new Map<RunAt, string[]>(),
  sheets: new Map<string, CSSStyleSheet>(),
  functions: {},
};
page[stateKey] = state;
state.sheets ??= new Map<string, CSSStyleSheet>();
state.functions ??= {};

function applyCss(bundle: SnippetBundle): void {
  const matching = bundle.snippets.filter(
    (snippet) => snippet.type === "css" && snippetMatch(snippet, location.href).matches,
  );
  const owned = new Set(state.sheets.values());
  for (const snippet of matching) {
    let sheet = state.sheets.get(snippet.name);
    if (!sheet) {
      sheet = new CSSStyleSheet();
      state.sheets.set(snippet.name, sheet);
    }
    sheet.replaceSync(snippet.source);
    owned.add(sheet);
  }
  const keep = new Set(matching.map((snippet) => snippet.name));
  for (const name of state.sheets.keys()) {
    if (!keep.has(name)) state.sheets.delete(name);
  }
  const pageSheets = Array.from(document.adoptedStyleSheets).filter((sheet) => !owned.has(sheet));
  document.adoptedStyleSheets = [
    ...pageSheets,
    ...matching.map((snippet) => state.sheets.get(snippet.name)!),
  ];
}

function execute(snippet: Snippet): void {
  if (state.ran.has(snippet.name)) return;
  state.ran.add(snippet.name);
  try {
    state.functions[snippet.name]?.();
  } catch (error) {
    console.error(`[Browser Injector] ${snippet.name}`, error);
  }
}

function runAtPhase(phase: RunAt): void {
  for (const name of state.pending.get(phase) ?? []) {
    const snippet = state.bundle.snippets.find((item) => item.name === name);
    if (!snippet || !snippetMatch(snippet, location.href).matches) continue;
    execute(snippet);
  }
  state.pending.delete(phase);
}

function scheduleScripts(bundle: SnippetBundle): void {
  state.pending.clear();
  for (const snippet of bundle.snippets) {
    if (
      snippet.type !== "js" ||
      !snippetMatch(snippet, location.href).matches ||
      state.ran.has(snippet.name)
    ) {
      continue;
    }
    const names = state.pending.get(snippet.runAt) ?? [];
    names.push(snippet.name);
    state.pending.set(snippet.runAt, names);
  }
  runAtPhase("document-start");
  if (document.readyState === "interactive" || document.readyState === "complete") runAtPhase("document-end");
  if (document.readyState === "complete") runAtPhase("document-idle");
}

function update(
  bundle: SnippetBundle,
  runScripts = false,
  functions: Record<string, () => void> = {},
): void {
  state.bundle = bundle;
  state.functions = { ...state.functions, ...functions };
  applyCss(bundle);
  if (runScripts) scheduleScripts(bundle);
}

if (!window.__browserInjector) {
  const scripts = new PageScripts();
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      applyCss(state.bundle);
      runAtPhase("document-end");
    },
    { once: true },
  );
  window.addEventListener("load", () => runAtPhase("document-idle"), { once: true });
  const resync = () => queueMicrotask(() => {
    applyCss(state.bundle);
    scripts.sync();
  });
  window.addEventListener("popstate", resync);
  window.addEventListener("hashchange", resync);
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History[typeof method]>) {
      const result = original.apply(this, args);
      resync();
      return result;
    } as History[typeof method];
  }
  window.__browserInjector = {
    scripts,
    update,
    get version() {
      return state.bundle.version;
    },
  };
}

window.__browserInjectorBootstrap = (bundle, runScripts = true, functions = {}) => {
  window.__browserInjector?.update(bundle, runScripts, functions);
};
