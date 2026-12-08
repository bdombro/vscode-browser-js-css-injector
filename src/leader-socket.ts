/** Computes a short, profile-specific Unix socket path within macOS sun_path limits. */
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function leaderSocketPath(globalStoragePath: string): string {
  const digest = createHash("sha1").update(globalStoragePath).digest("hex").slice(0, 12);
  return join(tmpdir(), `vscode-browser-injector-${digest}.sock`);
}
