/** Presents parsed files in the Browser Injector sidebar and opens them as normal documents. */
import * as vscode from "vscode";
import type { SnippetStore } from "./store";
import type { Snippet } from "./types";

export class SnippetTreeProvider implements vscode.TreeDataProvider<Snippet> {
  private readonly store: SnippetStore;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(store: SnippetStore) {
    this.store = store;
    store.onDidChange(() => this.emitter.fire());
    store.onDidTransientChange(() => this.emitter.fire());
  }

  getTreeItem(snippet: Snippet): vscode.TreeItem {
    const item = new vscode.TreeItem(snippet.name);
    item.description = snippet.syntaxError ? "syntax error" : snippet.disabled ? "disabled" : snippet.type.toUpperCase();
    item.tooltip = snippet.syntaxError ?? `${snippet.matches.length} match pattern(s)`;
    item.command = {
      command: "vscode.open",
      title: "Open Snippet",
      arguments: [this.store.uriFor(snippet.name)],
    };
    item.iconPath = new vscode.ThemeIcon(
      snippet.syntaxError ? "error" : snippet.disabled ? "circle-slash" : snippet.type === "css" ? "paintcan" : "symbol-method",
    );
    return item;
  }

  getChildren(element?: Snippet): Snippet[] {
    return element ? [] : this.store.snippets;
  }
}
