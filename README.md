# VSCode Browser JS/CSS Injector Extension

Per-site CSS and JavaScript for VS Code's integrated browser, the way Stylus or User JS and CSS work in Chrome. Snippets are plain files you edit in VS Code, and saving applies them.

![preview](docs/preview.webp)

## Why this exists

The integrated browser is good enough now that real work happens in it: Jira, docs, dashboards, whatever page the agent opened next to your code. It doesn't run Chrome extensions, though. The sticky banner, the cramped layout, and the one button you click forty times a day all stay broken, and every userscript fix you rely on in Chrome is gone.

The extension watches a folder of snippet files and uses VS Code's DevTools connection to apply the ones matching each tab's URL. CSS updates while you type. JS runs on the next page load.

## Install

### Enable the debugging port (opt-in)

Installing the extension does not enable debugging. The extension needs the DevTools port to reach browser tabs. Warning: Enabling it also lets other local processes inspect and control VS Code windows and browser tabs, so keep the port local and don't forward it.

1. Run **Browser Injector: Enable Debugging Port** from the Command Palette. It adds `"remote-debugging-port": "9333"` to `argv.json` and preserves comments.
2. Quit VS Code completely and reopen it. Reloading a window doesn't re-read `argv.json`. The extension's status bar item shows its connection and tab count.

To turn debugging off, remove `remote-debugging-port` from `argv.json` and quit and reopen VS Code again.

### Via Marketplace

Requires VS Code Desktop **1.109.0 or later**.

To install from the Marketplace, search for `@id:btekcc.vscode-browser-js-css-injector` in the Extensions view and select **Install**, or run:

```sh
code --install-extension btekcc.vscode-browser-js-css-injector
```

If the Marketplace listing isn't available yet, build and install from a clone with [just](https://github.com/casey/just). We use Node.js 26 to run the TypeScript build script directly.

### Local Install

This app uses [just](https://github.com/casey/just) to automate building and installing the extension.

```sh
just install   # Insiders; or: just install vscode
```

That runs `npm ci`, packages `browser-js-css-injector.vsix`, and installs it with `--force`, so rerun it to upgrade. `just` with no arguments lists the other tasks.


## Managing snippets

Snippets live in `~/.config/vscode-browser-injector/`, one `.css` or `.js` file each. The filename is the snippet's name. The Browser Injector view in the sidebar lists them.

For the full picture, run `Browser Injector: Manage Snippets`. It opens a page listing every snippet with its type, `@match` patterns, on/off toggle, and the open tabs it matches right now. From there you can create, open, toggle, rename, duplicate, or delete snippets, or reload the tabs a snippet matches. It's a view over the folder: every button edits a file, and editing a file by hand updates the page. The page also has built-in help on how the extension works, URL patterns, and ordering, plus a "Test a URL" box that shows which snippets would run on a given page.

### Add one

Open the page in the integrated browser, then run `Browser Injector: New Snippet for Open Tab`. Pick the tab (skipped when only one is open) and pick CSS or JS. You get a new file with `@match` already filled in for that site. Start typing. If a file with that name already exists, it opens instead of being overwritten.

You can also create the file by hand, or have an agent write it. Anything that lands in the folder is picked up right away.

### Edit one

Run `Browser Injector: Edit Snippet for Open Tab` to list every snippet whose `@match` covers that tab, disabled ones included, and open one. If none match, it goes straight to creating one. Or click a snippet in the view.

CSS changes show up in matching tabs as you type, and saving keeps them. JS changes apply on the tab's next load. Reload the page or run `Browser Injector: Reload Matching Tabs`.

### Target pages

Put `@match` lines in the file's first comment block:

```css
/*
 * @match github.com
 * @exclude github.com/settings
 */
.Header {
  background: #111 !important;
}
```

```js
// @match https://*.atlassian.net/*
// @run-at document-idle
document.title = document.title.replace(" - Jira", "");
```

| You write               | Runs on                                               |
| ----------------------- | ----------------------------------------------------- |
| `site.com`              | `site.com` and its subdomains, http or https          |
| `site.com/admin`        | Pages under `/admin` on `site.com` and its subdomains |
| `https://site.com/*`    | `site.com` and `www.site.com` over https              |
| `http*://localhost:*/*` | localhost on any port                                 |
| `*`                     | Every http and https page                             |

`@exclude` beats `@match`. A snippet without `@match` never runs. JS snippets can set `@run-at` to `document-start`, `document-end` (default), or `document-idle`. Full rules are in the `Snippet format` section of `docs/architecture.md`.

### Control the order

Snippets apply in filename order, so prefix them with numbers: `10-base.css`, `20-github.css`. For CSS, a later file wins when specificity is equal. For JS, earlier files run first within the same `@run-at` timing.

### Disable or remove one

Add `@disabled` to the header to turn a snippet off and keep the file. Delete the file to remove it. In both cases its CSS leaves open tabs right away. JS that already ran stays in effect until the page reloads.

### Keep them in git

Set `browserInjector.snippetsDir` to a folder in a repo. Every window shares that folder, so your snippets get history and sync between machines.

## Add-ons

[Browser Dark Mode](https://github.com/bdombro/vscode-browser-dark-mode) is a separate VS Code extension that uses this injector to run Dark Reader. Install add-ons in VS Code, not in the snippets folder. Each add-on provides its own commands and can keep settings under `~/.config/vscode-browser-injector/extensions/`. A **user** override of `browserInjector.snippetsDir` moves that root too.

Unlike ordinary JS snippets, add-ons can undo their changes in open tabs. See [Writing an add-on](docs/architecture.md#writing-an-add-on) for the extension API.

## Things to know

- Snippets run with full page privileges, the same as typing into the DevTools console. Only add code you trust
- CSS uses constructable adopted stylesheets and JavaScript is delivered directly through CDP, so strict page CSP policies do not block snippets
- A brand-new tab's first page load gets snippets a beat late, so CSS can flash. Every load after that is on time
- Top frame only. No iframes, Sass, or external modules in snippets. Add-ons can bundle their own libraries. See [Limits and non-goals](docs/architecture.md#limits-and-non-goals)
