/** Shared contracts for parsed snippets, bundles, targets, and extension messages. */
export type SnippetType = "css" | "js";
export type RunAt = "document-start" | "document-end" | "document-idle";

/** Parsed snippet file and its eligibility for page injection. */
export interface Snippet {
  /** File basename and stable in-page style identity. */
  name: string;
  /** File kind inferred from its extension. */
  type: SnippetType;
  /** Complete source text, including the metadata comment. */
  source: string;
  /** Patterns from repeatable or comma-separated @match lines. */
  matches: string[];
  /** Patterns from repeatable or comma-separated @exclude lines. */
  excludes: string[];
  /** True when a header contains the @disabled flag. */
  disabled: boolean;
  /** JS execution phase. */
  runAt: RunAt;
  /** Host-side JavaScript syntax error; invalid JS is retained for UI diagnostics only. */
  syntaxError?: string;
}

/** Versioned snapshot of snippets applied together in the browser. */
export interface SnippetBundle {
  /** Monotonic value used for diagnostics and page updates. */
  version: number;
  /** Snippets sorted by filename code-point order. */
  snippets: Snippet[];
}

/** Attached browser tab as exposed to extension commands and views. */
export interface BrowserTarget {
  /** CDP identifier for this browser tab. */
  targetId: string;
  /** Current page URL. */
  url: string;
  /** Page title reported by Chromium. */
  title: string;
}

/** Result of testing one snippet against a URL in the manage view. */
export interface SnippetMatchSummary {
  /** Snippet filename. */
  name: string;
  /** Input URL when the snippet matches; empty otherwise. */
  matches: string[];
  /** Whether an exclusion pattern rejected the URL. */
  excluded: boolean;
}

/** Page-local API used by the host to update injected snippets. */
export interface BrowserInjectorApi {
  /** Live add-ons are managed separately from run-once snippets. */
  scripts: import("./bootstrap/content-scripts").PageScripts;
  /** Apply a bundle and optionally run matching JavaScript snippets. */
  update: (bundle: SnippetBundle, runScripts?: boolean, functions?: Record<string, () => void>) => void;
  /** Version of the bundle currently applied to this page. */
  version: number;
}
