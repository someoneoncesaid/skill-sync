import { mkdir, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createConfig,
  parseRepository,
  readConfig,
  writeConfig,
} from "./config.mjs";
import { fail } from "./errors.mjs";

const COLLECTION_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function collectionsRoot() {
  return process.env.SKILL_SYNC_HOME
    ? path.resolve(process.env.SKILL_SYNC_HOME)
    : path.join(os.homedir(), ".skill-sync");
}

export function validateCollectionName(name) {
  if (typeof name !== "string" || !COLLECTION_NAME_PATTERN.test(name)) {
    fail(
      "INVALID_COLLECTION_NAME",
      "Collection name must be 1-64 lowercase letters, digits, dots, underscores, or hyphens.",
    );
  }
  return name;
}

export function collectionPath(name) {
  validateCollectionName(name);
  return path.join(collectionsRoot(), "collections", name);
}

export async function listCollections() {
  const root = path.join(collectionsRoot(), "collections");
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }

  const collections = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    try {
      const info = await stat(directory);
      if (!info.isDirectory()) continue;
      const collection = await getCollection(entry.name);
      if (collection) collections.push(collection);
    } catch {
      // Ignore incomplete or invalid collection directories in the picker.
    }
  }
  return collections.sort((left, right) => left.name.localeCompare(right.name));
}

export async function getCollection(name) {
  const root = collectionPath(name);
  const config = await readConfig(root, { optional: true });
  if (!config) return null;
  if (config.mode !== "collection") {
    fail("NOT_A_COLLECTION", `${root} is not configured as a collection.`);
  }
  return { name, root, config };
}

export async function ensureCollection(
  name,
  {
    repo,
    branch = "main",
    visibility = "private",
    create = true,
    description,
  } = {},
) {
  const existing = await getCollection(name);
  if (existing) {
    if (repo) {
      const requested = parseRepository(repo).fullName;
      if (requested.toLowerCase() !== existing.config.repository.toLowerCase()) {
        fail(
          "COLLECTION_REPOSITORY_MISMATCH",
          `Collection "${name}" is already bound to ${existing.config.repository}, not ${requested}.`,
        );
      }
    }
    await mkdir(path.join(existing.root, "skills"), { recursive: true });
    return { ...existing, created: false };
  }

  if (!repo) {
    fail(
      "COLLECTION_REPO_REQUIRED",
      `Collection "${name}" does not exist yet. Pass --repo <owner/name> on the first add.`,
    );
  }

  const root = collectionPath(name);
  await mkdir(path.join(root, "skills"), { recursive: true, mode: 0o700 });
  const config = createConfig({
    repository: repo,
    branch,
    visibility,
    create,
    mode: "collection",
    description: description ?? `Skill collection ${name}.`,
  });
  await writeConfig(root, config);
  return { name, root, config, created: true };
}
