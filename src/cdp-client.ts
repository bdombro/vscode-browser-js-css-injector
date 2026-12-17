/** Owns raw CDP browser discovery, per-page script registration, and reconnect. */
import * as vscode from "vscode";
import { readFileSync } from "node:fs";
import { snippetMatch } from "./snippet-core";
import { validateSnippet } from "./snippet-validation";
import type { BrowserTarget, Snippet, SnippetBundle } from "./types";

/** Settlement callbacks for a command awaiting a CDP reply. */
interface Pending {
  /** Delivers the command result from the matching reply. */
  resolve: (value: unknown) => void;
  /** Fails the command on a protocol error or disconnect. */
  reject: (reason: Error) => void;
}

/** Subset of CDP TargetInfo used for attachment and tab discovery. */
interface TargetInfo {
  /** Browser-scoped target identifier, distinct from an attached session ID. */
  targetId: string;
  /** CDP target kind; only page targets are eligible for injection. */
  type: string;
  /** Current target URL used to decide whether to attach. */
  url: string;
  /** Browser-reported title shown in the manage view. */
  title: string;
}

/** Injection state for a CDP session attached to a browser target. */
interface AttachedSession {
  /** Latest target metadata received from CDP. */
  target: TargetInfo;
  /** CDP registration to remove before reinstalling, if one has been added. */
  scriptId?: string;
  /** Independent registrations so a snippet save never re-sends add-on bundles. */
  contentScripts: Map<string, { identifier: string; code: string }>;
}

/** Connection and attachment state reported by the client status event. */
export interface CdpStatus {
  /** Whether the browser-level CDP connection is open. */
  connected: boolean;
  /** Browser tabs currently attached for injection. */
  targets: BrowserTarget[];
}

export class CdpClient implements vscode.Disposable {
  private readonly statusEmitter = new vscode.EventEmitter<CdpStatus>();
  private readonly pending = new Map<number, Pending>();
  private readonly sessions = new Map<string, AttachedSession>();
  /** Target IDs with an attach in flight, so back-to-back events don't attach twice. */
  private readonly attaching = new Set<string>();
  private readonly installQueue = new Map<string, Promise<void>>();
  private readonly port: number;
  private readonly bootstrap: string;
  private readonly contentScripts: ReadonlyMap<string, string>;
  private socket?: WebSocket;
  private nextId = 1;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectDelay = 1_000;
  private stopped = false;
  private bundle: SnippetBundle = { version: 0, snippets: [] };
  /** Fires when CDP connectivity or the attached tab list changes. */
  readonly onDidChangeStatus = this.statusEmitter.event;

  constructor(port: number, bootstrapDirectory: vscode.Uri, contentScripts: ReadonlyMap<string, string> = new Map()) {
    this.port = port;
    this.contentScripts = contentScripts;
    this.bootstrap = readFileSync(vscode.Uri.joinPath(bootstrapDirectory, "bootstrap.js").fsPath, "utf8");
  }

  /** Connect to CDP and begin discovering browser targets. */
  start(): void {
    void this.connect();
  }

  /** Replace the active snippets and optionally register them for future page loads. */
  setBundle(bundle: SnippetBundle, register = true): void {
    this.bundle = {
      ...bundle,
      snippets: bundle.snippets.map(validateSnippet).filter((snippet) => !snippet.syntaxError) as Snippet[],
    };
    for (const [sessionId] of this.sessions) {
      if (register) void this.enqueue(sessionId, () => this.installNow(sessionId));
      else void this.evaluateUpdate(sessionId);
    }
  }

  refreshContentScripts(): void {
    for (const sessionId of this.sessions.keys()) {
      void this.enqueue(sessionId, () => this.syncContentScripts(sessionId));
    }
  }

  /** Browser tabs currently attached for injection. */
  get targets(): BrowserTarget[] {
    return [...this.sessions.values()].map(({ target }) => ({
      targetId: target.targetId,
      url: target.url,
      title: target.title,
    }));
  }

  /** Reload attached tabs matched by a snippet, or by any snippet when omitted. */
  async reloadMatching(name?: string): Promise<number> {
    let count = 0;
    const snippet = name ? this.bundle.snippets.find((item) => item.name === name) : undefined;
    for (const [sessionId, { target }] of this.sessions) {
      if (snippet && !snippetMatch(snippet, target.url).matches) continue;
      if (!snippet && !this.bundle.snippets.some((item) => snippetMatch(item, target.url).matches)) continue;
      await this.send("Page.reload", {}, sessionId);
      count++;
    }
    return count;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}/json/version`);
      if (!response.ok) throw new Error(`CDP endpoint returned ${response.status}`);
      const info = (await response.json()) as { webSocketDebuggerUrl?: string };
      if (!info.webSocketDebuggerUrl) throw new Error("No browser WebSocket URL");
      const socket = new WebSocket(info.webSocketDebuggerUrl);
      this.socket = socket;
      socket.addEventListener("open", () => {
        this.reconnectDelay = 1_000;
        void this.send("Target.setDiscoverTargets", { discover: true })
          .then(() => this.emitStatus())
          .catch(() => socket.close());
      });
      socket.addEventListener("message", (event) => this.receive(String(event.data)));
      socket.addEventListener("close", () => this.disconnected());
      socket.addEventListener("error", () => socket.close());
    } catch {
      this.scheduleReconnect();
    }
  }

  private disconnected(): void {
    this.socket = undefined;
    this.sessions.clear();
    for (const pending of this.pending.values()) pending.reject(new Error("CDP disconnected"));
    this.pending.clear();
    this.emitStatus();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10_000);
  }

  private receive(raw: string): void {
    const message = JSON.parse(raw) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    };
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message ?? "CDP command failed"));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === "Target.targetCreated" || message.method === "Target.targetInfoChanged") {
      void this.targetEvent(message.params?.targetInfo as TargetInfo | undefined);
    } else if (message.method === "Target.targetDestroyed") {
      const targetId = message.params?.targetId as string;
      for (const [sessionId, session] of this.sessions) {
        if (session.target.targetId !== targetId) continue;
        this.sessions.delete(sessionId);
      }
      this.emitStatus();
    }
  }

  private async targetEvent(target: TargetInfo | undefined): Promise<void> {
    if (!target) return;
    const existing = [...this.sessions.entries()].find(([, session]) => session.target.targetId === target.targetId);
    if (existing) {
      existing[1].target = target;
      if (!this.isInjectable(target)) {
        this.sessions.delete(existing[0]);
        await this.send("Target.detachFromTarget", { sessionId: existing[0] }).catch(() => undefined);
      }
      this.emitStatus();
      return;
    }
    if (!this.isInjectable(target) || this.attaching.has(target.targetId)) return;
    // Attach on any event: a tab can start on a skipped URL and navigate to a site later.
    this.attaching.add(target.targetId);
    try {
      const result = (await this.send("Target.attachToTarget", {
        targetId: target.targetId,
        flatten: true,
      })) as { sessionId: string };
      const { sessionId } = result;
      this.sessions.set(sessionId, { target, contentScripts: new Map() });
      await this.enqueue(sessionId, async () => {
        await this.installNow(sessionId);
        await this.syncContentScripts(sessionId);
      });
      this.emitStatus();
    } catch {
      // The target may have navigated or closed while it was attaching.
    } finally {
      this.attaching.delete(target.targetId);
    }
  }

  private isInjectable(target: TargetInfo): boolean {
    return (
      target.type === "page" &&
      !/^(?:vscode-file:|vscode-webview:|devtools:)/i.test(target.url)
    );
  }

  private enqueue(sessionId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.installQueue.get(sessionId) ?? Promise.resolve();
    const queued = previous.then(task).catch((error) => {
      if (!this.stopped && this.sessions.has(sessionId)) {
        console.error("[Browser Injector] Script registration failed", error);
      }
    });
    this.installQueue.set(sessionId, queued);
    const cleanup = () => {
      if (this.installQueue.get(sessionId) === queued) this.installQueue.delete(sessionId);
    };
    void queued.then(cleanup, cleanup);
    return queued;
  }

  private async syncContentScripts(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const desired = new Map(this.contentScripts);
    for (const [id, installed] of session.contentScripts) {
      if (desired.get(id) === installed.code) continue;
      await this.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: installed.identifier }, sessionId);
      session.contentScripts.delete(id);
    }
    // A previous leader may have left live effects even when this session is new.
    await this.evaluate(sessionId, `window.__browserInjector?.scripts?.retain(${JSON.stringify([...desired.keys()])})`);
    for (const [id, code] of desired) {
      if (session.contentScripts.has(id)) continue;
      // Replacing the snippet registration can put it after this script on the next load.
      const source = `if (window === window.top && /^https?:$/.test(location.protocol)) {\n${this.bootstrap}\n${code}\n}`;
      const identifier = await this.addScript(sessionId, source);
      session.contentScripts.set(id, { identifier, code });
      await this.evaluate(sessionId, source);
    }
  }

  private async installNow(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await this.send("Page.enable", {}, sessionId);
    if (session.scriptId) {
      await this.send(
        "Page.removeScriptToEvaluateOnNewDocument",
        { identifier: session.scriptId },
        sessionId,
      ).catch(() => undefined);
    }
    const source = this.injectionSource(true);
    session.scriptId = await this.addScript(sessionId, source);
    await this.evaluate(sessionId, source);
  }

  private async addScript(sessionId: string, source: string): Promise<string> {
    const result = await this.send("Page.addScriptToEvaluateOnNewDocument", { source }, sessionId) as {
      identifier: string;
    };
    return result.identifier;
  }

  private async evaluate(sessionId: string, expression: string): Promise<void> {
    const { exceptionDetails } = await this.send("Runtime.evaluate", { expression }, sessionId) as {
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }

  private async evaluateUpdate(sessionId: string): Promise<void> {
    await this.send("Runtime.evaluate", { expression: this.injectionSource(false) }, sessionId).catch(
      () => undefined,
    );
  }

  private injectionSource(runScripts: boolean): string {
    const functions = this.bundle.snippets
      .filter((snippet) => snippet.type === "js")
      .map((snippet) => `${JSON.stringify(snippet.name)}:function(){\n${snippet.source}\n}`)
      .join(",");
    return `${this.bootstrap}\n;globalThis.__browserInjectorBootstrap?.(${JSON.stringify(
      this.bundle,
    )},${runScripts},{${functions}});`;
  }

  private send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP is disconnected"));
    }
    const id = this.nextId++;
    const message = JSON.stringify({
      id,
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket!.send(message);
    });
  }

  private emitStatus(): void {
    this.statusEmitter.fire({
      connected: this.socket?.readyState === WebSocket.OPEN,
      targets: this.targets,
    });
  }

  dispose(): void {
    this.stopped = true;
    this.sessions.clear();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.statusEmitter.dispose();
  }
}
