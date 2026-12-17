/** Builds the extension host, injected bootstrap, manage webview, and Node tests. */
import { build, type BuildOptions } from "esbuild";
import { rm } from "node:fs/promises";

// The injected bootstrap and webview run as standalone scripts, without a module loader.
const browserScriptOptions = {
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  sourcemap: true,
} satisfies BuildOptions;

const nodeModuleOptions = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  sourcemap: true,
  // Give bundled CommonJS dependencies such as proper-lockfile access to Node built-ins.
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
} satisfies BuildOptions;

await rm("dist", { recursive: true, force: true });
await buildBootstrap();
await buildManageWebview();
await buildExtensionHost();
await buildNodeTests();

/** Builds the standalone script injected into browser pages. */
async function buildBootstrap(): Promise<void> {
  await build({
    ...browserScriptOptions,
    entryPoints: ["src/bootstrap/bootstrap.ts"],
    outfile: "dist/bootstrap.js",
  });
}

/** Builds the script and styles loaded by the Manage Snippets webview. */
async function buildManageWebview(): Promise<void> {
  await build({
    ...browserScriptOptions,
    entryPoints: ["src/manage/manage.ts"],
    outfile: "dist/manage.js",
  });

  await build({
    entryPoints: ["src/manage/manage.css"],
    outfile: "dist/manage.css",
    bundle: true,
  });
}

/** Bundles the VS Code extension host entry point, leaving the host API external. */
async function buildExtensionHost(): Promise<void> {
  await build({
    ...nodeModuleOptions,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    external: ["vscode"], // Provided by the VS Code extension host.
    loader: { ".html": "text" },
  });
}

/** Bundles the Node test entry point for the built-in test runner. */
async function buildNodeTests(): Promise<void> {
  await build({
    ...nodeModuleOptions,
    entryPoints: ["src/test/core.test.ts"],
    outfile: "dist/test/core.test.js",
  });
}
