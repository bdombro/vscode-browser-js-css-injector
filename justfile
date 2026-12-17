# https://github.com/casey/just

# Use zsh and fail fast on errors, unset variables, or failed pipeline commands.
set shell := ["zsh", "-eu", "-o", "pipefail", "-c"]

export PATH := justfile_directory() + "/node_modules/.bin:" + env_var('PATH')
# set dotenv-load := true

# List the available recipes.
_:
  @just --list

# Bundle the extension and its tests into dist/.
compile:
  node scripts/build.ts

# Install dependencies from the npm lockfile.
deps:
  npm ci

# Install dependencies, build the VSIX, and install it into Insiders (default) or Stable.
install target="insiders": deps package
  @case "{{target}}" in \
    vscode) code --install-extension browser-js-css-injector.vsix --force ;; \
    insiders) code-insiders --install-extension browser-js-css-injector.vsix --force ;; \
    *) echo "target must be vscode or insiders" >&2; exit 2 ;; \
  esac

# Build the extension and package it as browser-js-css-injector.vsix.
package: compile
  vsce package --allow-missing-repository --out browser-js-css-injector.vsix

# Release major, minor, or patch without prompting: commit all changes, push, tag, and publish.
release *ARGS:
  node scripts/release.ts {{ARGS}}

# Build and run the Node test suite.
test: compile
  node --test dist/test/*.test.js

# Check TypeScript types without emitting files.
typecheck:
  tsc --noEmit

# Removes the extension only; snippets in ~/.config/vscode-browser-injector are kept.
uninstall target="insiders":
  @case "{{target}}" in \
    vscode) code --uninstall-extension btekcc.vscode-browser-js-css-injector ;; \
    insiders) code-insiders --uninstall-extension btekcc.vscode-browser-js-css-injector ;; \
    *) echo "target must be vscode or insiders" >&2; exit 2 ;; \
  esac
