// Increments the build counter stored in .build-number (git-ignored).
// First run: seeds it with the number of commits in the whole repository
// timeline (all branches, remotes and tags) + 2. The counter never resets on version changes.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", ".build-number");

function seed() {
  try {
    const out = execFileSync(
      "git",
      ["rev-list", "--count", "--exclude=refs/original/*", "--exclude=refs/heads/backup/*", "--all"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return Number.parseInt(out.trim(), 10) + 2;
  } catch {
    return 1;
  }
}

const previous = existsSync(file) ? Number.parseInt(readFileSync(file, "utf8").trim(), 10) : NaN;
const next = Number.isFinite(previous) ? previous + 1 : seed();
writeFileSync(file, `${next}\n`);
console.log(`Build number: ${next}`);
