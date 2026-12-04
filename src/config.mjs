import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fail } from "./errors.mjs";

export const CONFIG_FILENAME = ".skill-sync.json";
export const CONFIG_VERSION = 1;

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/;

function stripGitSuffix(value) {
  return value.endsWith(".git") ? value.slice(0, -4) : value;
}

export function parseRepository(input) {
  if (typeof input !== "string" || input.trim() === "") {
    fail("INVALID_REPOSITORY", "Repository must be in owner/name form.");
  }

  let value = input.trim();
  if (/^https?:\/\/github\.com\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      fail("INVALID_REPOSITORY", `Invalid GitHub URL: ${input}`);
    }
    if (url.hostname.toLowerCase() !== "github.com" || url.search || url.hash) {
      fail("INVALID_REPOSITORY", "Only plain GitHub repository URLs are supported.");
    }
    value = url.pathname.replace(/^\/+|\/+$/g, "");
  } else if (/^git@github\.com:/i.test(value)) {
    value = value.slice(value.indexOf(":") + 1);
  } else if (/^[a-z]+:\/\//i.test(value) || value.includes("@")) {
    fail("INVALID_REPOSITORY", "Only github.com repositories are supported.");
  }

  value = stripGitSuffix(value.replace(/^\/+|\/+$/g, ""));
  const parts = value.split("/");
  if (parts.length !== 2) {
    fail("INVALID_REPOSITORY", "Repository must be in owner/name form.");
  }

  const [owner, repository] = parts;
  if (!OWNER_PATTERN.test(owner)) {
    fail("INVALID_REPOSITORY", `Invalid GitHub owner: ${owner}`);
  }
  if (
    !REPOSITORY_PATTERN.test(repository) ||
    repository === "." ||
    repository === ".." ||
    repository.endsWith(".")
  ) {
    fail("INVALID_REPOSITORY", `Invalid GitHub repository name: ${repository}`);
  }

  return { owner, name: repository, fullName: `${owner}/${repository}` };
}

export function validateBranch(branch) {
  if (
    typeof branch !== "string" ||
    !BRANCH_PATTERN.test(branch) ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock")
  ) {
    fail("INVALID_BRANCH", `Invalid branch name: ${branch}`);
  }
  return branch;
}

export const DEFAULT_REPOSITORY_PREFIX = "oncesaid";
export const DEFAULT_REPOSITORY_SUFFIX = "skill";
export const DEFAULT_COLLECTION_SUFFIX = "skills";
export const MODES = ["skill", "collection"];

function validateAffix(kind, value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._-]*$/.test(value)) {
    fail(`INVALID_REPOSITORY_${kind.toUpperCase()}`, `Invalid repository ${kind}: ${value}`);
  }
}

export function decorateRepositoryName({
  prefix = DEFAULT_REPOSITORY_PREFIX,
  suffix = DEFAULT_REPOSITORY_SUFFIX,
  skillName,
}) {
  validateAffix("prefix", prefix);
  validateAffix("suffix", suffix);

  let name = skillName;
  if (prefix) {
    const normalizedPrefix = prefix.endsWith("-") ? prefix : `${prefix}-`;
    if (!name.startsWith(normalizedPrefix)) name = `${normalizedPrefix}${name}`;
  }
  if (suffix) {
    const normalizedSuffix = suffix.startsWith("-") ? suffix : `-${suffix}`;
    if (!name.endsWith(normalizedSuffix)) name = `${name}${normalizedSuffix}`;
  }
  return name;
}

export function suggestRepositories({
  owner,
  prefix = DEFAULT_REPOSITORY_PREFIX,
  suffix = DEFAULT_REPOSITORY_SUFFIX,
  skillName,
}) {
  validateAffix("prefix", prefix);
  validateAffix("suffix", suffix);
  if (typeof owner !== "string" || owner.trim() === "") {
    fail("OWNER_REQUIRED", "Pass --owner <github-owner> or configure gh authentication.");
  }

  const decorated = decorateRepositoryName({ prefix, suffix, skillName });
  const candidates = [`${owner}/${decorated}`, `${owner}/${skillName}`];
  const suggestions = [];
  for (const candidate of candidates) {
    try {
      const repository = parseRepository(candidate).fullName;
      if (!suggestions.includes(repository)) suggestions.push(repository);
    } catch {
      // An oversized or otherwise invalid candidate is skipped; the custom prompt remains.
    }
  }
  return suggestions;
}

export function parseRepositoryChoice(answer, suggestions, owner) {
  const value = String(answer ?? "").trim();
  if (value === "") {
    if (suggestions.length === 0) {
      fail("REPOSITORY_REQUIRED", "Enter a repository in owner/name form.");
    }
    return suggestions[0];
  }

  if (/^\d+$/.test(value)) {
    const index = Number(value) - 1;
    if (index < 0 || index >= suggestions.length) {
      fail(
        "REPOSITORY_CHOICE_OUT_OF_RANGE",
        `Choose a number from 1 to ${suggestions.length}, or enter owner/name.`,
      );
    }
    return suggestions[index];
  }

  if (value.includes("/")) return parseRepository(value).fullName;
  if (!owner) {
    fail("INVALID_REPOSITORY", "Enter a full repository name in owner/name form.");
  }
  return parseRepository(`${owner}/${value}`).fullName;
}

export function createConfig({
  repository,
  branch = "main",
  visibility = "private",
  create = true,
  mode = "skill",
  description,
}) {
  const parsedRepository = parseRepository(repository);
  if (!["private", "public"].includes(visibility)) {
    fail("INVALID_VISIBILITY", `Visibility must be private or public, got ${visibility}.`);
  }
  if (!MODES.includes(mode)) {
    fail("INVALID_MODE", `Mode must be skill or collection, got ${mode}.`);
  }
  if (description !== undefined && typeof description !== "string") {
    fail("INVALID_DESCRIPTION", "Repository description must be a string.");
  }

  const config = {
    version: CONFIG_VERSION,
    mode,
    repository: parsedRepository.fullName,
    branch: validateBranch(branch),
    visibility,
    create: Boolean(create),
  };
  if (description !== undefined && description.trim() !== "") {
    config.description = description.trim();
  }
  return config;
}

export function normalizeConfig(raw, source = CONFIG_FILENAME) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail("INVALID_CONFIG", `${source} must contain a JSON object.`);
  }
  if (raw.version !== CONFIG_VERSION) {
    fail(
      "INVALID_CONFIG",
      `${source} has version ${String(raw.version)}; expected version ${CONFIG_VERSION}.`,
    );
  }

  const repository = parseRepository(raw.repository).fullName;
  const branch = validateBranch(raw.branch ?? "main");
  const visibility = raw.visibility ?? "private";
  if (!["private", "public"].includes(visibility)) {
    fail("INVALID_CONFIG", `${source} visibility must be private or public.`);
  }

  const mode = raw.mode ?? "skill";
  if (!MODES.includes(mode)) {
    fail("INVALID_CONFIG", `${source} mode must be skill or collection.`);
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    fail("INVALID_CONFIG", `${source} description must be a string.`);
  }

  const config = {
    version: CONFIG_VERSION,
    mode,
    repository,
    branch,
    visibility,
    create: raw.create === undefined ? true : Boolean(raw.create),
  };
  if (raw.description !== undefined && raw.description.trim() !== "") {
    config.description = raw.description.trim();
  }
  return config;
}

export async function readConfig(root, { optional = false } = {}) {
  const filename = path.join(root, CONFIG_FILENAME);
  let text;
  try {
    text = await readFile(filename, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      if (optional) return null;
      fail(
        "CONFIG_NOT_FOUND",
        `No ${CONFIG_FILENAME} found in ${root}. Run "skill-sync init" first.`,
      );
    }
    throw error;
  }

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    fail("INVALID_CONFIG", `${filename} is not valid JSON: ${error.message}`);
  }
  return normalizeConfig(raw, filename);
}

export async function writeConfig(root, config, { force = false } = {}) {
  const filename = path.join(root, CONFIG_FILENAME);
  if (!force) {
    try {
      await access(filename);
      fail("CONFIG_EXISTS", `${filename} already exists. Pass --force to overwrite it.`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  const normalized = normalizeConfig(config);
  await writeFile(filename, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return filename;
}
