/** Shared contracts for parsed snippets, bundles, targets, and extension messages. */
export type SnippetType = "css" | "js";
export type RunAt = "document-start" | "document-end" | "document-idle";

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

export interface SnippetBundle {
  /** Monotonic value used for diagnostics and page updates. */
  version: number;
  /** Snippets sorted by filename code-point order. */
  snippets: Snippet[];
}

export interface BrowserTarget {
  targetId: string;
  url: string;
  title: string;
}

export interface SnippetMatchSummary {
  name: string;
  matches: string[];
  excluded: boolean;
}

export interface BrowserInjectorApi {
  update: (bundle: SnippetBundle, runScripts?: boolean, functions?: Record<string, () => void>) => void;
  version: number;
}
