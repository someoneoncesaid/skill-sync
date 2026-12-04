import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  createDefaultSkillsSh,
  loadCollection,
  SKILLS_SH_FILENAME,
  validateSkillsSh,
} from "./collection.mjs";
import { readConfig } from "./config.mjs";
import { fail } from "./errors.mjs";
import { loadSkill } from "./skill.mjs";

function normalizeName(value) {
  return value.toLowerCase().replace(/[\s_]+/g, "-");
}

function sameSkill(left, right) {
  if (left.hash !== right.hash || left.files.length !== right.files.length) return false;
  return left.files.every((file, index) => {
    const other = right.files[index];
    return other && file.path === other.path && file.mode === other.mode;
  });
}

async function pathExists(filename) {
  try {
    await stat(filename);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function writeSkillDirectory(destination, skill) {
  await mkdir(destination, { recursive: true });
  for (const file of skill.files) {
    const filename = path.join(destination, ...file.path.split("/"));
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, file.content, {
      mode: file.mode === "100755" ? 0o755 : 0o644,
    });
    if (file.mode === "100755") await chmod(filename, 0o755);
  }
}

async function replaceSkillDirectory({ destination, source, tempRoot }) {
  const token = randomUUID();
  const temp = path.join(tempRoot, `.skill-sync-tmp-${token}`);
  await rm(temp, { recursive: true, force: true });
  try {
    await writeSkillDirectory(temp, source);
    if (!(await pathExists(destination))) {
      await rename(temp, destination);
      return;
    }

    const backup = `${destination}.skill-sync-backup-${token}`;
    await rename(destination, backup);
    try {
      await rename(temp, destination);
    } catch (error) {
      await rename(backup, destination);
      throw error;
    }
    await rm(backup, { recursive: true, force: true });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function addNamesToGrouping(data, names, groupTitle) {
  if (!groupTitle) return false;
  data.groupings ??= [];
  let group = data.groupings.find(
    (entry) => entry.title.toLowerCase() === groupTitle.toLowerCase(),
  );
  if (!group) {
    group = { title: groupTitle, skills: [] };
    data.groupings.push(group);
  }

  const existing = new Set(group.skills.map(normalizeName));
  let changed = false;
  for (const name of names) {
    const normalized = normalizeName(name);
    if (existing.has(normalized)) continue;
    group.skills.push(name);
    existing.add(normalized);
    changed = true;
  }
  return changed;
}

export async function addSkillsToCollection({
  packRoot,
  skillRoots,
  groupTitle,
  force = false,
}) {
  if (groupTitle !== undefined) {
    if (typeof groupTitle !== "string" || groupTitle.trim().length < 1 || groupTitle.length > 120) {
      fail("INVALID_GROUP_TITLE", "Group title must contain 1 to 120 characters.");
    }
  }

  const config = await readConfig(packRoot);
  if (config.mode !== "collection") {
    fail(
      "NOT_A_COLLECTION",
      `${packRoot} is not a collection. Run skill-sync init --collection first.`,
    );
  }

  if (!skillRoots || skillRoots.length === 0) {
    fail("SKILL_REQUIRED", "Pass at least one skill directory to add.");
  }

  await mkdir(path.join(packRoot, "skills"), { recursive: true });
  const canonicalPackRoot = await realpath(packRoot);
  let collection;
  try {
    collection = await loadCollection(packRoot, { allowMissingGrouping: true });
  } catch (error) {
    if (error?.code !== "COLLECTION_EMPTY" && error?.code !== "NO_SKILLS_FOUND") {
      throw error;
    }
    collection = {
      root: canonicalPackRoot,
      skills: [],
      skillsSh: { exists: false, generated: true, data: null },
    };
  }

  const existingByName = new Map(collection.skills.map((skill) => [skill.name, skill]));
  const plans = [];
  const plannedNames = new Set();
  const skillsRoot = path.join(collection.root, "skills");

  for (const input of skillRoots) {
    const source = await loadSkill(input);
    const destination = path.join(skillsRoot, source.name);
    const destinationRelative = path.relative(collection.root, destination);
    const current = existingByName.get(source.name);

    if (current && current.path !== destinationRelative) {
      fail(
        "DUPLICATE_SKILL_NAME",
        `Collection already contains ${source.name} at ${current.path}.`,
      );
    }

    if (await pathExists(destination)) {
      const existing = await loadSkill(destination);
      if (sameSkill(source, existing)) {
        plans.push({ source, destination, action: "skipped", name: source.name });
        plannedNames.add(source.name);
        continue;
      }
      if (!force) {
        fail(
          "SKILL_EXISTS",
          `${source.name} already exists in the collection with different content. Pass --force to replace it.`,
        );
      }
      plans.push({ source, destination, action: "replaced", name: source.name });
      plannedNames.add(source.name);
      continue;
    }

    if (plannedNames.has(source.name)) {
      fail("DUPLICATE_SOURCE_SKILL", `Two source directories declare skill "${source.name}".`);
    }
    plannedNames.add(source.name);
    plans.push({ source, destination, action: "added", name: source.name });
  }

  const groupingData = collection.skillsSh.exists
    ? JSON.parse(JSON.stringify(collection.skillsSh.data))
    : createDefaultSkillsSh([
        ...collection.skills.map((skill) => skill.name),
        ...plans
          .filter((plan) => plan.action === "added")
          .map((plan) => plan.name),
      ]);
  if (!collection.skillsSh.exists && groupTitle) {
    groupingData.groupings[0].title = groupTitle;
  }

  const targetGroup =
    groupTitle === undefined
      ? groupingData.groupings?.find((group) => group.title.toLowerCase() === "skills")?.title
      : groupTitle;
  if (targetGroup) {
    const names = [...new Set(plans.map((plan) => plan.name))];
    addNamesToGrouping(groupingData, names, targetGroup);
  }

  validateSkillsSh(
    groupingData,
    [...new Set([...collection.skills.map((skill) => skill.name), ...plans.map((plan) => plan.name)])],
  );

  for (const plan of plans) {
    if (plan.action === "skipped") continue;
    await replaceSkillDirectory({
      destination: plan.destination,
      source: plan.source,
      tempRoot: skillsRoot,
    });
  }

  const groupingPath = path.join(collection.root, SKILLS_SH_FILENAME);
  const groupingChanged =
    !collection.skillsSh.exists ||
    JSON.stringify(groupingData) !== JSON.stringify(collection.skillsSh.data);
  if (groupingChanged) {
    await writeFile(groupingPath, `${JSON.stringify(groupingData, null, 2)}\n`, "utf8");
  }

  const updated = await loadCollection(collection.root);
  return {
    collection: {
      name: updated.name,
      root: updated.root,
      skills: updated.skills.map((skill) => skill.name),
    },
    group: targetGroup ?? null,
    added: plans.filter((plan) => plan.action !== "skipped").map((plan) => plan.name),
    skipped: plans.filter((plan) => plan.action === "skipped").map((plan) => plan.name),
    replaced: plans.filter((plan) => plan.action === "replaced").map((plan) => plan.name),
    groupingPath,
    groupingChanged,
  };
}
