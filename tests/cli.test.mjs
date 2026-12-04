import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readConfig } from "../src/config.mjs";
import { createTempSkill, removeTempSkill, skillMarkdown, writeFiles } from "./helpers.mjs";

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(rootDir, "bin", "skill-sync.mjs");

function run(args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end();
  });
}

test("init derives the recommended repository in non-interactive mode", async () => {
  const root = await createTempSkill();
  try {
    const result = await run(["init", root, "--owner", "acme", "--no-input"]);
    assert.equal(result.code, 0, result.stderr);
    const config = await readConfig(root);
    assert.equal(config.repository, "acme/oncesaid-demo-skill");
  } finally {
    await removeTempSkill(root);
  }
});

test("init accepts a custom prefix and explicit repository", async () => {
  const root = await createTempSkill();
  try {
    const customPrefix = await run([
      "init",
      root,
      "--owner",
      "acme",
      "--prefix",
      "tools-",
      "--no-input",
      "--force",
    ]);
    assert.equal(customPrefix.code, 0, customPrefix.stderr);
    assert.equal((await readConfig(root)).repository, "acme/tools-demo-skill");

    const explicit = await run([
      "init",
      root,
      "--repo",
      "other/explicit-repo",
      "--force",
    ]);
    assert.equal(explicit.code, 0, explicit.stderr);
    assert.equal((await readConfig(root)).repository, "other/explicit-repo");
  } finally {
    await removeTempSkill(root);
  }
});

test("init --collection creates a collection config and skills.sh.json", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "skill-sync-cli-pack-"));
  const pack = path.join(parent, "labs");
  await writeFiles(pack, {
    "skills/one/SKILL.md": skillMarkdown({ name: "one-skill" }),
    "skills/two/SKILL.md": skillMarkdown({ name: "two-skill" }),
  });
  try {
    const result = await run([
      "init",
      pack,
      "--collection",
      "--owner",
      "acme",
      "--no-input",
    ]);
    assert.equal(result.code, 0, result.stderr);
    const config = await readConfig(pack);
    assert.equal(config.mode, "collection");
    assert.equal(config.repository, "acme/oncesaid-labs-skills");

    const grouping = JSON.parse(await readFile(path.join(pack, "skills.sh.json"), "utf8"));
    assert.deepEqual(grouping.groupings[0].skills, ["one-skill", "two-skill"]);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("collection add works from .claude and .agents skill directories", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "skill-sync-home-"));
  const claudeSkill = path.join(home, ".claude", "skills", "alpha-skill");
  const agentsSkill = path.join(home, ".agents", "skills", "beta-skill");
  await writeFiles(claudeSkill, {
    "SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "notes.md": "notes\n",
  });
  await writeFiles(agentsSkill, {
    "SKILL.md": skillMarkdown({ name: "beta-skill" }),
  });
  const env = { ...process.env, SKILL_SYNC_HOME: home };
  try {
    const first = await run(
      [
        "collection",
        "add",
        "labs",
        "--repo",
        "acme/oncesaid-labs-skills",
        "--group",
        "Claude",
      ],
      { cwd: claudeSkill, env },
    );
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /Storage:/);

    const second = await run(["collection", "add", "labs", "--group", "Claude"], {
      cwd: agentsSkill,
      env,
    });
    assert.equal(second.code, 0, second.stderr);

    const store = path.join(home, "collections", "labs");
    const config = await readConfig(store);
    assert.equal(config.mode, "collection");
    assert.equal(config.repository, "acme/oncesaid-labs-skills");
    const grouping = JSON.parse(await readFile(path.join(store, "skills.sh.json"), "utf8"));
    assert.deepEqual(grouping.groupings[0].skills, ["alpha-skill", "beta-skill"]);
    assert.equal(
      await readFile(path.join(store, "skills", "alpha-skill", "notes.md"), "utf8"),
      "notes\n",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("init --json does not prompt and emits the selected config", async () => {
  const root = await createTempSkill();
  try {
    const result = await run(["init", root, "--owner", "acme", "--json"]);
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.config.repository, "acme/oncesaid-demo-skill");
    assert.equal(result.stdout.includes("Target repository:"), false);
  } finally {
    await removeTempSkill(root);
  }
});
