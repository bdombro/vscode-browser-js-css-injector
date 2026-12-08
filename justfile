# Use zsh and fail fast on errors, unset variables, or failed pipeline commands.
set shell := ["zsh", "-eu", "-o", "pipefail", "-c"]

_:
  @just --list

compile:
  npm run compile

# Installs into Insiders by default; pass `vscode` to target Stable.
# Runs npm install first, then builds and installs the VSIX.
install target="insiders":
  npm install
  @case "{{target}}" in \
    vscode) npm run install:vscode ;; \
    insiders) npm run install:insiders ;; \
    *) echo "target must be vscode or insiders" >&2; exit 2 ;; \
  esac

package:
  npm run package

test:
  npm test

typecheck:
  npm run typecheck

# Removes the extension only; snippets in ~/.config/vscode-browser-injector are kept.
uninstall target="insiders":
  @case "{{target}}" in \
    vscode) code --uninstall-extension bdombro.vscode-browser-js-css-injector ;; \
    insiders) code-insiders --uninstall-extension bdombro.vscode-browser-js-css-injector ;; \
    *) echo "target must be vscode or insiders" >&2; exit 2 ;; \
  esac
