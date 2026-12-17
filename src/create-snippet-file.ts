/** Creates snippets without overwriting a file another operation already created. */
import { writeFile } from "node:fs/promises";

/**
 * Create a new snippet file.
 * @param path Destination filesystem path.
 * @param contents File contents to write.
 * @returns Whether the file was created; false when the path already exists.
 */
export async function createSnippetFile(path: string, contents: Uint8Array): Promise<boolean> {
  try {
    await writeFile(path, contents, { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}
