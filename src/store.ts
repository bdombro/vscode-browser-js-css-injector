/** Resolves, watches, parses, and serves the plain-file snippet folder. */
import * as vscode from "vscode";
import { compileBundle, compareSnippetNames, parseSnippet } from "./snippet-core";
import { validateSnippet } from "./snippet-validation";
import type { Snippet, SnippetBundle } from "./types";

export class SnippetStore implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SnippetBundle>();
  private readonly transientEmitter = new vscode.EventEmitter<SnippetBundle>();
  private readonly debounce = new Map<string, NodeJS.Timeout>();
  private readonly parsed = new Map<string, Snippet>();
  private readonly disposables: vscode.Disposable[] = [];
  private version = 0;
  /** Fires when saved snippet files change. */
  readonly onDidChange = this.emitter.event;
  /** Fires when an open CSS snippet changes before it is saved. */
  readonly onDidTransientChange = this.transientEmitter.event;

  /** Root folder containing snippet files. */
  readonly directory: vscode.Uri;

  constructor(directory: vscode.Uri) {
    this.directory = directory;
  }

  /** Current parsed snippets compiled into the bundle sent to browser tabs. */
  get bundle(): SnippetBundle {
    return compileBundle([...this.parsed.values()], this.version);
  }

  /** Parsed snippets sorted by filename. */
  get snippets(): Snippet[] {
    return [...this.parsed.values()].sort(compareSnippetNames);
  }

  async start(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.directory);
    await this.scan();
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.directory, "*.{css,js}"),
    );
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => void this.read(uri)),
      watcher.onDidChange((uri) => void this.read(uri)),
      watcher.onDidDelete((uri) => {
        this.parsed.delete(uri.path);
        this.emit();
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.path === this.directory.path) return;
        this.applyOpenDocument(event.document);
      }),
      vscode.workspace.onDidCloseTextDocument((event) => {
        if (event.uri.scheme === "file" && this.isSnippet(event.uri)) void this.read(event.uri);
      }),
      vscode.workspace.onDidSaveTextDocument((document) => this.applyOpenDocument(document)),
    );
  }

  async read(uri: vscode.Uri): Promise<void> {
    if (!this.isSnippet(uri)) return;
    try {
      const source = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      this.parsed.set(
        uri.path,
        validateSnippet(parseSnippet(vscode.Uri.parse(uri.toString()).path.split("/").pop()!, source)),
      );
      this.emit();
    } catch {
      this.parsed.delete(uri.path);
      this.emit();
    }
  }

  async scan(): Promise<void> {
    const entries = await vscode.workspace.fs.readDirectory(this.directory);
    this.parsed.clear();
    await Promise.all(
      entries
        .filter(([, type]) => type === vscode.FileType.File)
        .map(async ([name]) => {
          if (!/\.(?:css|js)$/i.test(name)) return;
          const uri = vscode.Uri.joinPath(this.directory, name);
          const source = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
          this.parsed.set(uri.path, validateSnippet(parseSnippet(name, source)));
        }),
    );
    this.emit();
  }

  uriFor(name: string): vscode.Uri {
    return vscode.Uri.joinPath(this.directory, name);
  }

  private applyOpenDocument(document: vscode.TextDocument): void {
    if (document.languageId !== "css" || !this.isSnippet(document.uri)) return;
    if (document.isDirty) {
      const name = document.uri.path.split("/").pop()!;
      this.parsed.set(document.uri.path, validateSnippet(parseSnippet(name, document.getText())));
      clearTimeout(this.debounce.get(document.uri.path));
      this.debounce.set(
        document.uri.path,
        setTimeout(() => {
          this.version++;
          this.transientEmitter.fire(this.bundle);
          this.debounce.delete(document.uri.path);
        }, 150),
      );
    }
  }

  private isSnippet(uri: vscode.Uri): boolean {
    const directory = this.directory.path.replace(/\/$/, "");
    return uri.scheme === "file" && uri.path.startsWith(`${directory}/`) && /\.(?:css|js)$/i.test(uri.path);
  }

  private emit(): void {
    this.version++;
    this.emitter.fire(this.bundle);
  }

  dispose(): void {
    this.debounce.forEach(clearTimeout);
    this.disposables.forEach((item) => item.dispose());
    this.emitter.dispose();
    this.transientEmitter.dispose();
  }
}
