import { access, lstat, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fail } from "./errors.mjs";
import { discoverSkillDirectories } from "./discovery.mjs";
import {
  computeSkillHash,
  gitBlobSha,
  normalizeContent,
  scanSkillDirectory,
  toPosix,
} from "./files.mjs";
import { loadSkill } from "./skill.mjs";

export const SKILLS_SH_FILENAME = "skills.sh.json";
export const COLLECTION_SKILLS_DIR = "skills";
export const SKILLS_SH_SCHEMA = "https://skills.sh/schemas/skills.sh.schema.json";

const ROOT_KEYS = new Set(["$schema", "schema", "notGrouped", "groupings", "paths"]);
const GROUP_KEYS = new Set(["title", "description", "skills"]);

function normalizeName(value) {
  return value.toLowerCase().replace(/[\s_]+/g, "-");
}

export function createDefaultSkillsSh(skillNames) {
  const groups = [];
  for (let index = 0; index < skillNames.length; index += 500) {
    const chunk = skillNames.slice(index, index + 500);
    groups.push({
      title: groups.length === 0 && skillNames.length <= 500 ? "Skills" : `Skills ${groups.length + 1}`,
      skills: chunk,
    });
  }

  return {
    $schema: SKILLS_SH_SCHEMA,
    notGrouped: "bottom",
    groupings: groups,
  };
}

export function validateSkillsSh(raw, skillNames, source = SKILLS_SH_FILENAME) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail("INVALID_SKILLS_SH", `${source} must contain a JSON object.`);
  }
  for (const key of Object.keys(raw)) {
    if (!ROOT_KEYS.has(key)) {
      fail("INVALID_SKILLS_SH", `${source} contains unsupported key "${key}".`);
    }
  }
  if (!("groupings" in raw) && !("paths" in raw)) {
    fail("INVALID_SKILLS_SH", `${source} requires groupings or paths.`);
  }
  if (raw.notGrouped !== undefined && !["top", "bottom"].includes(raw.notGrouped)) {
    fail("INVALID_SKILLS_SH", `${source} notGrouped must be top or bottom.`);
  }
  for (const key of ["$schema", "schema"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") {
      fail("INVALID_SKILLS_SH", `${source} ${key} must be a string.`);
    }
  }

  const known = new Map(skillNames.map((name) => [normalizeName(name), name]));
  const warnings = [];
  const grouped = new Set();

  if (raw.groupings !== undefined) {
    if (!Array.isArray(raw.groupings) || raw.groupings.length < 1 || raw.groupings.length > 50) {
      fail("INVALID_SKILLS_SH", `${source} groupings must contain 1 to 50 groups.`);
    }
    for (const [index, group] of raw.groupings.entries()) {
      if (!group || typeof group !== "object" || Array.isArray(group)) {
        fail("INVALID_SKILLS_SH", `${source} groupings[${index}] must be an object.`);
      }
      for (const key of Object.keys(group)) {
        if (!GROUP_KEYS.has(key)) {
          fail(
            "INVALID_SKILLS_SH",
            `${source} groupings[${index}] contains unsupported key "${key}".`,
          );
        }
      }
      if (
        typeof group.title !== "string" ||
        group.title.length < 1 ||
        group.title.length > 120
      ) {
        fail("INVALID_SKILLS_SH", `${source} groupings[${index}].title is invalid.`);
      }
      if (group.description !== undefined) {
        if (typeof group.description !== "string" || group.description.length > 500) {
          fail("INVALID_SKILLS_SH", `${source} groupings[${index}].description is invalid.`);
        }
      }
      if (
        !Array.isArray(group.skills) ||
        group.skills.length < 1 ||
        group.skills.length > 500
      ) {
        fail("INVALID_SKILLS_SH", `${source} groupings[${index}].skills is invalid.`);
      }
      for (const name of group.skills) {
        if (typeof name !== "string" || name.length < 1 || name.length > 120) {
          fail("INVALID_SKILLS_SH", `${source} contains an invalid skill identifier.`);
        }
        const normalized = normalizeName(name);
        const knownName = known.get(normalized);
        if (!knownName) {
          warnings.push({
            code: "UNKNOWN_GROUPED_SKILL",
            message: `${source} groups unknown skill "${name}".`,
          });
          continue;
        }
        if (grouped.has(normalized)) {
          warnings.push({
            code: "DUPLICATE_GROUPED_SKILL",
            message: `${source} lists "${name}" more than once; the first group wins.`,
          });
        }
        grouped.add(normalized);
      }
    }
  }

  if (raw.paths !== undefined) {
    if (!Array.isArray(raw.paths) || raw.paths.length < 1) {
      fail("INVALID_SKILLS_SH", `${source} paths must be a non-empty array.`);
    }
    const seen = new Set();
    for (const entry of raw.paths) {
      if (
        typeof entry !== "string" ||
        !entry.startsWith("./") ||
        entry.includes("\\") ||
        entry.split("/").includes("..") ||
        seen.has(entry)
      ) {
        fail("INVALID_SKILLS_SH", `${source} contains an invalid path: ${String(entry)}`);
      }
      seen.add(entry);
    }
    warnings.push({
      code: "CUSTOM_PATHS_PRESERVED",
      message: `${source} paths are preserved, but skill-sync discovers collection skills under skills/.`,
    });
  }

  return { warnings, groupedCount: grouped.size };
}

export async function loadCollection(
  root,
  { allowMissingGrouping = false, description } = {},
) {
  let rootPath = path.resolve(root);
  let rootStat;
  try {
    rootStat = await lstat(rootPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail("SKILL_PATH_NOT_FOUND", `Collection directory does not exist: ${rootPath}`);
    }
    throw error;
  }
  if (rootStat.isSymbolicLink()) {
    rootPath = await realpath(rootPath);
    rootStat = await stat(rootPath);
  } else {
    rootPath = await realpath(rootPath);
  }
  if (!rootStat.isDirectory()) {
    fail("SKILL_PATH_NOT_DIRECTORY", `Collection path is not a directory: ${rootPath}`);
  }

  try {
    const rootSkill = await stat(path.join(rootPath, "SKILL.md"));
    if (rootSkill.isFile()) {
      fail(
        "ROOT_SKILL_NOT_ALLOWED",
        "Collection roots must not contain SKILL.md. Put skills under skills/<name>/SKILL.md.",
      );
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const skillsRoot = path.join(rootPath, COLLECTION_SKILLS_DIR);
  let skillsStat;
  try {
    skillsStat = await stat(skillsRoot);
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail(
        "COLLECTION_SKILLS_DIR_MISSING",
        `Collection requires a ${COLLECTION_SKILLS_DIR}/ directory with one folder per skill.`,
      );
    }
    throw error;
  }
  if (!skillsStat.isDirectory()) {
    fail("COLLECTION_SKILLS_DIR_MISSING", `${COLLECTION_SKILLS_DIR} must be a directory.`);
  }

  const directories = await discoverSkillDirectories([skillsRoot]);
  const skills = [];
  const files = [];
  const warnings = [];
  const names = new Set();
  let totalBytes = 0;

  for (const directory of directories) {
    const skill = await loadSkill(directory);
    if (names.has(skill.name)) {
      const previous = skills.find((entry) => entry.name === skill.name);
      fail(
        "DUPLICATE_SKILL_NAME",
        `Collection contains two skills named "${skill.name}": ${previous.path} and ${toPosix(
          path.relative(rootPath, skill.root),
        )}.`,
      );
    }
    names.add(skill.name);
    warnings.push(...skill.warnings);
    totalBytes += skill.totalBytes;

    const skillPath = toPosix(path.relative(rootPath, skill.root));
    skills.push({
      name: skill.name,
      description: skill.description,
      path: skillPath,
      hash: skill.hash,
      files: skill.files.length,
    });
    for (const file of skill.files) {
      files.push({ ...file, path: `${skillPath}/${file.path}` });
    }
  }

  if (skills.length === 0) {
    fail("COLLECTION_EMPTY", `No skills were found under ${COLLECTION_SKILLS_DIR}/.`);
  }

  const groupingPath = path.join(rootPath, SKILLS_SH_FILENAME);
  let groupingText = null;
  try {
    const groupingStat = await lstat(groupingPath);
    if (groupingStat.isSymbolicLink()) {
      fail("SYMLINK_NOT_ALLOWED", `${SKILLS_SH_FILENAME} must not be a symbolic link.`);
    }
    if (!groupingStat.isFile()) {
      fail("INVALID_SKILLS_SH", `${SKILLS_SH_FILENAME} must be a file.`);
    }
    groupingText = await readFile(groupingPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let skillsSh;
  if (groupingText === null) {
    if (!allowMissingGrouping) {
      fail(
        "SKILLS_SH_MISSING",
        `${SKILLS_SH_FILENAME} is missing. Run "skill-sync init --collection --force" to generate it.`,
      );
    }
    const data = createDefaultSkillsSh(skills.map((skill) => skill.name));
    skillsSh = { exists: false, generated: true, data };
  } else {
    let data;
    try {
      data = JSON.parse(groupingText);
    } catch (error) {
      fail("INVALID_SKILLS_SH", `${SKILLS_SH_FILENAME} is not valid JSON: ${error.message}`);
    }
    const validation = validateSkillsSh(data, skills.map((skill) => skill.name));
    warnings.push(...validation.warnings);
    skillsSh = { exists: true, generated: false, data };

    const content = normalizeContent(Buffer.from(groupingText, "utf8"));
    files.push({
      path: SKILLS_SH_FILENAME,
      content,
      size: content.length,
      mode: "100644",
      sha: gitBlobSha(content),
    });
    totalBytes += content.length;
  }

  files.sort((left, right) =>
    Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)),
  );

  const skillNames = skills.map((skill) => skill.name);
  return {
    mode: "collection",
    name: path.basename(rootPath).replace(/^\.+/, "") || "collection",
    description:
      description?.trim() ||
      `Skill collection with ${skills.length} skills: ${skillNames.slice(0, 8).join(", ")}${
        skillNames.length > 8 ? ", ..." : ""
      }`,
    root: rootPath,
    files,
    hash: computeSkillHash(files),
    totalBytes,
    warnings,
    skills,
    skillsSh,
  };
}

export async function loadArtifact(root, config) {
  if (config.mode === "collection") {
    return loadCollection(root, { description: config.description });
  }
  return loadSkill(root);
}

export async function ensureDefaultSkillsSh(root, collection) {
  const filename = path.join(root, SKILLS_SH_FILENAME);
  try {
    await access(filename);
    return null;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  await writeFile(filename, `${JSON.stringify(collection.skillsSh.data, null, 2)}\n`, "utf8");
  return filename;
}
