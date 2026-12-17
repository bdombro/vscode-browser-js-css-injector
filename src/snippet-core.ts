/** Owns the single shared parser, URL matcher, ordering rule, and bundle compiler. */
import type { RunAt, Snippet, SnippetBundle, SnippetMatchSummary } from "./types";

const METADATA_KEY = /^@(match|exclude|run-at|disabled)\b(?:\s+(.*))?$/i;
const validRunAt = new Set<RunAt>(["document-start", "document-end", "document-idle"]);

/** Parse metadata only from the first leading block of // or /* comments. */
export function parseSnippet(name: string, source: string): Snippet {
  const matches: string[] = [];
  const excludes: string[] = [];
  let disabled = false;
  let runAt: RunAt = "document-end";
  const lines = leadingCommentLines(source);

  for (const rawLine of lines) {
    const line = rawLine.replace(/^\s*(?:\/\/|\/\*+|\*\/?)/, "").trim();
    const match = METADATA_KEY.exec(line);
    if (!match) continue;
    const value = (match[2] ?? "").trim();
    const key = match[1].toLowerCase();
    if (key === "disabled") {
      disabled = true;
    } else if (key === "run-at" && validRunAt.has(value as RunAt)) {
      runAt = value as RunAt;
    } else if (key === "match" || key === "exclude") {
      const values = value.split(",").map((item) => item.trim()).filter(Boolean);
      (key === "match" ? matches : excludes).push(...values);
    }
  }

  return {
    name,
    type: name.toLowerCase().endsWith(".css") ? "css" : "js",
    source,
    matches,
    excludes,
    disabled,
    runAt,
  };
}

function leadingCommentLines(source: string): string[] {
  const text = source.replace(/^\s+/, "");
  if (text.startsWith("/*")) {
    const end = text.indexOf("*/");
    return (end === -1 ? text.slice(2) : text.slice(2, end)).split(/\r?\n/);
  }
  if (!text.startsWith("//")) return [];
  const result: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*\/\//.test(line)) break;
    result.push(line);
  }
  return result;
}

function globRegex(pattern: string): RegExp {
  let result = "^";
  for (const char of pattern) {
    result += char === "*" ? ".*" : char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  return new RegExp(`${result}$`, "i");
}

function explicitPatterns(pattern: string): string[] {
  const result = [pattern];
  const authority = pattern.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/*?]+)(.*)$/i);
  if (!authority) return result;
  const host = authority[2];
  if (!host.startsWith("www.") && !/[*[\]{}]/.test(host) && !host.includes("@")) {
    result.push(`${authority[1]}www.${host}${authority[3]}`);
  }
  return result;
}

/** Match one documented URL pattern, including the bare-host www variant. */
export function matchesUrl(pattern: string, input: string): boolean {
  if (pattern === "*") {
    return /^https?:\/\//i.test(input);
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pattern) || /^[a-z*]+:\/\//i.test(pattern)) {
    return explicitPatterns(pattern).some((item) => globRegex(item).test(input));
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const slash = pattern.indexOf("/");
  const hostPattern = slash === -1 ? pattern : pattern.slice(0, slash);
  const pathPrefix = slash === -1 ? "" : pattern.slice(slash);
  const hostname = hostPattern.toLowerCase();
  const hostMatches =
    hostname === url.hostname.toLowerCase() ||
    url.hostname.toLowerCase().endsWith(`.${hostname}`);
  return hostMatches && (!pathPrefix || `${url.pathname}${url.search}`.startsWith(pathPrefix));
}

/** Return whether a snippet runs, distinguishing exclusions for UI reporting. */
export function snippetMatch(snippet: Pick<Snippet, "disabled" | "matches" | "excludes">, url: string): {
  /** Whether the snippet is enabled and eligible to run on the URL. */
  matches: boolean;
  /** Whether an exclusion pattern vetoed an otherwise matching URL. */
  excluded: boolean;
} {
  if (snippet.disabled || snippet.matches.length === 0) return { matches: false, excluded: false };
  const included = snippet.matches.some((pattern) => matchesUrl(pattern, url));
  const excluded = included && snippet.excludes.some((pattern) => matchesUrl(pattern, url));
  return { matches: included && !excluded, excluded };
}

export function compareSnippetNames(a: Pick<Snippet, "name">, b: Pick<Snippet, "name">): number {
  const left = [...a.name];
  const right = [...b.name];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index].codePointAt(0)! - right[index].codePointAt(0)!;
    if (difference) return difference < 0 ? -1 : 1;
  }
  return left.length - right.length;
}

export function compileBundle(snippets: Snippet[], version: number): SnippetBundle {
  return { version, snippets: snippets.filter((snippet) => !snippet.syntaxError).sort(compareSnippetNames) };
}

export function summarizeMatches(snippets: Snippet[], url: string): SnippetMatchSummary[] {
  return snippets.map((snippet) => {
    const result = snippetMatch(snippet, url);
    return {
      name: snippet.name,
      matches: result.matches ? [url] : [],
      excluded: result.excluded,
    };
  });
}
