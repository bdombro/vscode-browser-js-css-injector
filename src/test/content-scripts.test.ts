/** Exercise the public registration lifecycle against the in-page bootstrap. */
import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { buildSync } from "esbuild";
import { ContentScripts } from "../content-scripts";

const bootstrap = buildSync({
  entryPoints: ["src/bootstrap/bootstrap.ts"],
  bundle: true,
  write: false,
}).outputFiles[0].text;

test("add-ons reconcile open pages, SPA exclusions, handoff, edits and disposal independently of snippets", async () => {
  const events: string[] = [];
  const location = new URL("https://example.org/private");
  const history = {
    pushState: (_data: unknown, _title: string, path: string) => { location.pathname = path; },
    replaceState: () => {},
  };
  const page = createContext({
    history, location, URL, queueMicrotask, events, console,
    document: { adoptedStyleSheets: [], addEventListener() {} },
    addEventListener() {},
  });
  runInContext("globalThis.window = globalThis", page);
  const scripts = new ContentScripts(deliver);
  function deliver(): void {
    runInContext(bootstrap, page);
    runInContext(`window.__browserInjector.scripts.retain(${JSON.stringify([...scripts.current.keys()])})`, page);
    for (const source of scripts.current.values()) runInContext(source, page);
  }

  const handle = scripts.register({
    id: "example.theme",
    matches: ["example.org"],
    excludes: ["example.org/private"],
    config: { color: "red" },
    source: `events.push("create");
      return { enable({color}) { events.push(color) }, disable() { events.push("stop") } };`,
  });
  assert.deepEqual(events, []);
  history.pushState(null, "", "/news");
  await Promise.resolve();
  deliver();
  assert.deepEqual(events, ["create", "red"]);
  history.pushState(null, "", "/private");
  await Promise.resolve();
  assert.deepEqual(events, ["create", "red", "stop"]);
  history.pushState(null, "", "/news");
  await Promise.resolve();
  handle.update({ matches: ["*"], config: { color: "blue" } });
  handle.dispose();
  handle.dispose();
  assert.deepEqual(events, ["create", "red", "stop", "red", "stop", "create", "blue", "stop"]);
});

test("bad registrations and stale handles cannot replace a live script", () => {
  const scripts = new ContentScripts(() => {});
  const script = { id: "example.theme", matches: ["*"], source: "return {};" };
  assert.throws(() => scripts.register({ ...script, id: "../config" }), /Invalid/);
  assert.throws(() => scripts.register({ ...script, source: "function {" }), SyntaxError);
  const old = scripts.register(script);
  assert.throws(() => scripts.register(script), /already registered/);
  old.dispose();
  scripts.register(script);
  old.dispose();
  assert.throws(() => old.update({ matches: [] }), /disposed/);
  assert.equal(scripts.current.size, 1);
});
