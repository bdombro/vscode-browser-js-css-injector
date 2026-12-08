/** Builds the three independent extension bundles and focused Node tests. */
import { build } from "esbuild";
import { rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

const common = {
  bundle: true,
  platform: "browser",
  target: "es2022",
  sourcemap: true,
};

await build({
  entryPoints: ["src/bootstrap/bootstrap.ts"],
  outfile: "dist/bootstrap.js",
  format: "iife",
  ...common,
});

await build({
  entryPoints: ["src/manage/manage.ts"],
  outfile: "dist/manage.js",
  format: "iife",
  ...common,
});

await build({
  entryPoints: ["src/manage/manage.css"],
  outfile: "dist/manage.css",
  bundle: true,
});

await build({
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  external: ["vscode"],
  loader: { ".html": "text" },
  sourcemap: true,
});

await build({
  entryPoints: ["src/test/core.test.ts"],
  outfile: "dist/test/core.test.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: true,
});
