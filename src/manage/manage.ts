/** Runs the manage-page UI; all mutations are sent to the extension host by postMessage. */
import type { BrowserTarget, Snippet, SnippetMatchSummary } from "../types";

/** Snapshot sent by the host to render the manage view. */
interface StateMessage {
  /** Message tag used to distinguish snapshots from other window messages. */
  type: "state";
  /** Snippets available to manage, including disabled and invalid files. */
  snippets: Snippet[];
  /** Browser tabs currently attached for injection. */
  targets: BrowserTarget[];
  /** Whether this window owns the browser connection. */
  leader: boolean;
  /** Matching attached tab titles or URLs, keyed by snippet filename. */
  tabMatches: Record<string, string[]>;
  /** Per-snippet results for the tested URL, or empty when no URL was tested. */
  test: SnippetMatchSummary[];
  /** Local filesystem path of the snippets folder. */
  directory: string;
}

/** Subset of the VS Code webview bridge used by the manage view. */
interface VsCodeApi {
  /** Sends a request to the extension host without awaiting a response. */
  postMessage(message: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();
let state: StateMessage | undefined;

const body = document.querySelector<HTMLTableSectionElement>("#snippets")!;
const status = document.querySelector<HTMLElement>("#status")!;
const urlInput = document.querySelector<HTMLInputElement>("#test-url")!;

window.addEventListener("message", (event: MessageEvent<StateMessage>) => {
  if (event.data.type !== "state") return;
  state = event.data;
  render();
});

document.querySelector("#test")!.addEventListener("click", testUrl);
urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") testUrl();
});
document.querySelector("#new")!.addEventListener("click", () => {
  const name = prompt("Snippet name (without extension)", "site-customization");
  if (!name) return;
  const extension = prompt("Type: css or js", "css") === "js" ? "js" : "css";
  vscode.postMessage({ type: "new", name, extension, value: urlInput.value || patternFor(state?.targets[0]?.url) });
});

function testUrl(): void {
  const value = urlInput.value || state?.targets[0]?.url || "";
  if (value) urlInput.value = value;
  vscode.postMessage({ type: "test", value });
}

function render(): void {
  if (!state) return;
  status.textContent = state.leader
    ? `${state.targets.length} attached tab${state.targets.length === 1 ? "" : "s"} · ${state.directory}`
    : `Managed by another window · ${state.directory}`;
  body.replaceChildren();
  const test = new Map(state.test.map((item) => [item.name, item]));
  for (const snippet of state.snippets) {
    const tr = document.createElement("tr");
    if (snippet.syntaxError) tr.classList.add("syntax-error");
    const result = test.get(snippet.name);
    if (result?.matches.length) tr.classList.add("matched");
    if (result?.excluded) tr.classList.add("excluded");
    tr.append(
      cell(snippet.name),
      cell(snippet.type.toUpperCase()),
      patternsCell(snippet),
      cell(
        state.leader
          ? matchingTabs(snippet.name)
          : "Managed by another window",
      ),
      cell(snippet.syntaxError ? `Error: ${snippet.syntaxError}` : snippet.disabled ? "Off" : "On"),
      actionCell(snippet),
    );
    body.append(tr);
  }
}

function cell(value: string): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = value;
  return td;
}

function patternsCell(snippet: Snippet): HTMLTableCellElement {
  const td = document.createElement("td");
  td.append(document.createTextNode(snippet.matches.join(", ") || "—"));
  if (snippet.excludes.length) {
    const span = document.createElement("span");
    span.className = "exclude";
    span.textContent = `Exclude: ${snippet.excludes.join(", ")}`;
    td.append(span);
  }
  return td;
}

function matchingTabs(name: string): string {
  const matches = state?.tabMatches[name] ?? [];
  return matches.length ? matches.join(", ") : "No matching tabs";
}

function actionCell(snippet: Snippet): HTMLTableCellElement {
  const td = document.createElement("td");
  const actions: Array<[string, string, (() => void) | undefined]> = [
    ["Open", "Open", () => vscode.postMessage({ type: "open", name: snippet.name })],
    [snippet.disabled ? "Enable" : "Disable", "Toggle", () => vscode.postMessage({ type: "toggle", name: snippet.name })],
    ["Rename", "Rename", () => rename(snippet)],
    ["Duplicate", "Duplicate", () => duplicate(snippet)],
    ["Reload", "Reload tabs", () => vscode.postMessage({ type: "reload", name: snippet.name })],
    ["Delete", "Delete", () => {
      if (confirm(`Move ${snippet.name} to trash?`)) vscode.postMessage({ type: "delete", name: snippet.name });
    }],
  ];
  for (const [label, title, action] of actions) {
    const button = document.createElement("button");
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", () => action?.());
    td.append(button);
  }
  return td;
}

function rename(snippet: Snippet): void {
  const newName = prompt("New filename", snippet.name);
  if (newName && newName !== snippet.name) vscode.postMessage({ type: "rename", name: snippet.name, newName });
}

function duplicate(snippet: Snippet): void {
  const dot = snippet.name.lastIndexOf(".");
  const suggested = `${snippet.name.slice(0, dot)}-copy${snippet.name.slice(dot)}`;
  const newName = prompt("Duplicate filename", suggested);
  if (newName) vscode.postMessage({ type: "duplicate", name: snippet.name, newName });
}

function patternFor(url?: string): string {
  if (!url) return "site.com";
  try {
    return new URL(url).hostname;
  } catch {
    return "site.com";
  }
}

vscode.postMessage({ type: "ready" });
