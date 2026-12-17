/** Keeps one lazy add-on instance per registration in the top-level document. */
import type { ContentScriptOptions } from "../content-scripts";
import { snippetMatch } from "../snippet-core";

interface PageScript {
  /** Start applying the add-on to a matching page. */
  enable(config: object): void;
  /** Undo the add-on's changes and stop observing the document. */
  disable(): void;
}

interface Registration extends Required<ContentScriptOptions> {
  /** Stable across reconnects and leader handoffs. */
  revision: string;
  /** Called only when the URL first matches. */
  create: () => PageScript;
  /** Retained across same-document navigations. */
  instance?: PageScript;
  /** Whether the instance currently owns page effects. */
  active: boolean;
}

export class PageScripts {
  private readonly entries = new Map<string, Registration>();

  set(id: string, revision: string, options: Required<ContentScriptOptions>, create: () => PageScript): void {
    const previous = this.entries.get(id);
    if (previous?.revision === revision) return;
    if (previous) this.remove(id, previous);
    this.entries.set(id, { ...options, revision, create, active: false });
    this.sync();
  }

  retain(ids: string[]): void {
    for (const [id, entry] of this.entries) {
      if (!ids.includes(id)) this.remove(id, entry);
    }
  }

  sync(): void {
    for (const [id, entry] of this.entries) {
      const { matches, excludes } = entry;
      const enabled = snippetMatch({ matches, excludes, disabled: false }, location.href).matches;
      if (!enabled) {
        this.disable(id, entry);
        continue;
      }
      if (entry.active) continue;
      try {
        entry.instance ??= entry.create();
        entry.active = true;
        entry.instance.enable(entry.config);
      } catch (error) {
        console.error(`[Browser Injector] ${id}`, error);
        this.disable(id, entry);
      }
    }
  }

  private remove(id: string, entry: Registration): void {
    this.entries.delete(id);
    this.disable(id, entry);
  }

  private disable(id: string, entry: Registration): void {
    if (!entry.active) return;
    entry.active = false;
    try {
      entry.instance?.disable();
    } catch (error) {
      console.error(`[Browser Injector] ${id}`, error);
    }
  }
}
