import path from "node:path";
import {
  createConfig,
  DEFAULT_REPOSITORY_PREFIX,
  DEFAULT_REPOSITORY_SUFFIX,
  decorateRepositoryName,
  parseRepository,
  readConfig,
  writeConfig,
} from "./config.mjs";
import { SkillSyncError, fail } from "./errors.mjs";
import { GitHubClient } from "./github.mjs";
import { publishSkill } from "./publish.mjs";
import { loadSkill } from "./skill.mjs";
import { parseVersion } from "./version.mjs";

export { defaultDiscoveryRoots, discoverSkillDirectories } from "./discovery.mjs";

export function repositoryForSkill({
  owner,
  prefix = DEFAULT_REPOSITORY_PREFIX,
  suffix = DEFAULT_REPOSITORY_SUFFIX,
  skillName,
}) {
  if (typeof owner !== "string" || owner.trim() === "") {
    fail("OWNER_REQUIRED", "Pass --owner <github-owner> for new skill repositories.");
  }
  const name = decorateRepositoryName({ prefix, suffix, skillName });
  return parseRepository(`${owner}/${name}`).fullName;
}

function errorPayload(error) {
  return {
    code: error instanceof SkillSyncError ? error.code : "IMPORT_FAILED",
    message: error?.message ?? String(error),
  };
}

function emptyResult({ dryRun, requiresConfirmation = false }) {
  return {
    dryRun,
    requiresConfirmation,
    applied: false,
    items: [],
    skipped: [],
    failures: [],
  };
}

export async function importSkills({
  directories,
  owner,
  prefix = DEFAULT_REPOSITORY_PREFIX,
  suffix = DEFAULT_REPOSITORY_SUFFIX,
  branch = "main",
  visibility = "private",
  create = true,
  version,
  notes,
  message,
  reuseExisting = false,
  dryRun = false,
  yes = false,
  allowDelete = false,
  strict = false,
  githubFactory = (repository) => new GitHubClient({ repository }),
  onProgress = () => {},
}) {
  const releaseVersion = parseVersion(version).version;
  const result = emptyResult({ dryRun });
  const entries = [];

  for (const root of directories) {
    let skill = null;
    try {
      skill = await loadSkill(root);
      const existingConfig = await readConfig(root, { optional: true });
      const config =
        existingConfig ??
        createConfig({
          repository: repositoryForSkill({
            owner,
            prefix,
            suffix,
            skillName: skill.name,
          }),
          branch,
          visibility,
          create,
        });
      entries.push({
        root,
        skill,
        config,
        existingConfig: Boolean(existingConfig),
      });
    } catch (error) {
      result.failures.push({
        root,
        skill: skill ? { name: skill.name } : null,
        repository: null,
        error: errorPayload(error),
      });
    }
  }

  if (strict && result.failures.length > 0) return result;

  const groups = new Map();
  for (const entry of entries) {
    const key = entry.config.repository.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }

  const selected = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      selected.push(group[0]);
      continue;
    }

    const names = new Set(group.map((entry) => entry.skill.name));
    const hashes = new Set(group.map((entry) => entry.skill.hash));
    if (names.size === 1 && hashes.size === 1) {
      const preferred = group.find((entry) => entry.existingConfig) ?? group[0];
      selected.push(preferred);
      for (const entry of group) {
        if (entry === preferred) continue;
        result.skipped.push({
          root: entry.root,
          skill: { name: entry.skill.name },
          repository: entry.config.repository,
          duplicateOf: preferred.root,
          reason: "same-content",
        });
      }
      continue;
    }

    result.failures.push({
      root: group[0].root,
      skill: { name: group[0].skill.name },
      repository: group[0].config.repository,
      error: {
        code: "DUPLICATE_REPOSITORY",
        message: `${group[0].config.repository} is targeted by different local skills: ${group
          .map((entry) => entry.root)
          .join(", ")}. Remove duplicates or give them separate .skill-sync.json files.`,
      },
    });
  }
  if (strict && result.failures.length > 0) return result;

  const items = [];
  for (const entry of selected) {
    try {
      const github = githubFactory(entry.config.repository);
      const plan = await publishSkill({
        root: entry.root,
        config: entry.config,
        github,
        version: releaseVersion,
        notes,
        message,
        create: entry.config.create,
        allowDelete,
        dryRun: true,
      });

      if (!entry.existingConfig && !reuseExisting && !plan.repositoryCreated) {
        fail(
          "REPOSITORY_EXISTS",
          `${entry.config.repository} already exists. Pass --reuse-existing to bind this local skill to it.`,
        );
      }
      if (plan.changes.deleted.length > 0 && !allowDelete) {
        fail(
          "DELETIONS_NOT_ALLOWED",
          `${entry.config.repository} has remote files that are absent locally. Review with --dry-run and pass --allow-delete.`,
        );
      }

      items.push({
        root: entry.root,
        skill: plan.skill,
        repository: entry.config.repository,
        existingConfig: entry.existingConfig,
        plan,
        configPath: null,
        result: null,
      });
    } catch (error) {
      result.failures.push({
        root: entry.root,
        skill: { name: entry.skill.name },
        repository: entry.config.repository,
        error: errorPayload(error),
      });
    }
  }

  result.items = items;
  result.requiresConfirmation = !dryRun && !yes && items.length > 0;
  if (dryRun || !yes) return result;

  for (const item of items) {
    if (item.existingConfig) continue;
    try {
      const entry = entries.find((candidate) => candidate.root === item.root);
      item.configPath = await writeConfig(item.root, entry.config);
    } catch (error) {
      item.error = errorPayload(error);
      result.failures.push({
        root: item.root,
        skill: item.skill,
        repository: item.repository,
        error: item.error,
      });
    }
  }
  if (strict && result.failures.length > 0) return result;

  for (const item of items) {
    if (item.error) continue;
    try {
      const entry = entries.find((candidate) => candidate.root === item.root);
      const github = githubFactory(item.repository);
      item.result = await publishSkill({
        root: item.root,
        config: entry.config,
        github,
        version: releaseVersion,
        notes,
        message,
        create: entry.config.create,
        allowDelete,
        dryRun: false,
        onProgress: (event) =>
          onProgress({ ...event, skill: item.skill.name, repository: item.repository }),
      });
      result.applied = true;
    } catch (error) {
      item.error = errorPayload(error);
      result.failures.push({
        root: item.root,
        skill: item.skill,
        repository: item.repository,
        error: item.error,
      });
    }
  }

  return result;
}
