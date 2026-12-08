/** Focused tests for the shared snippet contracts. */
import assert from "node:assert/strict";
import test from "node:test";
import { compareSnippetNames, compileBundle, matchesUrl, parseSnippet, snippetMatch } from "../snippet-core";
import { validateSnippet } from "../snippet-validation";

test("parses first comment block, repeated keys, flags, and comma lists", () => {
  const snippet = parseSnippet("example.js", `/*
 * @match github.com, https://example.com/*
 * @match docs.github.com
 * @exclude github.com/settings
 * @run-at document-idle
 * @disabled
 */
doThing();
// @match ignored.example`);
  assert.equal(snippet.type, "js");
  assert.deepEqual(snippet.matches, ["github.com", "https://example.com/*", "docs.github.com"]);
  assert.deepEqual(snippet.excludes, ["github.com/settings"]);
  assert.equal(snippet.runAt, "document-idle");
  assert.equal(snippet.disabled, true);
});

test("parses contiguous slash comments and defaults JS to document-end", () => {
  const snippet = parseSnippet("example.js", `// @match site.com\n// @exclude site.com/private\nalert(1)`);
  assert.deepEqual(snippet.matches, ["site.com"]);
  assert.deepEqual(snippet.excludes, ["site.com/private"]);
  assert.equal(snippet.runAt, "document-end");
});

const patternRows: Array<[string, string, boolean]> = [
  ["site.com", "https://site.com/", true],
  ["site.com", "http://sub.site.com/page", true],
  ["site.com/admin", "https://sub.site.com/admin/users", true],
  ["site.com/admin", "https://site.com/administrator", true],
  ["https://site.com/*", "https://site.com/page", true],
  ["https://site.com/*", "https://www.site.com/page", true],
  ["site.com", "https://www.site.com/page", true],
  ["http*://localhost:*/*", "http://localhost:3000/page", true],
  ["http*://localhost:*/*", "https://localhost:9333/", true],
  ["*", "http://example.com/", true],
  ["*", "https://example.com/", true],
  ["*", "vscode-file://example", false],
];

for (const [pattern, url, expected] of patternRows) {
  test(`${pattern} matches ${url} = ${expected}`, () => {
    assert.equal(matchesUrl(pattern, url), expected);
  });
}

test("exclude takes precedence over all matches", () => {
  const snippet = parseSnippet("x.css", "/* @match site.com\n * @match https://site.com/*\n * @exclude site.com/admin\n */\n");
  assert.deepEqual(snippetMatch(snippet, "https://www.site.com/admin"), { matches: false, excluded: true });
});

test("no match never runs, and disabled never runs", () => {
  assert.equal(snippetMatch(parseSnippet("x.css", "/* @exclude site.com */"), "https://site.com").matches, false);
  assert.equal(snippetMatch(parseSnippet("x.css", "/* @match site.com\n * @disabled */"), "https://site.com").matches, false);
});

test("orders names by case-sensitive Unicode code points", () => {
  const names = ["z.css", "10-base.css", "A.css", "2.css", "a.css"];
  assert.deepEqual(names.sort((a, b) => compareSnippetNames({ name: a }, { name: b })), [
    "10-base.css",
    "2.css",
    "A.css",
    "a.css",
    "z.css",
  ]);
});

test("syntax-invalid JavaScript is diagnosed and excluded from bundles", () => {
  const broken = validateSnippet(parseSnippet("broken.js", "/* @match * */\nfunction {"));
  const working = validateSnippet(parseSnippet("working.js", "/* @match * */\nwindow.ok = true;"));
  assert.ok(broken.syntaxError);
  assert.equal(working.syntaxError, undefined);
  assert.deepEqual(compileBundle([working, broken], 1).snippets.map((item) => item.name), ["working.js"]);
});
