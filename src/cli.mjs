import { parseArgs } from "node:util";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { SkillSyncError, fail } from "./errors.mjs";
import {
  CONFIG_FILENAME,
  createConfig,
  DEFAULT_COLLECTION_SUFFIX,
  DEFAULT_REPOSITORY_PREFIX,
  DEFAULT_REPOSITORY_SUFFIX,
  parseRepository,
  parseRepositoryChoice,
  readConfig,
  suggestRepositories,
  writeConfig,
} from "./config.mjs";
import { ensureDefaultSkillsSh, loadCollection } from "./collection.mjs";
import { addSkillsToCollection } from "./collection-add.mjs";
import {
  ensureCollection,
  getCollection,
  listCollections,
  validateCollectionName,
} from "./collection-store.mjs";
import { canPrompt, withPrompt } from "./interactive.mjs";
import { parseVersion } from "./version.mjs";
import { loadSkill } from "./skill.mjs";
import { formatBytes } from "./files.mjs";
import {
  assertGitHubReady,
  checkGitHubCli,
  getAuthenticatedLogin,
  GitHubClient,
} from "./github.mjs";
import {
  defaultDiscoveryRoots,
  discoverSkillDirectories,
  importSkills,
} from "./import.mjs";
import { publishSkill } from "./publish.mjs";
import { getStatus } from "./status.mjs";

const HELP = `skill-sync - publish local agent skills to GitHub

Usage:
  skill-sync init [path] [--repo <owner/name>] [options]
  skill-sync publish [path] (--version <semver> | --bump <part>) [options]
  skill-sync import [path...] --version <semver> [options]
  skill-sync collection add <name> [skill...] [options]
  skill-sync collection publish <name> (--version <semver> | --bump <part>) [options]
  skill-sync collection status <name> [--json]
  skill-sync status [path] [--json]
  skill-sync doctor [--json]

Commands:
  init       Validate a local skill or collection and write .skill-sync.json
  publish    Sync a skill or collection to GitHub with a versioned release
  import     Discover existing local skills and create one repository each
  collection Add a skill to a managed collection or publish that collection
  status     Compare local content with the remote branch
  doctor     Check Node, gh, authentication, and local config

Global:
  -h, --help       Show help
      --version    Show skill-sync version

Run skill-sync with no arguments in a terminal for an interactive menu.

Init options:
  --repo <owner/name>   Target GitHub repository; prompted when omitted
  --owner <owner>       Owner used for suggested repository names
  --prefix <prefix>     Suggested repository prefix (default: oncesaid)
  --suffix <suffix>     Suggested repository suffix (default: skill / skills)
  --collection          Initialize a multi-skill collection repository
  --description <text>  Repository description for a collection
  --branch <name>       Branch to publish to (default: main)
  --private             Create a private repository (default)
  --public              Create a public repository
  --no-create           Refuse to create the repository if it is missing
  --no-input            Use the first suggestion without prompting
  --force               Overwrite an existing ${CONFIG_FILENAME}
  --json                Print machine-readable output

Publish options:
  --version <semver>    Explicit version, for example 1.2.3
  --bump <part>         patch, minor, or major, based on the latest stable tag
  --notes <text>        GitHub release notes
  --notes-file <file>   Read release notes from a file
  --message <text>      Git commit message
  --dry-run             Show the plan without changing GitHub
  --allow-delete        Allow remote files that are absent locally to be deleted
  --create              Allow repository creation even if config disables it
  --no-create           Refuse repository creation for this run
  --json                Print machine-readable output

Collection options:
  --repo <owner/name>   Repository for a new managed collection
  --group <title>       Add the skill to this skills.sh group
  --description <text>  Description for a new collection
  --force               Replace a same-name skill with different content
  --branch <name>       Branch for a new collection (default: main)
  --private / --public  Visibility for a new collection (default: private)
  --no-create           Refuse to create the repository
  --json                Machine-readable output

Import options:
  --version <semver>    Initial version for every imported skill (required)
  --owner <owner>       GitHub user or organization (default: active gh user)
  --prefix <prefix>     Repository name prefix (default: oncesaid)
  --suffix <suffix>     Repository name suffix (default: skill)
  --branch <name>       Branch for new repositories (default: main)
  --private             Create private repositories (default)
  --public              Create public repositories
  --no-create           Refuse to create missing repositories
  --reuse-existing      Allow binding to repositories that already exist
  --discover            Also scan project and user skill directories
  --scan <dir>          Add a discovery root; can be repeated
  --dry-run             Show all import plans without changing anything
  --yes                 Apply the plan; required for non-dry-run imports
  --strict              Abort the whole import if any skill fails planning
  --allow-delete        Allow deletions in existing repositories
  --notes <text>        GitHub release notes for all initial releases
  --notes-file <file>   Read release notes from a file
  --message <text>      Git commit message for all initial releases
  --json                Print machine-readable output

Examples:
  skill-sync init ./my-skill
  skill-sync init ./my-skill --repo acme/oncesaid-my-skill --private
  skill-sync init ./my-pack --collection --repo acme/oncesaid-my-pack-skills
  skill-sync publish ./my-skill --version 1.0.0 --notes "Initial release"
  skill-sync publish ./my-skill --bump patch
  skill-sync import ./skills --owner acme --version 0.1.0 --dry-run
  skill-sync import --discover --owner acme --version 0.1.0
  skill-sync import --discover --owner acme --version 0.1.0 --yes
  skill-sync collection add labs --repo acme/oncesaid-labs-skills --group Lark
  skill-sync collection publish labs --version 1.0.0
  skill-sync collection status labs
  skill-sync publish ./my-pack --version 1.0.0
  skill-sync status ./my-pack
`;

async function readPackageVersion() {
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  return manifest.version;
}

function resolveRoot(positionals) {
  if (positionals.length > 1) {
    fail("TOO_MANY_ARGUMENTS", `Expected one skill directory, got ${positionals.length}.`);
  }
  return path.resolve(process.cwd(), positionals[0] ?? ".");
}

function printWarnings(warnings) {
  const seen = new Set();
  for (const warning of warnings) {
    if (seen.has(warning.message)) continue;
    seen.add(warning.message);
    process.stderr.write(`warning: ${warning.message}\n`);
  }
}

function changeLine(changes) {
  return `+${changes.added.length} ~${changes.modified.length} -${changes.deleted.length}`;
}

function listChanges(changes) {
  const lines = [];
  for (const [label, entries] of [
    ["add", changes.added],
    ["modify", changes.modified],
    ["delete", changes.deleted],
  ]) {
    for (const entry of entries) lines.push(`  ${label.padEnd(6)} ${entry}`);
  }
  return lines;
}

function printArtifactHeading(result) {
  if (result.mode === "collection") {
    process.stdout.write(`Collection: ${result.skill.name} (${result.skills.length} skills)\n`);
    process.stdout.write(`Skills: ${result.skills.map((skill) => skill.name).join(", ")}\n`);
  } else {
    process.stdout.write(`Skill: ${result.skill.name}\n`);
  }
}

function printPublishResult(result, { interactiveConfirm = false } = {}) {
  if (result.status === "already-published") {
    process.stdout.write(`Already published: ${result.repository}@${result.tag}\n`);
    printArtifactHeading(result);
    process.stdout.write(`Release: ${result.releaseUrl ?? "existing release"}\n`);
    return;
  }

  if (result.dryRun) {
    process.stdout.write(`Publish plan: ${result.repository}@${result.tag}\n`);
    printArtifactHeading(result);
    process.stdout.write(`Branch: ${result.branch}\n`);
    process.stdout.write(`Visibility: ${result.visibility}\n`);
    process.stdout.write(
      `Files: ${result.skill.files} (${formatBytes(result.skill.bytes)}), changes ${changeLine(result.changes)}\n`,
    );
    const changed = listChanges(result.changes);
    if (changed.length > 0) process.stdout.write(`${changed.slice(0, 30).join("\n")}\n`);
    if (changed.length > 30) process.stdout.write(`  ... ${changed.length - 30} more\n`);
    process.stdout.write(`Actions: ${result.actions.join(", ")}\n`);
    process.stdout.write(
      `${result.mode === "collection" ? "Discover" : "Install"} after publish: ${result.installCommand}\n`,
    );
    if (interactiveConfirm) {
      process.stdout.write("Plan only. Confirm below to publish.\n");
    } else {
      process.stdout.write("No changes were made. Re-run without --dry-run to publish.\n");
    }
    return;
  }

  process.stdout.write(`Published: ${result.repository}@${result.tag}\n`);
  printArtifactHeading(result);
  process.stdout.write(`Commit: ${result.commitSha}${result.commitCreated ? "" : " (existing)"}\n`);
  process.stdout.write(
    `Repository: ${result.repositoryCreated ? "created" : "existing"}; tag: ${
      result.tagCreated ? "created" : "existing"
    }; release: ${result.releaseCreated ? "created" : "existing"}\n`,
  );
  process.stdout.write(`Release: ${result.releaseUrl ?? "unknown"}\n`);
  if (result.recovered) {
    process.stdout.write("Recovered a previous partial publish by creating the missing release.\n");
  }
  process.stdout.write(
    `${result.mode === "collection" ? "Discover" : "Install"}: ${result.installCommand}\n`,
  );
}

async function promptRepository({ suggestions, owner }) {
  const lines = ["Target repository:"];
  if (suggestions.length > 0) {
    suggestions.forEach((suggestion, index) => {
      lines.push(
        `  ${index + 1}) ${suggestion}${index === 0 ? " (recommended)" : ""}`,
      );
    });
    lines.push(
      `Choose 1-${suggestions.length}, enter a repo name or owner/name, or press Enter [1]:`,
    );
  } else {
    lines.push("Enter a repository in owner/name form:");
  }

  const readline = createInterface({ input: process.stdin, output: process.stderr });
  try {
    while (true) {
      const answer = await readline.question(`${lines.join("\n")}\n> `);
      try {
        return parseRepositoryChoice(answer, suggestions, owner);
      } catch (error) {
        if (!(error instanceof SkillSyncError)) throw error;
        process.stderr.write(`${error.message}\n`);
      }
    }
  } finally {
    readline.close();
  }
}

async function resolveInitRepository({ values, name, collection }) {
  if (values.repo) return values.repo;

  let owner = values.owner;
  if (!owner) {
    await assertGitHubReady();
    owner = await getAuthenticatedLogin();
  }

  const defaultSuffix = collection
    ? DEFAULT_COLLECTION_SUFFIX
    : DEFAULT_REPOSITORY_SUFFIX;
  const suggestions = suggestRepositories({
    owner,
    prefix: values.prefix ?? DEFAULT_REPOSITORY_PREFIX,
    suffix: values.suffix ?? defaultSuffix,
    skillName: name,
  });
  const interactive =
    Boolean(process.stdin.isTTY) && !values["no-input"] && !values.json;

  if (interactive) {
    return promptRepository({ suggestions, owner });
  }

  if (suggestions.length === 0) {
    fail(
      "REPOSITORY_REQUIRED",
      "Could not derive a valid repository name. Pass --repo <owner/name>.",
    );
  }
  return suggestions[0];
}

async function runInit(positionals, values) {
  const root = resolveRoot(positionals);
  if (values.private && values.public) {
    fail("VISIBILITY_CONFLICT", "Pass only one of --private or --public.");
  }

  const collection = Boolean(values.collection);
  const artifact = collection
    ? await loadCollection(root, { allowMissingGrouping: true })
    : await loadSkill(root);
  const repository = await resolveInitRepository({
    values,
    name: artifact.name,
    collection,
  });
  const config = createConfig({
    repository,
    branch: values.branch ?? "main",
    visibility: values.public ? "public" : "private",
    create: !values["no-create"],
    mode: collection ? "collection" : "skill",
    description: collection ? values.description ?? artifact.description : undefined,
  });
  const skillsShPath = collection ? await ensureDefaultSkillsSh(root, artifact) : null;
  const filename = await writeConfig(root, config, { force: Boolean(values.force) });

  if (values.json) {
    const payload = { config, configPath: filename };
    if (collection) {
      payload.collection = {
        name: artifact.name,
        skills: artifact.skills.map((skill) => skill.name),
        skillsShPath,
      };
    } else {
      payload.skill = { name: artifact.name };
    }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  printWarnings(artifact.warnings);
  process.stdout.write(`Initialized: ${filename}\n`);
  if (collection) {
    process.stdout.write(`Collection: ${artifact.name} (${artifact.skills.length} skills)\n`);
    process.stdout.write(`Skills: ${artifact.skills.map((skill) => skill.name).join(", ")}\n`);
    if (skillsShPath) process.stdout.write(`Generated: ${skillsShPath}\n`);
  } else {
    process.stdout.write(`Skill: ${artifact.name}\n`);
  }
  process.stdout.write(`Repository: ${config.repository} (${config.visibility}, ${config.branch})\n`);
  process.stdout.write(
    `Next: skill-sync publish ${JSON.stringify(root)} --version 0.1.0 --dry-run\n`,
  );
}

async function runPublish(positionals, values) {
  let next = { ...values };
  const interactive = canPrompt() && !values.json;
  let prompted = false;

  if (!next.version && !next.bump) {
    if (!interactive) {
      fail("VERSION_REQUIRED", "Pass --version <semver> or --bump patch|minor|major.");
    }
    Object.assign(next, await promptPublishVersion());
    prompted = true;
  }

  if (!prompted || next["dry-run"]) {
    return runPublishOnce(positionals, next);
  }

  await runPublishOnce(positionals, {
    ...next,
    "dry-run": true,
    _interactiveConfirm: true,
  });
  const apply = await withPrompt((session) =>
    session.confirm({
      message: "Publish this plan now?",
      defaultValue: false,
    }),
  );
  if (!apply) {
    process.stdout.write("No changes were made.\n");
    return;
  }
  return runPublishOnce(positionals, { ...next, "dry-run": false });
}

async function runPublishOnce(positionals, values) {
  const root = resolveRoot(positionals);
  if (values.version && values.bump) {
    fail("VERSION_CONFLICT", "Pass only one of --version or --bump.");
  }
  if (!values.version && !values.bump) {
    fail("VERSION_REQUIRED", "Pass --version <semver> or --bump patch|minor|major.");
  }
  if (values.bump && !["patch", "minor", "major"].includes(values.bump)) {
    fail("INVALID_BUMP", `Invalid bump "${values.bump}". Use patch, minor, or major.`);
  }
  if (values.notes && values["notes-file"]) {
    fail("NOTES_CONFLICT", "Pass only one of --notes or --notes-file.");
  }
  if (values.create && values["no-create"]) {
    fail("CREATE_CONFLICT", "Pass only one of --create or --no-create.");
  }

  const config = await readConfig(root);
  const github = new GitHubClient({ repository: config.repository });
  await assertGitHubReady();

  let notes = values.notes;
  if (values["notes-file"]) {
    const notesPath = path.resolve(process.cwd(), values["notes-file"]);
    notes = await readFile(notesPath, "utf8");
    if (notes.trim() === "") fail("EMPTY_NOTES", `${notesPath} is empty.`);
  }

  const create = values.create ? true : values["no-create"] ? false : config.create;
  let uploadMessageShown = false;
  const result = await publishSkill({
    root,
    config,
    github,
    version: values.version,
    bump: values.bump,
    notes,
    message: values.message,
    create,
    allowDelete: Boolean(values["allow-delete"]),
    dryRun: Boolean(values["dry-run"]),
    onProgress: (event) => {
      if (values.json) return;
      if (event.phase === "upload") {
        if (!uploadMessageShown) {
          process.stderr.write(`Uploading ${event.total} changed file(s)...\n`);
          uploadMessageShown = true;
        }
        return;
      }
      if (event.phase === "repository") process.stderr.write("Creating repository...\n");
      if (event.phase === "initialize") process.stderr.write("Initializing empty repository...\n");
      if (event.phase === "tree") process.stderr.write("Creating Git tree...\n");
      if (event.phase === "commit") process.stderr.write("Creating commit...\n");
      if (event.phase === "tag") process.stderr.write("Creating tag...\n");
      if (event.phase === "release") process.stderr.write("Creating release...\n");
    },
  });

  if (values.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  printWarnings(result.warnings);
  printPublishResult(result, {
    interactiveConfirm: Boolean(values._interactiveConfirm),
  });
}

function printImportItem(item) {
  const summary = item.result ?? item.plan;
  const prefix = item.result
    ? summary.status === "already-published"
      ? "unchanged"
      : "published"
    : item.error
      ? "failed"
      : "planned";
  process.stdout.write(
    `${prefix.padEnd(9)} ${item.skill.name} -> ${item.repository}@${summary.tag}\n`,
  );
  process.stdout.write(
    `          ${summary.repositoryCreated ? "new repository" : "existing repository"}, changes ${changeLine(
      summary.changes,
    )}, config ${item.existingConfig ? "existing" : "will be created"}\n`,
  );
}

async function runImport(positionals, values) {
  if (!values.version) {
    fail("VERSION_REQUIRED", "Pass --version <semver> for the initial release.");
  }
  if (values.private && values.public) {
    fail("VISIBILITY_CONFLICT", "Pass only one of --private or --public.");
  }
  if (values.notes && values["notes-file"]) {
    fail("NOTES_CONFLICT", "Pass only one of --notes or --notes-file.");
  }

  const roots = [...positionals, ...(values.scan ?? [])];
  if (values.discover) {
    for (const root of defaultDiscoveryRoots()) {
      if (existsSync(root)) roots.push(root);
    }
  }
  if (roots.length === 0) roots.push(process.cwd());

  let notes = values.notes;
  if (values["notes-file"]) {
    const notesPath = path.resolve(process.cwd(), values["notes-file"]);
    notes = await readFile(notesPath, "utf8");
    if (notes.trim() === "") fail("EMPTY_NOTES", `${notesPath} is empty.`);
  }

  await assertGitHubReady();
  const owner = values.owner ?? (await getAuthenticatedLogin());
  const directories = await discoverSkillDirectories(roots);
  const announced = new Set();
  const result = await importSkills({
    directories,
    owner,
    prefix: values.prefix ?? DEFAULT_REPOSITORY_PREFIX,
    suffix: values.suffix ?? DEFAULT_REPOSITORY_SUFFIX,
    branch: values.branch ?? "main",
    visibility: values.public ? "public" : "private",
    create: !values["no-create"],
    version: values.version,
    notes,
    message: values.message,
    reuseExisting: Boolean(values["reuse-existing"]),
    dryRun: Boolean(values["dry-run"]),
    yes: Boolean(values.yes),
    allowDelete: Boolean(values["allow-delete"]),
    strict: Boolean(values.strict),
    onProgress: (event) => {
      if (values.json || announced.has(event.repository)) return;
      announced.add(event.repository);
      process.stderr.write(`Publishing ${event.skill} -> ${event.repository}...\n`);
    },
  });

  if (values.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const item of result.items) printImportItem(item);
    for (const skipped of result.skipped) {
      process.stdout.write(
        `skipped   ${skipped.skill.name} -> ${skipped.repository} (same content as ${skipped.duplicateOf})\n`,
      );
    }
    for (const failure of result.failures) {
      process.stderr.write(
        `failed  ${failure.root}: ${failure.error.code}: ${failure.error.message}\n`,
      );
    }

    const skippedText = result.skipped.length
      ? ` ${result.skipped.length} duplicate(s) skipped.`
      : "";
    if (result.requiresConfirmation) {
      process.stdout.write(
        `\nPlan ready for ${result.items.length} skill(s).${skippedText} No changes were made. Re-run with --yes to apply.\n`,
      );
    } else if (!result.applied) {
      process.stdout.write(`\nNo changes were made.${skippedText}\n`);
    } else {
      const succeeded = result.items.filter((item) => item.result).length;
      process.stdout.write(
        `\nImported ${succeeded} skill(s)${result.failures.length ? `; ${result.failures.length} failed` : ""}.${skippedText}\n`,
      );
    }
  }

  if (result.failures.length > 0) process.exitCode = 1;
}

async function chooseCollection({ allowNew = true, message = "Collection:" } = {}) {
  const collections = await listCollections();
  return withPrompt(async (session) => {
    const choices = collections.map((collection) => ({
      label: collection.name,
      description: collection.config.repository,
      value: collection.name,
    }));
    if (allowNew) choices.push({ label: "New collection", value: "__new__" });
    if (choices.length === 0) {
      fail(
        "COLLECTION_NOT_FOUND",
        "No managed collections exist yet. Create one with collection add.",
      );
    }
    const selected = await session.select({
      message,
      choices,
      defaultIndex: 0,
    });
    if (selected.value !== "__new__") return selected.value;
    return session.text({
      message: "New collection name",
      validate: (value) => {
        validateCollectionName(value);
        if (collections.some((collection) => collection.name === value)) {
          throw new Error(`Collection "${value}" already exists.`);
        }
      },
    });
  });
}

async function promptCollectionRepository(name) {
  return withPrompt((session) =>
    session.text({
      message: `Repository for collection "${name}" (owner/name)`,
      validate: (value) => {
        parseRepository(value);
      },
    }),
  );
}

async function promptCollectionGroup(name) {
  let defaultGroup = "Skills";
  const collection = await getCollection(name);
  if (collection) {
    try {
      const loaded = await loadCollection(collection.root, { allowMissingGrouping: true });
      const titles = loaded.skillsSh.data?.groupings?.map((group) => group.title) ?? [];
      if (titles.length > 0) defaultGroup = titles[0];
    } catch {
      // Keep the default if the collection is temporarily incomplete.
    }
  }

  return withPrompt((session) =>
    session.text({
      message: "skills.sh group",
      defaultValue: defaultGroup,
      validate: (answer) => {
        if (answer.length < 1 || answer.length > 120) {
          throw new Error("Group title must contain 1 to 120 characters.");
        }
      },
    }),
  );
}

async function promptPublishVersion() {
  const selected = await withPrompt((session) =>
    session.select({
      message: "Version:",
      choices: [
        { label: "Patch", description: "bug fixes and corrections", value: "patch" },
        { label: "Minor", description: "backward-compatible additions", value: "minor" },
        { label: "Major", description: "breaking workflow changes", value: "major" },
        { label: "Custom version", value: "custom" },
      ],
      defaultIndex: 0,
    }),
  );
  if (selected.value !== "custom") return { bump: selected.value };

  const version = await withPrompt((session) =>
    session.text({
      message: "Version (for example 1.2.3)",
      validate: (value) => {
        parseVersion(value);
      },
    }),
  );
  return { version: parseVersion(version).version };
}

async function runCollectionAdd(positionals, values) {
  let name = positionals[0];
  const nameProvided = Boolean(name);
  const interactive = canPrompt() && !values.json;

  if (!name) {
    if (!interactive) fail("COLLECTION_NAME_REQUIRED", "Pass a collection name.");
    name = await chooseCollection({ message: "Add current skill to collection:" });
  }
  if (values.private && values.public) {
    fail("VISIBILITY_CONFLICT", "Pass only one of --private or --public.");
  }

  let repo = values.repo;
  let group = values.group;
  const existing = await getCollection(name);
  if (!existing && !repo && interactive) {
    repo = await promptCollectionRepository(name);
  }
  if (group === undefined && interactive && (!nameProvided || values._guided)) {
    group = await promptCollectionGroup(name);
  }

  const collection = await ensureCollection(name, {
    repo,
    branch: values.branch ?? "main",
    visibility: values.public ? "public" : "private",
    create: !values["no-create"],
    description: values.description,
  });
  const skillRoots = (positionals.length > 1 ? positionals.slice(1) : [process.cwd()]).map(
    (entry) => path.resolve(process.cwd(), entry),
  );
  const result = await addSkillsToCollection({
    packRoot: collection.root,
    skillRoots,
    groupTitle: group,
    force: Boolean(values.force),
  });

  if (values.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          collection: {
            name,
            path: collection.root,
            repository: collection.config.repository,
            created: collection.created,
          },
          ...result,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  process.stdout.write(`Collection: ${name}\n`);
  process.stdout.write(`Storage: ${collection.root}\n`);
  process.stdout.write(`Repository: ${collection.config.repository}\n`);
  if (collection.created) process.stdout.write("Collection config: created\n");
  if (result.added.length) process.stdout.write(`Added: ${result.added.join(", ")}\n`);
  if (result.replaced.length) process.stdout.write(`Replaced: ${result.replaced.join(", ")}\n`);
  if (result.skipped.length) process.stdout.write(`Skipped: ${result.skipped.join(", ")}\n`);
  if (result.group) process.stdout.write(`Group: ${result.group}\n`);
  process.stdout.write(`Skills: ${result.collection.skills.join(", ")}\n`);
  process.stdout.write(
    `Next: skill-sync collection publish ${name} --version 0.1.0 --dry-run\n`,
  );
}

async function runCollectionPublish(positionals, values) {
  let name = positionals[0];
  if (positionals.length > 1) {
    fail("TOO_MANY_ARGUMENTS", "collection publish accepts one collection name.");
  }
  if (!name) {
    if (!canPrompt() || values.json) {
      fail("COLLECTION_NAME_REQUIRED", "Pass a collection name.");
    }
    name = await chooseCollection({ allowNew: false, message: "Publish collection:" });
  }
  const collection = await getCollection(name);
  if (!collection) {
    fail(
      "COLLECTION_NOT_FOUND",
      `Collection "${name}" does not exist. Run collection add first.`,
    );
  }
  await runPublish([collection.root], values);
}

async function runCollectionStatus(positionals, values) {
  let name = positionals[0];
  if (positionals.length > 1) {
    fail("TOO_MANY_ARGUMENTS", "collection status accepts one collection name.");
  }
  if (!name) {
    if (!canPrompt() || values.json) {
      fail("COLLECTION_NAME_REQUIRED", "Pass a collection name.");
    }
    name = await chooseCollection({ allowNew: false, message: "Collection status:" });
  }
  const collection = await getCollection(name);
  if (!collection) {
    fail(
      "COLLECTION_NOT_FOUND",
      `Collection "${name}" does not exist. Run collection add first.`,
    );
  }
  await runStatus([collection.root], values);
}

async function runStatus(positionals, values) {
  const root = resolveRoot(positionals);
  const config = await readConfig(root);
  const github = new GitHubClient({ repository: config.repository });
  await assertGitHubReady();
  const result = await getStatus({ root, config, github });

  if (values.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  printWarnings(result.warnings);
  process.stdout.write(`State: ${result.state}\n`);
  if (result.mode === "collection") {
    process.stdout.write(`Collection: ${result.skill.name} (${result.skills.length} skills)\n`);
    process.stdout.write(`Skills: ${result.skills.map((skill) => skill.name).join(", ")}\n`);
  } else {
    process.stdout.write(`Skill: ${result.skill.name}\n`);
  }
  process.stdout.write(`Repository: ${result.repository} (${result.branch})\n`);
  process.stdout.write(
    `Local: ${result.skill.files} files, ${formatBytes(result.skill.bytes)}, sha256 ${result.skill.hash}\n`,
  );
  process.stdout.write(
    `Remote: ${
      result.remote.exists
        ? `${result.remote.visibility}, branch ${result.remote.branchSha ?? "missing"}${
            result.remote.visibilityMatches ? "" : ` (config expects ${result.expectedVisibility})`
          }${result.remote.branchIsDefault ? "" : " (not the default branch)"}`
        : "missing"
    }\n`,
  );
  process.stdout.write(`Changes: ${changeLine(result.changes)}\n`);
  for (const line of listChanges(result.changes)) process.stdout.write(`${line}\n`);
  if (result.versions.length > 0) {
    process.stdout.write(`Versions: ${result.versions.map((entry) => entry.tag).join(", ")}\n`);
  }
  if (result.installCommand) {
    process.stdout.write(
      `${result.mode === "collection" ? "Discover" : "Install"}: ${result.installCommand}\n`,
    );
  }
}

function nodeVersionOkay(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  const [requiredMajor, requiredMinor, requiredPatch] = [22, 11, 0];
  if (major !== requiredMajor) return major > requiredMajor;
  if (minor !== requiredMinor) return minor > requiredMinor;
  return patch >= requiredPatch;
}

async function runDoctor(values) {
  const node = {
    version: process.versions.node,
    ok: nodeVersionOkay(process.versions.node),
  };
  const gh = await checkGitHubCli();

  let config = { path: null, valid: null, message: null };
  try {
    const loaded = await readConfig(process.cwd(), { optional: true });
    if (loaded) {
      config = { path: path.join(process.cwd(), CONFIG_FILENAME), valid: true, message: null };
    }
  } catch (error) {
    config = {
      path: path.join(process.cwd(), CONFIG_FILENAME),
      valid: false,
      message: error.message,
    };
  }

  const ok = node.ok && gh.installed && gh.authenticated && config.valid !== false;
  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ok, node, gh, config }, null, 2)}\n`);
  } else {
    process.stdout.write(`Node: ${node.version} ${node.ok ? "ok" : "requires >=22.11.0"}\n`);
    process.stdout.write(
      `GitHub CLI: ${gh.installed ? gh.version : "not installed"} ${
        gh.authenticated ? `(authenticated${gh.account ? ` as ${gh.account}` : ""})` : "(not authenticated)"
      }\n`,
    );
    if (gh.message) process.stdout.write(`GitHub CLI detail: ${gh.message}\n`);
    process.stdout.write(
      `Config: ${
        config.valid === true
          ? `${config.path} ok`
          : config.valid === false
            ? `${config.path} invalid`
            : "not found in the current directory"
      }\n`,
    );
    if (config.message) process.stdout.write(`Config detail: ${config.message}\n`);
  }

  if (!ok) process.exitCode = 1;
}

async function runInteractiveMenu() {
  const action = await withPrompt((session) =>
    session.select({
      message: "skill-sync — what do you want to do?",
      choices: [
        {
          label: "Publish current skill",
          description: "single-skill repository",
          value: "publish-skill",
        },
        {
          label: "Add current skill to a collection",
          description: "local only; publish separately",
          value: "collection-add",
        },
        {
          label: "Publish a collection",
          description: "shared repository and version",
          value: "collection-publish",
        },
        {
          label: "Show collection status",
          value: "collection-status",
        },
        {
          label: "Initialize current skill",
          description: "bind it to a GitHub repository",
          value: "init-skill",
        },
        {
          label: "Show status for current skill",
          value: "status-skill",
        },
        {
          label: "Run environment doctor",
          value: "doctor",
        },
        {
          label: "Show help",
          value: "help",
        },
        {
          label: "Exit",
          value: "exit",
        },
      ],
      defaultIndex: 0,
    }),
  );

  switch (action.value) {
    case "publish-skill":
      await runPublish([], {});
      break;
    case "collection-add":
      await runCollectionAdd([], { _guided: true });
      break;
    case "collection-publish":
      await runCollectionPublish([], {});
      break;
    case "collection-status":
      await runCollectionStatus([], {});
      break;
    case "init-skill":
      await runInit([], {});
      break;
    case "status-skill":
      await runStatus([], {});
      break;
    case "doctor":
      await runDoctor({});
      break;
    case "help":
      process.stdout.write(HELP);
      break;
    default:
      break;
  }
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 0) {
    if (canPrompt()) {
      await runInteractiveMenu();
      return;
    }
    process.stdout.write(HELP);
    return;
  }
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    process.stdout.write(HELP);
    return;
  }
  if (argv[0] === "--version") {
    process.stdout.write(`${await readPackageVersion()}\n`);
    return;
  }

  const command = argv[0];
  const rest = argv.slice(1);

  if (command === "collection") {
    const action = rest[0];
    if (!action || action === "help" || action === "--help" || action === "-h") {
      process.stdout.write(HELP);
      return;
    }

    if (action === "add") {
      const parsed = parseArgs({
        args: rest.slice(1),
        allowPositionals: true,
        strict: true,
        options: {
          repo: { type: "string" },
          group: { type: "string" },
          description: { type: "string" },
          branch: { type: "string" },
          private: { type: "boolean" },
          public: { type: "boolean" },
          "no-create": { type: "boolean" },
          force: { type: "boolean" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
      if (parsed.values.help) {
        process.stdout.write(HELP);
        return;
      }
      await runCollectionAdd(parsed.positionals, parsed.values);
      return;
    }

    if (action === "publish") {
      const parsed = parseArgs({
        args: rest.slice(1),
        allowPositionals: true,
        strict: true,
        options: {
          version: { type: "string" },
          bump: { type: "string" },
          notes: { type: "string" },
          "notes-file": { type: "string" },
          message: { type: "string" },
          "dry-run": { type: "boolean" },
          "allow-delete": { type: "boolean" },
          create: { type: "boolean" },
          "no-create": { type: "boolean" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
      if (parsed.values.help) {
        process.stdout.write(HELP);
        return;
      }
      await runCollectionPublish(parsed.positionals, parsed.values);
      return;
    }

    if (action === "status") {
      const parsed = parseArgs({
        args: rest.slice(1),
        allowPositionals: true,
        strict: true,
        options: {
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
      if (parsed.values.help) {
        process.stdout.write(HELP);
        return;
      }
      await runCollectionStatus(parsed.positionals, parsed.values);
      return;
    }

    fail("UNKNOWN_COLLECTION_COMMAND", `Unknown collection command "${action}".`);
  }

  if (command === "init") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        repo: { type: "string" },
        owner: { type: "string" },
        prefix: { type: "string" },
        suffix: { type: "string" },
        collection: { type: "boolean" },
        description: { type: "string" },
        branch: { type: "string" },
        private: { type: "boolean" },
        public: { type: "boolean" },
        "no-create": { type: "boolean" },
        "no-input": { type: "boolean" },
        force: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return;
    }
    await runInit(parsed.positionals, parsed.values);
    return;
  }

  if (command === "publish") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        version: { type: "string" },
        bump: { type: "string" },
        notes: { type: "string" },
        "notes-file": { type: "string" },
        message: { type: "string" },
        "dry-run": { type: "boolean" },
        "allow-delete": { type: "boolean" },
        create: { type: "boolean" },
        "no-create": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return;
    }
    await runPublish(parsed.positionals, parsed.values);
    return;
  }

  if (command === "import") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        version: { type: "string" },
        owner: { type: "string" },
        prefix: { type: "string" },
        suffix: { type: "string" },
        branch: { type: "string" },
        private: { type: "boolean" },
        public: { type: "boolean" },
        "no-create": { type: "boolean" },
        "reuse-existing": { type: "boolean" },
        discover: { type: "boolean" },
        scan: { type: "string", multiple: true },
        "dry-run": { type: "boolean" },
        yes: { type: "boolean" },
        strict: { type: "boolean" },
        "allow-delete": { type: "boolean" },
        notes: { type: "string" },
        "notes-file": { type: "string" },
        message: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return;
    }
    await runImport(parsed.positionals, parsed.values);
    return;
  }

  if (command === "status") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return;
    }
    await runStatus(parsed.positionals, parsed.values);
    return;
  }

  if (command === "doctor") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return;
    }
    await runDoctor(parsed.values);
    return;
  }

  fail("UNKNOWN_COMMAND", `Unknown command "${command}". Run skill-sync --help.`);
}

export function formatError(error) {
  if (error instanceof SkillSyncError) return `error [${error.code}]: ${error.message}`;
  return `error: ${error?.stack ?? error?.message ?? String(error)}`;
}
