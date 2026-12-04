import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createConfig,
  parseRepository,
  parseRepositoryChoice,
  readConfig,
  suggestRepositories,
  validateBranch,
  writeConfig,
} from "../src/config.mjs";

test("parses GitHub repository formats", () => {
  assert.deepEqual(parseRepository("acme/skill-demo"), {
    owner: "acme",
    name: "skill-demo",
    fullName: "acme/skill-demo",
  });
  assert.equal(
    parseRepository("https://github.com/acme/skill-demo.git").fullName,
    "acme/skill-demo",
  );
  assert.equal(
    parseRepository("git@github.com:acme/skill-demo.git").fullName,
    "acme/skill-demo",
  );
  assert.throws(() => parseRepository("https://gitlab.com/acme/demo"), {
    code: "INVALID_REPOSITORY",
  });
  assert.throws(() => parseRepository("acme"), { code: "INVALID_REPOSITORY" });
});

test("validates branch names", () => {
  assert.equal(validateBranch("main"), "main");
  assert.equal(validateBranch("release/v1"), "release/v1");
  assert.throws(() => validateBranch("../main"), { code: "INVALID_BRANCH" });
  assert.throws(() => validateBranch("main..x"), { code: "INVALID_BRANCH" });
});

test("writes and reads config, and refuses silent overwrite", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-config-"));
  try {
    const config = createConfig({
      repository: "acme/skill-demo",
      branch: "main",
      visibility: "private",
      create: true,
    });
    const filename = await writeConfig(root, config);
    assert.equal(path.basename(filename), ".skill-sync.json");
    assert.deepEqual(await readConfig(root), config);
    await assert.rejects(() => writeConfig(root, config), { code: "CONFIG_EXISTS" });

    const updated = await writeConfig(
      root,
      createConfig({ repository: "acme/other-skill", visibility: "public", create: false }),
      { force: true },
    );
    assert.equal(updated, filename);
    const reread = await readConfig(root);
    assert.equal(reread.repository, "acme/other-skill");
    assert.equal(reread.visibility, "public");
    assert.equal(reread.create, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("suggests and resolves repository choices", () => {
  const suggestions = suggestRepositories({ owner: "acme", skillName: "demo" });
  assert.deepEqual(suggestions, ["acme/oncesaid-demo-skill", "acme/demo"]);
  assert.equal(parseRepositoryChoice("", suggestions, "acme"), "acme/oncesaid-demo-skill");
  assert.equal(parseRepositoryChoice("1", suggestions, "acme"), "acme/oncesaid-demo-skill");
  assert.equal(parseRepositoryChoice("2", suggestions, "acme"), "acme/demo");
  assert.equal(parseRepositoryChoice("custom-name", suggestions, "acme"), "acme/custom-name");
  assert.equal(parseRepositoryChoice("other/custom", suggestions, "acme"), "other/custom");
  assert.throws(() => parseRepositoryChoice("3", suggestions, "acme"), {
    code: "REPOSITORY_CHOICE_OUT_OF_RANGE",
  });
  assert.throws(() => parseRepositoryChoice("", [], "acme"), {
    code: "REPOSITORY_REQUIRED",
  });
  assert.deepEqual(
    suggestRepositories({
      owner: "acme",
      prefix: "tools",
      suffix: "bot",
      skillName: "demo",
    }),
    ["acme/tools-demo-bot", "acme/demo"],
  );
  assert.deepEqual(
    suggestRepositories({ owner: "acme", skillName: "demo-skill" }),
    ["acme/oncesaid-demo-skill", "acme/demo-skill"],
  );
  assert.throws(
    () => suggestRepositories({ owner: "acme", prefix: "../", skillName: "demo" }),
    { code: "INVALID_REPOSITORY_PREFIX" },
  );
  assert.throws(
    () => suggestRepositories({ owner: "acme", suffix: "../", skillName: "demo" }),
    { code: "INVALID_REPOSITORY_SUFFIX" },
  );
});

test("reports missing config with an actionable error", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-config-"));
  try {
    await assert.rejects(() => readConfig(root), { code: "CONFIG_NOT_FOUND" });
    assert.equal(await readConfig(root, { optional: true }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
