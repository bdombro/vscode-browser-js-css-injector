/** Releases all working tree changes. Pushing the version tag triggers Marketplace publishing. */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** Streams command output and stops the release on failure. */
function run(command: string, ...args: string[]): void {
  execFileSync(command, args, { stdio: "inherit" });
}

const [bump, ...extra] = process.argv.slice(2);
if (!["major", "minor", "patch"].includes(bump) || extra.length) {
  console.error("Usage: just release <major|minor|patch>");
  process.exit(1);
}

const changelog = readFileSync("CHANGELOG.md", "utf8");
const unreleased = /^## \[Unreleased\]$/m;
if (!unreleased.test(changelog)) throw new Error("CHANGELOG.md is missing ## [Unreleased]");

run("just", "test");
run("npm", "version", bump, "--no-git-tag-version");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${version}`;
const date = new Date().toISOString().slice(0, 10);
writeFileSync("CHANGELOG.md", changelog.replace(unreleased, `## [Unreleased]\n\n## [${version}] - ${date}`));

run("just", "compile");
run("git", "add", "-A");
run("git", "commit", "-m", `chore: release ${tag}`);
run("git", "tag", tag);
run("git", "push");
run("git", "push", "origin", tag);
run("gh", "release", "create", tag, "--title", tag, "--generate-notes");
console.log(`Released ${tag}`);
