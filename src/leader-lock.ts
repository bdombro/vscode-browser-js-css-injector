/** Elects one host per local VS Code process and provides follower-to-leader IPC. */
import * as vscode from "vscode";
import * as net from "node:net";
import { unlink } from "node:fs/promises";
import type { SnippetBundle } from "./types";

export interface LeaderRequest {
  action: "targets" | "reload" | "bundle";
  name?: string;
  bundle?: SnippetBundle;
}

export class LeaderLock implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<boolean>();
  private server?: net.Server;
  private retry?: NodeJS.Timeout;
  private disposed = false;
  readonly onDidChange = this.emitter.event;
  isLeader = false;

  constructor(
    private readonly socketPath: string,
    private readonly handleRequest: (request: LeaderRequest) => Promise<unknown>,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  async start(): Promise<void> {
    await this.tryClaim();
  }

  async request<T>(request: LeaderRequest): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const socket = net.connect(this.socketPath);
      let buffer = "";
      socket.setTimeout(3_000, () => socket.destroy(new Error("Leader request timed out")));
      socket.on("connect", () => socket.end(`${JSON.stringify(request)}\n`));
      socket.on("data", (data) => {
        buffer += data.toString();
      });
      socket.on("end", () => {
        try {
          resolve(JSON.parse(buffer) as T);
        } catch (error) {
          reject(error);
        }
      });
      socket.on("error", reject);
    });
  }

  private async tryClaim(): Promise<void> {
    if (this.disposed) return;
    if (await this.socketIsLive()) {
      this.scheduleRetry();
      return;
    }
    try {
      await unlink(this.socketPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.scheduleRetry();
        return;
      }
    }
    const server = net.createServer((connection) => this.serve(connection));
    server.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") {
        this.log(`Leader socket listen failed at ${this.socketPath}: ${error.code ?? error.message}`);
      }
      this.scheduleRetry();
    });
    server.listen(this.socketPath, () => {
      this.server = server;
      this.setLeader(true);
    });
  }

  private serve(connection: net.Socket): void {
    let input = "";
    connection.setEncoding("utf8");
    connection.on("data", (data) => {
      input += data;
    });
    connection.on("end", () => {
      let request: LeaderRequest;
      try {
        request = JSON.parse(input) as LeaderRequest;
      } catch {
        connection.end("null");
        return;
      }
      void this.handleRequest(request)
        .then((result) => connection.end(JSON.stringify(result ?? null)))
        .catch((error) => connection.end(JSON.stringify({ error: String(error) })));
    });
  }

  private socketIsLive(): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.connect(this.socketPath);
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.tryClaim();
    }, 5_000);
  }

  private setLeader(value: boolean): void {
    this.isLeader = value;
    this.emitter.fire(value);
  }

  dispose(): void {
    this.disposed = true;
    if (this.retry) clearTimeout(this.retry);
    this.server?.close();
    if (this.isLeader) void unlink(this.socketPath).catch(() => undefined);
    this.emitter.dispose();
  }
}
