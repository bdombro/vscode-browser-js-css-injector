/** Elects one host per local VS Code process and provides follower-to-leader IPC. */
import type * as vscode from "vscode";
import * as net from "node:net";
import { unlink } from "node:fs/promises";
import { lock } from "proper-lockfile";
import type { SnippetBundle } from "./types";

/** Request sent between extension hosts over the leader socket. */
export type LeaderRequest =
  | {
      /** Requests the leader's list of attached browser tabs. */
      action: "targets";
    }
  | {
      /** Requests a reload of tabs matched by snippets. */
      action: "reload";
      /** Optional snippet filename for a targeted reload. */
      name?: string;
    }
  | {
      /** Sends a snippet update to the leader for application in the browser. */
      action: "bundle";
      /** Whether this bundle contains saved or transient CSS changes. */
      name: "persistent" | "transient";
      /** Bundle to apply in the leader window. */
      bundle: SnippetBundle;
    };

export class LeaderLock implements vscode.Disposable {
  private readonly socketPath: string;
  private readonly handleRequest: (request: LeaderRequest) => Promise<unknown>;
  private readonly log: (message: string) => void;
  private readonly listeners = new Set<(isLeader: boolean) => void>();
  private server?: net.Server;
  private retry?: NodeJS.Timeout;
  private releaseLock?: () => Promise<void>;
  private disposed = false;
  /** Fires when this host acquires or loses leader ownership. */
  readonly onDidChange = (listener: (isLeader: boolean) => void): vscode.Disposable => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };
  /** Whether this host currently owns the CDP connection. */
  isLeader = false;

  constructor(
    socketPath: string,
    handleRequest: (request: LeaderRequest) => Promise<unknown>,
    log: (message: string) => void = () => undefined,
  ) {
    this.socketPath = socketPath;
    this.handleRequest = handleRequest;
    this.log = log;
  }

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
    let releaseLock: () => Promise<void>;
    try {
      releaseLock = await lock(this.socketPath, {
        realpath: false,
        stale: 10_000,
        update: 5_000,
        onCompromised: (error) => {
          this.log(`Leader lock compromised at ${this.socketPath}: ${error.message}`);
          this.server?.close();
          this.server = undefined;
          this.releaseLock = undefined;
          this.setLeader(false);
          this.scheduleRetry();
        },
      });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code !== "ELOCKED") {
        this.log(`Leader lock acquisition failed at ${this.socketPath}: ${error}`);
      }
      this.scheduleRetry();
      return;
    }
    if (this.disposed) {
      await this.release(releaseLock);
      return;
    }
    try {
      await unlink(this.socketPath);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code !== "ENOENT") {
        this.log(`Stale leader socket cleanup failed at ${this.socketPath}: ${error}`);
        await this.release(releaseLock);
        this.scheduleRetry();
        return;
      }
    }
    const server = net.createServer({ allowHalfOpen: true }, (connection) => this.serve(connection));
    const listening = await new Promise<boolean>((resolve) => {
      const onError = (error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE") {
          this.log(`Leader socket listen failed at ${this.socketPath}: ${error.code ?? error.message}`);
        }
        resolve(false);
      };
      server.once("error", onError);
      server.listen(this.socketPath, () => {
        server.off("error", onError);
        server.on("error", (error: NodeJS.ErrnoException) => {
          this.log(`Leader socket error at ${this.socketPath}: ${error.code ?? error.message}`);
        });
        resolve(true);
      });
    });
    if (!listening || this.disposed) {
      if (server.listening) server.close();
      if (listening) {
        try {
          await unlink(this.socketPath);
        } catch (error) {
          const code = error instanceof Error && "code" in error ? error.code : undefined;
          if (code !== "ENOENT") {
            this.log(`Leader socket cleanup failed at ${this.socketPath}: ${error}`);
          }
        }
      }
      await this.release(releaseLock);
      if (!this.disposed) this.scheduleRetry();
      return;
    }
    this.server = server;
    this.releaseLock = releaseLock;
    this.setLeader(true);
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

  private async release(releaseLock: () => Promise<void>): Promise<void> {
    try {
      await releaseLock();
    } catch (error) {
      this.log(`Leader lock release failed at ${this.socketPath}: ${error}`);
    }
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
    const server = this.server;
    const releaseLock = this.releaseLock;
    this.server = undefined;
    this.releaseLock = undefined;
    if (server) {
      server.close();
      if (releaseLock) {
        void (async () => {
          try {
            await unlink(this.socketPath);
          } catch (error) {
            const code = error instanceof Error && "code" in error ? error.code : undefined;
            if (code !== "ENOENT") {
              this.log(`Leader socket cleanup failed at ${this.socketPath}: ${error}`);
            }
          }
          await this.release(releaseLock);
        })();
      }
    } else if (releaseLock) {
      void this.release(releaseLock);
    }
    this.listeners.clear();
  }
}
