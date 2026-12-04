import { readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fail } from "./errors.mjs";

const SKIP_DIRS = new Set([
  ".git",
  ".github",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".pnpm-store",
]);

export function defaultDiscoveryRoots(cwd = process.cwd(), home = os.homedir()) {
  return [
    path.join(cwd, ".agents", "skills"),
    path.join(cwd, ".claude", "skills"),
    path.join(home, ".agents", "skills"),
    path.join(home, ".claude", "skills"),
  ];
}

async function isSkillDirectory(directory) {
  try {
    const info = await stat(path.join(directory, "SKILL.md"));
    return info.isFile();
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return false;
    throw error;
  }
}

async function resolveInputDirectory(input) {
  let directory = path.resolve(input);
  let info;
  try {
    info = await stat(directory);
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail("SKILL_PATH_NOT_FOUND", `Discovery path does not exist: ${directory}`);
    }
    throw error;
  }

  if (info.isFile()) {
    if (path.basename(directory) !== "SKILL.md") {
      fail(
        "INVALID_DISCOVERY_PATH",
        `Discovery path must be a directory or a SKILL.md file: ${directory}`,
      );
    }
    directory = path.dirname(directory);
    info = await stat(directory);
  }

  if (!info.isDirectory()) {
    fail("INVALID_DISCOVERY_PATH", `Discovery path is not a directory: ${directory}`);
  }
  return realpath(directory);
}

async function collectSkillDirectories(root, maxDepth) {
  const results = new Set();
  const visited = new Set();

  async function visit(directory, depth) {
    const resolved = await realpath(directory);
    if (visited.has(resolved)) return;
    visited.add(resolved);

    if (await isSkillDirectory(resolved)) {
      results.add(resolved);
      return;
    }
    if (depth >= maxDepth) return;

    const entries = await readdir(resolved, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );

    for (const entry of entries) {
      if (entry.name === ".DS_Store") continue;
      const absolute = path.join(resolved, entry.name);

      if (entry.isSymbolicLink()) {
        let targetInfo;
        try {
          targetInfo = await stat(absolute);
        } catch (error) {
          if (error?.code === "ENOENT") continue;
          throw error;
        }
        if (!targetInfo.isDirectory()) continue;
        const target = await realpath(absolute);
        if (visited.has(target)) continue;
        if (await isSkillDirectory(target)) {
          results.add(target);
          visited.add(target);
        } else if (depth + 1 < maxDepth) {
          await visit(target, depth + 1);
        }
        continue;
      }

      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      if (await isSkillDirectory(absolute)) {
        results.add(await realpath(absolute));
        continue;
      }
      if (depth + 1 < maxDepth) await visit(absolute, depth + 1);
    }
  }

  await visit(root, 0);
  return [...results].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export async function discoverSkillDirectories(roots, { maxDepth = 3 } = {}) {
  if (!Array.isArray(roots) || roots.length === 0) {
    fail("NO_DISCOVERY_ROOTS", "No discovery roots were provided.");
  }

  const directories = [];
  for (const root of roots) {
    const resolved = await resolveInputDirectory(root);
    directories.push(...(await collectSkillDirectories(resolved, maxDepth)));
  }

  const unique = [...new Set(directories)];
  if (unique.length === 0) {
    fail("NO_SKILLS_FOUND", `No directories containing SKILL.md were found under: ${roots.join(", ")}`);
  }
  return unique;
}
