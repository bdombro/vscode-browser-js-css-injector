/** Resolves the CDP port and edits the product argv.json without dropping comments. */
import * as vscode from "vscode";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { modify, applyEdits, parse } from "jsonc-parser/lib/esm/main.js";

export function snippetsDirectory(): vscode.Uri {
  return resolveDirectory(vscode.workspace.getConfiguration("browserInjector").get<string>("snippetsDir"));
}

/** Workspace overrides must not select different add-on settings after a leader handoff. */
export function userSnippetsDirectory(): vscode.Uri {
  return resolveDirectory(vscode.workspace.getConfiguration("browserInjector").inspect<string>("snippetsDir")?.globalValue);
}

function resolveDirectory(value?: string): vscode.Uri {
  const configured = value || "~/.config/vscode-browser-injector";
  const expanded = configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured;
  return vscode.Uri.file(expanded.startsWith("/") ? expanded : join(process.cwd(), expanded));
}

export function argvPath(): string {
  const product = vscode.env.appName.includes("Insiders") ? ".vscode-insiders" : ".vscode";
  return join(homedir(), product, "argv.json");
}

export async function configuredPort(): Promise<number | undefined> {
  const override = vscode.workspace
    .getConfiguration("browserInjector")
    .get<number | undefined>("port");
  if (override) return override;
  try {
    const source = await vscode.workspace.fs.readFile(vscode.Uri.file(argvPath()));
    const parsed = parse(Buffer.from(source).toString("utf8")) as Record<string, unknown>;
    const value = parsed["remote-debugging-port"];
    const port = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
  } catch {
    return undefined;
  }
}

export async function enableDebuggingPort(): Promise<void> {
  const uri = vscode.Uri.file(argvPath());
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(dirname(argvPath())));
  let source = "{}";
  try {
    source = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch (error) {
    if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
      throw error;
    }
  }
  const edits = modify(
    source,
    ["remote-debugging-port"],
    "9333",
    {
      formattingOptions: {
        tabSize: 2,
        insertSpaces: true,
        eol: source.includes("\r\n") ? "\r\n" : "\n",
      },
    },
  );
  await vscode.workspace.fs.writeFile(uri, Buffer.from(applyEdits(source, edits), "utf8"));
  await vscode.window.showInformationMessage(
    "Enabled remote debugging on port 9333. Quit VS Code completely and reopen it.",
  );
}
