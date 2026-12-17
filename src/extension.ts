/** Activates the UI host components, elects a CDP owner, and registers public commands. */
import * as vscode from "vscode";
import { createSnippetFile } from "./create-snippet-file";
import { CdpClient } from "./cdp-client";
import { checkId, ContentScripts, type BrowserInjector } from "./content-scripts";
import { LeaderLock, type LeaderRequest } from "./leader-lock";
import { leaderSocketPath } from "./leader-socket";
import { ManagePage } from "./manage/manage-host";
import { configuredPort, enableDebuggingPort, snippetsDirectory, userSnippetsDirectory } from "./port-config";
import { snippetMatch } from "./snippet-core";
import { SnippetStore } from "./store";
import { SnippetTreeProvider } from "./tree";
import type { BrowserTarget, SnippetBundle } from "./types";

let client: CdpClient | undefined;
let leader: LeaderLock;
let store: SnippetStore;
let statusItem: vscode.StatusBarItem;
const scripts = new ContentScripts(() => client?.refreshContentScripts());

export async function activate(context: vscode.ExtensionContext): Promise<BrowserInjector> {
  await vscode.workspace.fs.createDirectory(context.globalStorageUri);
  const output = vscode.window.createOutputChannel("Browser Injector");
  store = new SnippetStore(snippetsDirectory());
  await store.start();

  leader = new LeaderLock(
    leaderSocketPath(context.globalStorageUri.fsPath),
    async (request) => handleLeaderRequest(request),
    (message) => output.appendLine(message),
  );
  await leader.start();

  const manager = new ManagePage(
    context,
    store,
    () => leader.isLeader,
    async () => requestTargets(),
    async (request) => requestLeader(request),
  );
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  statusItem.show();
  updateStatus();

  context.subscriptions.push(
    store,
    leader,
    manager,
    statusItem,
    output,
    vscode.window.registerTreeDataProvider("browserInjector.snippets", new SnippetTreeProvider(store)),
    vscode.commands.registerCommand("browserInjector.manage", () => manager.open()),
    vscode.commands.registerCommand("browserInjector.enableDebuggingPort", enableDebuggingPort),
    vscode.commands.registerCommand("browserInjector.editSnippetForOpenTab", editForOpenTab),
    vscode.commands.registerCommand("browserInjector.newSnippetForOpenTab", () => createForOpenTab()),
    vscode.commands.registerCommand("browserInjector.reloadMatchingTabs", reloadMatchingTabs),
    leader.onDidChange((isLeader) => {
      if (isLeader) void startClient(context);
      else stopClient();
      updateStatus();
    }),
    store.onDidChange((bundle) => sendBundle(bundle, true)),
    store.onDidTransientChange((bundle) => sendBundle(bundle, false)),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("browserInjector.port") ||
        event.affectsConfiguration("browserInjector.snippetsDir")
      ) {
        void vscode.window.showInformationMessage(
          "Browser Injector configuration changed. Reload the VS Code window to apply it.",
          "Reload Window",
        ).then((choice) => {
          if (choice) void vscode.commands.executeCommand("workbench.action.reloadWindow");
        });
      }
    }),
  );
  if (leader.isLeader) await startClient(context);
  const configRoot = userSnippetsDirectory();
  return {
    getConfigDirectory(id) {
      checkId(id);
      return vscode.Uri.joinPath(configRoot, "extensions", id);
    },
    registerContentScript: (script) => scripts.register(script),
  };
}

async function startClient(context: vscode.ExtensionContext): Promise<void> {
  stopClient();
  const port = await configuredPort();
  if (!port) {
    updateStatus();
    return;
  }
  client = new CdpClient(port, vscode.Uri.joinPath(context.extensionUri, "dist"), scripts.current);
  client.start();
  client.setBundle(store.bundle);
  client.onDidChangeStatus(() => updateStatus());
  updateStatus();
  context.subscriptions.push(client);
}

function stopClient(): void {
  client?.dispose();
  client = undefined;
}

async function handleLeaderRequest(request: LeaderRequest): Promise<unknown> {
  if (!leader.isLeader) return { error: "Not leader" };
  if (request.action === "targets") return client?.targets ?? [];
  if (request.action === "reload") return client?.reloadMatching(request.name) ?? 0;
  if (request.action === "bundle") {
    client?.setBundle(request.bundle, request.name !== "transient");
    return true;
  }
  return null;
}

async function requestLeader(request: LeaderRequest): Promise<unknown> {
  if (leader.isLeader) return handleLeaderRequest(request);
  return leader.request(request).catch(() => null);
}

async function requestTargets(): Promise<BrowserTarget[]> {
  if (leader.isLeader) return client?.targets ?? [];
  const result = await requestLeader({ action: "targets" });
  return Array.isArray(result) ? (result as BrowserTarget[]) : [];
}

function sendBundle(bundle: SnippetBundle, persistent: boolean): void {
  if (leader.isLeader) client?.setBundle(bundle, persistent);
  else void requestLeader({ action: "bundle", name: persistent ? "persistent" : "transient", bundle });
}

/** Pick an attached tab, skipping the prompt when only one is open. */
async function pickTab(placeHolder: string): Promise<BrowserTarget | undefined> {
  const targets = await requestTargets();
  if (!targets.length) {
    void vscode.window.showInformationMessage("No attached integrated-browser tabs are available.");
    return;
  }
  if (targets.length === 1) return targets[0];
  const selected = await vscode.window.showQuickPick(
    targets.map((target) => ({ label: target.title || target.url, description: target.url, target })),
    { placeHolder },
  );
  return selected?.target;
}

async function createForOpenTab(target?: BrowserTarget): Promise<void> {
  target ??= await pickTab("Choose the open tab to match");
  if (!target) return;
  const extension = await vscode.window.showQuickPick(["CSS", "JavaScript"], {
    placeHolder: "Snippet type",
  });
  if (!extension) return;
  const host = new URL(target.url).hostname.replace(/^www\./, "");
  const name = await vscode.window.showInputBox({
    title: "New Browser Injector Snippet",
    value: `${host}.${extension === "CSS" ? "css" : "js"}`,
    validateInput: (value) => (/\.(?:css|js)$/i.test(value) ? undefined : `Name must end in .css or .js`),
  });
  if (!name) return;
  const uri = store.uriFor(name);
  const created = await createSnippetFile(
    uri.fsPath,
    Buffer.from(`/* @match ${host} */\n\n`),
  );
  await vscode.window.showTextDocument(uri);
  if (!created) {
    void vscode.window.showInformationMessage(`${name} already exists, so it was opened instead.`);
  } else if (name.toLowerCase().endsWith(".js")) {
    void vscode.window.showInformationMessage("JavaScript snippets apply on the next page load.");
  }
}

async function editForOpenTab(): Promise<void> {
  const target = await pickTab("Choose the open tab whose snippets to edit");
  if (!target) return;
  // Include disabled snippets so they can be found and turned back on.
  const matching = store.snippets.filter((snippet) => snippetMatch({ ...snippet, disabled: false }, target.url).matches);
  if (!matching.length) return createForOpenTab(target);
  const newItem = { label: "$(add) New snippet for this tab…", snippet: undefined };
  const selected = await vscode.window.showQuickPick(
    [
      ...matching.map((snippet) => ({
        label: snippet.name,
        description: [snippet.disabled && "disabled", snippet.syntaxError && "syntax error"].filter(Boolean).join(", "),
        detail: snippet.matches.join(", "),
        snippet,
      })),
      newItem,
    ],
    { placeHolder: `Snippets matching ${target.url}` },
  );
  if (!selected) return;
  if (!selected.snippet) return createForOpenTab(target);
  await vscode.window.showTextDocument(store.uriFor(selected.snippet.name));
}

async function reloadMatchingTabs(): Promise<void> {
  const selected = await vscode.window.showQuickPick(
    [
      { label: "All matching tabs", name: undefined },
      ...store.snippets.map((snippet) => ({ label: snippet.name, name: snippet.name })),
    ],
    { placeHolder: "Reload tabs matching this snippet" },
  );
  if (!selected) return;
  const result = await requestLeader({ action: "reload", name: selected.name });
  if (typeof result === "number") {
    void vscode.window.showInformationMessage(`Reloaded ${result} matching tab${result === 1 ? "" : "s"}.`);
  }
}

function updateStatus(): void {
  if (!statusItem) return;
  if (!leader?.isLeader) {
    statusItem.text = "$(organization) Browser Injector: managed by another window";
    statusItem.tooltip = "Another VS Code window owns the DevTools connection.";
    statusItem.command = "browserInjector.manage";
    return;
  }
  const targetCount = client?.targets.length ?? 0;
  statusItem.command = "browserInjector.manage";
  if (!client) {
    statusItem.text = "$(warning) Browser Injector: no debug port";
    statusItem.tooltip = "Set up the VS Code remote debugging port.";
    statusItem.command = "browserInjector.enableDebuggingPort";
  } else if (targetCount) {
    statusItem.text = `$(broadcast) Browser Injector: ${targetCount} tab${targetCount === 1 ? "" : "s"}`;
    statusItem.tooltip = "Connected to VS Code integrated-browser tabs.";
  } else {
    statusItem.text = "$(debug-disconnect) Browser Injector: connecting";
    statusItem.tooltip = "Waiting for the local DevTools port and browser tabs.";
  }
}

export function deactivate(): void {
  stopClient();
}

export { CdpClient } from "./cdp-client";
