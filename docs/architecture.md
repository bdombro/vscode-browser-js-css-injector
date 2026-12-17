# Architecture

Browser JS/CSS Injector is a UI-side VS Code extension that watches a folder of `.css` and `.js` snippet files and pushes them into VS Code's integrated-browser tabs over the Chrome DevTools Protocol (CDP) port that `argv.json` opens. Snippets are files and VS Code is the editor. The extension only parses, matches, and delivers them.

## Constitution

These rules decide every design question. A change that breaks one needs a reason good enough to rewrite the rule.

1. Snippets are plain files. One snippet per `.css` or `.js` file, with metadata in a leading comment. No database, no settings JSON blobs, no custom editor. You get git, grep, diff, syntax highlighting, and agent edits for free
2. Saving is enough to apply a change. Adding, editing, disabling, or deleting a snippet never requires reloading the extension, the window, or VS Code. CSS applies to open tabs live. JS applies on the tab's next page load, because running code can't be un-run
3. One injector per VS Code process. Every window runs its own extension host, but only one of them owns the CDP connection. Two owners would inject everything twice
4. Never touch VS Code's own UI. Only browser tabs get attached. `vscode-file:`, `vscode-webview:`, and `devtools:` targets are always skipped
5. Never pause a target. No `waitForDebuggerOnStart`. A mistake there freezes a workbench window. Losing document-start timing on a brand-new tab's first load is the accepted cost
6. Keep runtime dependencies small. Use Node's built-in `fetch` and `WebSocket` and raw CDP messages. No Puppeteer or Playwright. `jsonc-parser` preserves `argv.json` comments, and `proper-lockfile` provides atomic leader election

## Components

| Component | Owns | Does not own |
| --- | --- | --- |
| Snippet store | Resolving the snippets folder, reading files, parsing header metadata, watching for create/change/delete, and live unsaved CSS buffers | Matching URLs or talking to CDP |
| Bundle compiler | Turning the current snippet set into one serializable bundle with a version number | Deciding which tabs get it |
| In-page bootstrap | Code that runs inside each page. It matches `location.href` against each snippet, reconciles CSP-safe adopted stylesheets, runs JS once per document at its `@run-at` time, and re-checks CSS on SPA navigation | Reading files or knowing about VS Code |
| CDP client | Port discovery, the browser-level WebSocket, target discovery, attaching to tab targets, per-session script registration, and reconnect with backoff | Snippet parsing |
| Leader lock | Electing the one extension host per process that runs the CDP client, using a stale-recoverable filesystem lock, and handing off when that window closes | Anything else |
| UI | Snippets tree view, status bar item, commands, and the debugging-port setup command | Injection logic |
| Manage page | Webview that lists every snippet and turns each button into a file operation | Code editing or its own copy of snippet state |

## Snippet format

The filename is the snippet name. Metadata lives in `@key value` lines inside the file's first comment block. Parsing stops at the first non-comment line.

```css
/*
 * @match github.com
 * @exclude github.com/settings
 */
.Header { background: #111 !important; }
```

```js
// @match https://*.atlassian.net/*
// @run-at document-idle
document.title = document.title.replace(' - Jira', '')
```

| Key | Applies to | Meaning |
| --- | --- | --- |
| `@match` | CSS, JS | URL pattern. Repeatable, or comma-separated on one line. A snippet with no `@match` never runs |
| `@exclude` | CSS, JS | URL pattern that wins over every `@match`. Repeatable |
| `@run-at` | JS | `document-start`, `document-end` (default, DOMContentLoaded), or `document-idle` (load) |
| `@disabled` | CSS, JS | Present means off. Lets you park a snippet without deleting it |

The URL pattern rules are a subset of the User JS and CSS extension's: https://tenrabbits.github.io/user-js-css-docs/doc#url-patterns

- A pattern with a scheme is a glob over the full URL. `*` matches any run of characters, and a bare host also matches its `www.` form. Example: `https://site.com/*`, `http*://localhost:*/*`
- A pattern without a scheme means that host and its subdomains over http or https, optionally followed by a path prefix. Example: `site.com`, `site.com/admin`
- `*` alone matches every http and https page

Matching runs in the page against `location.href`, so the same rules apply on first load and after SPA navigation.

### Order

Snippets apply in filename order, compared by Unicode code point (case-sensitive), so a numeric prefix like `10-base.css` or `20-github.css` controls the sequence. CSS constructable stylesheets are appended to `document.adoptedStyleSheets` in that order, so a later snippet wins at equal specificity. Adopted stylesheets avoid page CSP `style-src` restrictions. JS snippets run in that order within each `@run-at` phase. There's no dependency or shared-module system. If one snippet needs another first, give it a later name.

## Lifecycle

### Startup

The extension activates on startup (`onStartupFinished`) in every window. Each extension host competes for an atomic filesystem lock keyed to a short Unix socket path in the OS temp directory. The lock refreshes every 5 seconds and becomes stale after 10 seconds, allowing another window to take over after a crash. The lock owner removes any leftover socket, binds it, and serves follower requests. Followers retry every 5 seconds.

The leader resolves the port. The `browserInjector.port` setting wins. Otherwise it reads `remote-debugging-port` from `~/.vscode-insiders/argv.json` or `~/.vscode/argv.json`, picked by `vscode.env.appName`. With no port, the status bar says so and links to the setup command.

### Attach

The leader fetches `http://127.0.0.1:<port>/json/version`, opens the browser WebSocket, and sends `Target.setDiscoverTargets`. For every `page` target that isn't a VS Code UI target (Constitution 4), it sends `Target.attachToTarget` with `flatten: true`. On that session it:

1. Calls `Page.addScriptToEvaluateOnNewDocument` with the bootstrap plus the current bundle, and keeps the returned identifier
2. Calls `Runtime.evaluate` with the same source so the already-loaded document gets it now

New tabs arrive through `Target.targetCreated` and go through the same two steps. `Target.targetInfoChanged` also attaches, so a tab that started on a skipped URL is picked up once it navigates to a site. In-page navigations in an attached tab need nothing from the leader: the registered script runs on each new document and matches against its URL. Closed tabs drop their session through `Target.targetDestroyed`. If the socket closes, the leader retries with backoff capped at 10 seconds, and the status bar shows the disconnect.

### Edit

A file watcher on the snippets folder fires on create, change, or delete. The store re-parses only that file and the compiler bumps the bundle version. Then, for every attached session, the leader:

1. Calls `Page.removeScriptToEvaluateOnNewDocument` with the old identifier and registers the new bundle, so future loads get the new set
2. Sends the bundle with `Runtime.evaluate` to `window.__browserInjector.update(bundle)`. The bootstrap swaps constructable CSSStyleSheet objects in place. JS function literals are included directly in the CSP-exempt CDP source rather than inserted as script elements, and invalid snippets are syntax-checked in the host and excluded

While a `.css` snippet is open, unsaved edits stream to open tabs, debounced to about 150 ms, through the same update path without re-registering. The saved file stays the source of truth: closing the editor without saving reverts the tabs to the file's contents.

### JS run-once guard

The bootstrap records which JS snippets ran in the current document in `window.__browserInjector`. Re-attaching after a reconnect, a leader handoff, or an extension update reuses that record, so JS never runs twice in one document. Edited JS runs on the next load. `Browser Injector: Reload Matching Tabs` reloads every attached tab the snippet matches.

## Writing an add-on

An add-on is a VS Code extension, not a Chrome extension. Declare `"extensionDependencies": ["btekcc.vscode-browser-js-css-injector"]`, `"extensionKind": ["ui"]` and `"activationEvents": ["onStartupFinished"]`. Set `capabilities.agentsWindow.supported` to `true` for the Agents window. Activate in **every window** so a new leader has the same registrations without forwarding code over the leader socket.

```js
const injector = await vscode.extensions.getExtension("btekcc.vscode-browser-js-css-injector").activate();
const directory = injector.getConfigDirectory(context.extension.id);
await vscode.workspace.fs.createDirectory(directory);
const script = injector.registerContentScript({
  id: context.extension.id,
  matches: ["example.org"],
  excludes: ["example.org/settings"],
  config: { color: "teal" },
  source: `
    const sheet = new CSSStyleSheet();
    return {
      enable({color}) {
        sheet.replaceSync("a { color: " + color + "; }");
        document.adoptedStyleSheets.push(sheet);
      },
      disable() {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet);
      }
    };`,
});
context.subscriptions.push(script);
```

- `getConfigDirectory(id)` returns a local URI under `<user snippetsDir>/extensions/<id>`. Use a single directory name such as `publisher.extension`. Workspace overrides don't select add-on settings. The add-on owns the files, defaults, validation and watching.
- `source` is a synchronous function body, evaluated lazily on the first URL match in an HTTP(S) top frame. It must return `enable(config)` and `disable()` methods. On new documents the DOM may not exist yet. Code, URL patterns and JSON configuration are visible to the page; never include secrets.
- `script.update({ matches, excludes, config })` replaces the options. Changed registrations disable the previous instance before enabling a new one. `script.dispose()` disables and unregisters it. On SPA navigation the same instance can be disabled and enabled again, so release observers, listeners and styles in `disable()`.

The leader registers each bundle separately with CDP. Snippet saves don't resend add-ons. On reattachment the page keeps unchanged registrations and drops stale ones. See the [host contract](../src/content-scripts.ts) and [Browser Dark Mode](https://github.com/bdombro/vscode-browser-dark-mode) for a bundled example.

## Manage page

`Browser Injector: Manage Snippets` opens a webview panel with one row per snippet: name, type, `@match` and `@exclude` patterns, enabled state, and which attached tabs match it now. Tab matches come from the leader. In a follower window that column shows a "managed by another window" note instead of guessing.

The page owns no state. Each action is a file operation through `vscode.workspace.fs`, and the snippet store's watcher pushes the result back to both the tabs and the page:

| Action | File operation |
| --- | --- |
| New | Create a file with a `@match` header, then open it in the editor |
| Open | Open the file in a normal editor tab |
| Toggle | Add or remove the `@disabled` line |
| Rename, duplicate | Rename or copy the file |
| Delete | Move the file to the OS trash |
| Reload tabs | Ask the leader to reload the attached tabs that match |

Code editing stays in VS Code's own editor. An embedded editor would duplicate it and add a second place where unsaved changes could live, which breaks Constitution 1. The page uses VS Code theme CSS variables and talks to the extension only through `postMessage`.

A collapsible help panel sits above the table, open on first use and collapsed after that. It covers:

1. How it works: files in the snippets folder, the DevTools port, CSS live versus JS on next load, and the connection status
2. URL patterns: the same examples table as the README, plus `@exclude`
3. Header keys: `@match`, `@exclude`, `@run-at`, `@disabled`
4. Order: filename order and the numeric-prefix convention
5. Limits: top frame only, main world, first-load timing

Above the help panel, a "Test a URL" box takes a URL, or defaults to an open tab, and highlights every snippet that would run on it. Excluded snippets are marked as excluded, not hidden. The help is static text bundled with the page, so the README and this doc remain the canonical reference. Keep the three in sync when pattern or ordering rules change.

## Layout

| Path | Owns |
| --- | --- |
| `src/` | Extension host code, one file per component above |
| `src/bootstrap/` | In-page bootstrap source, bundled separately as a string the CDP client sends |
| `src/manage/` | Manage page webview script and styles, bundled separately |
| `package.json` | Manifest: `extensionKind: ["ui"]`, `capabilities.agentsWindow.supported: true`, commands, settings, views. The Agents window only loads extensions on its product allowlist or that set the `agentsWindow` capability, so without it the commands and views don't appear there |
| `docs/` | This doc and other cross-cutting docs |
| `justfile` | Developer entrypoint for dependency installation, building, testing, and packaging |

The build uses esbuild to emit the extension host as an ES module in `dist/`. The injected bootstrap and manage webview remain standalone browser scripts. `vsce package` produces the `.vsix`.

| Recipe | Does |
| --- | --- |
| `just compile` | Bundles into `dist/` |
| `just deps` | Installs locked dependencies with `npm ci` |
| `just install [insiders\|vscode]` | Runs `just deps` and `just package`, then installs the `.vsix` with `--force`; defaults to Insiders |
| `just package` | Compiles and writes `browser-js-css-injector.vsix` |
| `just release <major\|minor\|patch>` | Runs `just test` and `just package`, bumps the version, and moves `[Unreleased]` notes in [CHANGELOG.md](../CHANGELOG.md) under the dated version. **Without prompting**, commits all changes, pushes the branch and version tag, and creates a GitHub Release with generated notes. The tag triggers Marketplace publishing. |
| `just test` | Runs TypeScript tests directly with Node, using a test-only hook for extensionless relative imports |
| `just typecheck` | Runs `tsc --noEmit` |
| `just uninstall [insiders\|vscode]` | Uninstalls `btekcc.vscode-browser-js-css-injector`; defaults to Insiders |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `browserInjector.snippetsDir` | `~/.config/vscode-browser-injector` | Snippets folder, shared by every window. Point it at a git repo to version your snippets |
| `browserInjector.port` | unset | Overrides the port read from `argv.json` |

## Limits and non-goals

- Top frame only. Snippets don't run in iframes or shadow roots
- Main world only. JS shares globals with the page, like a userscript with `@grant none`. There's no isolated world and no `GM_*` APIs
- A brand-new tab's first load gets its injection right after attach instead of at document-start, so CSS can flash and `document-start` JS runs late. Later navigations in that tab are on time. That's the price of Constitution 5
- Plain CSS only. No Sass, auto-`!important`, external modules, or version history. Use git for history
- Local windows only. `extensionKind: ["ui"]` keeps the extension on the machine that owns the port, so remote windows work through the local UI host
- The debugging port lets any local process read and drive every VS Code window and tab. Keep it on loopback, which is Electron's default, and don't forward it
- CDP compatibility follows the Chromium version inside VS Code's Electron, not your installed Chrome
