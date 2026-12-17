/** Host-side registrations survive leader changes and stay out of snippet bundles. */
import { createHash } from "node:crypto";
import { Script } from "node:vm";
import type * as vscode from "vscode";

export interface ContentScriptOptions {
  /** Same URL patterns as snippet @match lines. */
  matches: string[];
  /** Patterns that take precedence over matches. */
  excludes?: string[];
  /** JSON data visible to the page. Never pass secrets here. */
  config?: object;
}

export interface ContentScript extends ContentScriptOptions {
  /** Unique per extension host, normally the contributing extension ID. */
  id: string;
  /** Function body returning { enable(config), disable() } in the page. */
  source: string;
}

export interface ContentScriptHandle extends vscode.Disposable {
  /** Replace the URL rules and configuration without changing the script's identity. */
  update(options: ContentScriptOptions): void;
}

export interface BrowserInjector {
  /** User-level folder for the add-on to create and manage. */
  getConfigDirectory(extensionId: string): vscode.Uri;
  /** Register in every window. Only the current leader delivers scripts. */
  registerContentScript(script: ContentScript): ContentScriptHandle;
}

export function checkId(id: string): void {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    throw new Error(`Invalid Browser Injector add-on ID: ${id}`);
  }
}

export class ContentScripts {
  private readonly sources = new Map<string, string>();
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  get current(): ReadonlyMap<string, string> {
    return this.sources;
  }

  register({ id, source, ...initial }: ContentScript): ContentScriptHandle {
    checkId(id);
    if (this.sources.has(id)) throw new Error(`Content script already registered: ${id}`);
    if (typeof source !== "string" || !source.trim()) throw new Error(`Missing content script source: ${id}`);
    const factory = `function(){\n${source}\n}`;
    new Script(`(${factory})`, { filename: id });
    let disposed = false;
    const update = ({ matches, excludes = [], config = {} }: ContentScriptOptions) => {
      if (disposed) throw new Error(`Content script already disposed: ${id}`);
      for (const patterns of [matches, excludes]) {
        if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== "string" || !pattern)) {
          throw new Error(`Invalid URL patterns for ${id}`);
        }
      }
      const options = JSON.stringify({ matches, excludes, config });
      const revision = createHash("sha256").update(source).update(options).digest("hex");
      const code = `window.__browserInjector.scripts.set(${JSON.stringify(id)}, "${revision}", ${options}, ${factory});`;
      if (this.sources.get(id) === code) return;
      this.sources.set(id, code);
      this.changed();
    };
    update(initial);
    return {
      update,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.sources.delete(id);
        this.changed();
      },
    };
  }
}
