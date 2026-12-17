/** Hosts the manage webview and translates postMessage actions into workspace file operations. */
import * as vscode from "vscode";
import { join } from "node:path";
import { createSnippetFile } from "../create-snippet-file";
import { snippetMatch, summarizeMatches } from "../snippet-core";
import type { LeaderRequest } from "../leader-lock";
import type { BrowserTarget, Snippet } from "../types";
import type { SnippetStore } from "../store";
import template from "./template.html";

/** Request from the manage webview to the extension host. */
interface ManageMessage {
  /** Action requested by a control in the webview. */
  type: string;
  /** Snippet filename for existing snippets, or the requested name for creation. */
  name?: string;
  /** URL to test or initial match pattern when creating a snippet. */
  value?: string;
  /** Destination filename for rename and duplicate requests. */
  newName?: string;
  /** File kind for creation; defaults to CSS. */
  extension?: "css" | "js";
}

export class ManagePage implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly store: SnippetStore;
  private readonly isLeader: () => boolean;
  private readonly targets: () => Promise<BrowserTarget[]>;
  private readonly leaderRequest: (request: LeaderRequest) => Promise<unknown>;
  private panel?: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    context: vscode.ExtensionContext,
    store: SnippetStore,
    isLeader: () => boolean,
    targets: () => Promise<BrowserTarget[]>,
    leaderRequest: (request: LeaderRequest) => Promise<unknown>,
  ) {
    this.context = context;
    this.store = store;
    this.isLeader = isLeader;
    this.targets = targets;
    this.leaderRequest = leaderRequest;
    this.disposables.push(
      store.onDidChange(() => void this.pushState()),
      store.onDidTransientChange(() => void this.pushState()),
    );
  }

  open(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const firstUse = this.context.globalState.get<boolean>("browserInjector.helpSeen") !== true;
    this.panel = vscode.window.createWebviewPanel(
      "browserInjectorManage",
      "Manage Snippets",
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [vscode.Uri.file(this.context.extensionPath)] },
    );
    this.context.globalState.update("browserInjector.helpSeen", true);
    this.panel.webview.html = this.html(this.panel.webview, firstUse);
    this.panel.webview.onDidReceiveMessage((message: ManageMessage) => void this.handle(message));
    this.panel.onDidDispose(() => {
      this.panel = undefined;
    });
  }

  private async pushState(testUrl?: string): Promise<void> {
    if (!this.panel) return;
    const targets = await this.targets().catch(() => []);
    const summarized = testUrl ? summarizeMatches(this.store.snippets, testUrl) : [];
    await this.panel.webview.postMessage({
      type: "state",
      snippets: this.store.snippets,
      targets,
      leader: this.isLeader(),
      tabMatches: Object.fromEntries(
        this.store.snippets.map((snippet) => [
          snippet.name,
          targets.filter((target) => snippetMatch(snippet, target.url).matches).map((target) => target.title || target.url),
        ]),
      ),
      test: summarized,
      directory: this.store.directory.fsPath,
    });
  }

  private async handle(message: ManageMessage): Promise<void> {
    switch (message.type) {
      case "ready":
        await this.pushState();
        return;
      case "test":
        await this.pushState(message.value);
        return;
      case "new": {
        const extension = message.extension === "js" ? "js" : "css";
        const base =
          message.name?.trim().replace(/[^\w.-]+/g, "-").replace(/\.+$/g, "") || `new-${Date.now()}`;
        const name = base.endsWith(`.${extension}`) ? base : `${base}.${extension}`;
        const uri = this.store.uriFor(name);
        const created = await createSnippetFile(
          uri.fsPath,
          Buffer.from(`/* @match ${message.value || "site.com"} */\n\n`),
        );
        if (!created) {
          await vscode.window.showWarningMessage(`${name} already exists. Choose a different name.`);
          return;
        }
        await vscode.window.showTextDocument(uri);
        return;
      }
      case "open":
        if (message.name) await vscode.window.showTextDocument(this.store.uriFor(message.name));
        return;
      case "toggle": {
        if (!message.name) return;
        const uri = this.store.uriFor(message.name);
        const source = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
        const next = /(^|\n)\s*(?:\/\/|\/\*.*|\*)\s*@disabled\b/m.test(source)
          ? removeDisabled(source)
          : addDisabled(source);
        await vscode.workspace.fs.writeFile(uri, Buffer.from(next));
        return;
      }
      case "rename":
        if (message.name && message.newName) {
          await vscode.workspace.fs.rename(
            this.store.uriFor(message.name),
            this.store.uriFor(message.newName),
            { overwrite: false },
          );
        }
        return;
      case "duplicate": {
        if (!message.name || !message.newName) return;
        const source = await vscode.workspace.fs.readFile(this.store.uriFor(message.name));
        const created = await createSnippetFile(this.store.uriFor(message.newName).fsPath, source);
        if (!created) {
          await vscode.window.showWarningMessage(`${message.newName} already exists. Choose a different name.`);
        }
        return;
      }
      case "delete":
        if (message.name) {
          await vscode.workspace.fs.delete(this.store.uriFor(message.name), { useTrash: true });
        }
        return;
      case "reload":
        await this.leaderRequest({ action: "reload", name: message.name });
        return;
    }
  }

  private html(webview: vscode.Webview, helpOpen: boolean): string {
    const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.file(join(this.context.extensionPath, "dist", "manage.js")),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.file(join(this.context.extensionPath, "dist", "manage.css")),
    );
    const examples = [
      ["site.com", "site.com and its subdomains, http or https"],
      ["site.com/admin", "Pages under /admin on site.com and subdomains"],
      ["https://site.com/*", "site.com and www.site.com over https"],
      ["http*://localhost:*/*", "localhost on any port"],
      ["*", "Every http and https page"],
    ]
      .map(([pattern, description]) => `<tr><td><code>${pattern}</code></td><td>${description}</td></tr>`)
      .join("");
    return template
      .replaceAll("{{nonce}}", nonce)
      .replaceAll("{{webviewCspSource}}", webview.cspSource)
      .replaceAll("{{scriptUri}}", scriptUri.toString())
      .replaceAll("{{styleUri}}", styleUri.toString())
      .replaceAll("{{helpOpen}}", helpOpen ? " open" : "")
      .replace("{{examples}}", examples);
  }

  dispose(): void {
    this.panel?.dispose();
    this.disposables.forEach((item) => item.dispose());
  }
}

function addDisabled(source: string): string {
  if (source.trimStart().startsWith("/*")) {
    const end = source.indexOf("*/");
    if (end >= 0) return `${source.slice(0, end)} * @disabled\n ${source.slice(end)}`;
  }
  const split = source.indexOf("\n");
  return split < 0 ? `// @disabled\n${source}` : `// @disabled\n${source}`;
}

function removeDisabled(source: string): string {
  return source
    .replace(/^[ \t]*(?:\/\/[ \t]*|\/\*[ \t]*|\*[ \t]*)@disabled\b[^\r\n]*(?:\r?\n)?/m, "")
    .replace(/\/\*\s*\*\s*@disabled\s*\*\//m, "/* */");
}
