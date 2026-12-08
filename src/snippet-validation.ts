/** Host-only validation for JavaScript snippets before CDP function-literal emission. */
import { Script } from "node:vm";
import type { Snippet } from "./types";

export function validateSnippet(snippet: Snippet): Snippet {
  if (snippet.type !== "js") return snippet;
  try {
    new Script(`(function(){\n${snippet.source}\n})`);
    return snippet;
  } catch (error) {
    return { ...snippet, syntaxError: error instanceof Error ? error.message : String(error) };
  }
}
