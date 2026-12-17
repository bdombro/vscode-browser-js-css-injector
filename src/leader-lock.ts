/** Elects one host per local VS Code process and provides follower-to-leader IPC. */
import type * as vscode from "vscode";
import * as net from "node:net";
import { unlink } from "node:fs/promises";
import type { SnippetBundle } from "./types";

export interface LeaderRequest {
  action: "targets" | "reload" | "bundle";
  name?: string;
  bundle?: SnippetBundle;
}

export class LeaderLock implements vscode.Disposable {
  private readonly listeners = new Set<(isLeader: boolean) => void>();
  private server?: net.Server;
  private retry?: NodeJS.Timeout;
  private disposed = false;
  readonly onDidChange = (listener: (isLeader: boolean) => void): vscode.Disposable => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };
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
    const server = net.createServer({ allowHalfOpen: true }, (connection) => this.serve(connection));
    await new Promise<void>((resolve) => {
      const onError = (error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE") {
          this.log(`Leader socket listen failed at ${this.socketPath}: ${error.code ?? error.message}`);
        }
        server.close();
        this.scheduleRetry();
        resolve();
      };
      server.once("error", onError);
      server.listen(this.socketPath, () => {
        server.off("error", onError);
        server.on("error", (error: NodeJS.ErrnoException) => {
          this.log(`Leader socket error at ${this.socketPath}: ${error.code ?? error.message}`);
        });
        this.server = server;
        this.setLeader(true);
        resolve();
      });
    });
  }

  private serve(connection: net.Socket): void {
    let input = "";
    const reply = (payload: string) => {
      if (!connection.destroyed && !connection.writableEnded) connection.end(payload);
    };
    connection.setEncoding("utf8");
    connection.setTimeout(5_000, () => connection.destroy());
    connection.on("error", () => undefined);
    connection.on("data", (data) => {
      input += data;
    });
    connection.on("end", () => {
      let request: LeaderRequest;
      try {
        request = JSON.parse(input) as LeaderRequest;
      } catch {
        reply("null");
        return;
      }
      void this.handleRequest(request)
        .then((result) => reply(JSON.stringify(result ?? null)))
        .catch((error) => reply(JSON.stringify({ error: String(error) })));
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
    for (const listener of [...this.listeners]) listener(value);
  }

  dispose(): void {
    this.disposed = true;
    if (this.retry) clearTimeout(this.retry);
    this.server?.close();
    if (this.isLeader) void unlink(this.socketPath).catch(() => undefined);
    this.listeners.clear();
  }
}
