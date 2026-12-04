import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createConfig } from "../src/config.mjs";
import { publishSkill } from "../src/publish.mjs";
import { getStatus } from "../src/status.mjs";
import { FakeGitHub, skillMarkdown, writeFiles } from "./helpers.mjs";

async function createCollectionPack() {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-pack-"));
  await writeFiles(root, {
    "skills/alpha/SKILL.md": skillMarkdown({
      name: "alpha-skill",
      description: "Alpha skill description.",
    }),
    "skills/beta/SKILL.md": skillMarkdown({
      name: "beta-skill",
      description: "Beta skill description.",
    }),
    "skills.sh.json": JSON.stringify(
      {
        $schema: "https://skills.sh/schemas/skills.sh.schema.json",
        groupings: [
          {
            title: "Core",
            description: "Core collection skills.",
            skills: ["alpha-skill", "beta-skill"],
          },
        ],
      },
      null,
      2,
    ),
  });
  return root;
}

function collectionConfig() {
  return createConfig({
    repository: "acme/oncesaid-labs-skills",
    mode: "collection",
    description: "Shared skills for the lab.",
    branch: "main",
    visibility: "private",
    create: true,
  });
}

test("publishes a collection as one versioned repository", async () => {
  const root = await createCollectionPack();
  try {
    const config = collectionConfig();
    const github = new FakeGitHub({
      fullName: "acme/oncesaid-labs-skills",
    });
    const result = await publishSkill({
      root,
      config,
      github,
      version: "1.0.0",
      notes: "Initial pack",
    });

    assert.equal(result.mode, "collection");
    assert.equal(result.skill.name, path.basename(root));
    assert.deepEqual(
      result.skills.map((skill) => skill.name),
      ["alpha-skill", "beta-skill"],
    );
    assert.equal(result.installCommand, "npx skills add acme/oncesaid-labs-skills@v1.0.0 --list");
    assert.ok(github.branchPaths().includes("skills/alpha/SKILL.md"));
    assert.ok(github.branchPaths().includes("skills/beta/SKILL.md"));
    assert.ok(github.branchPaths().includes("skills.sh.json"));
    assert.equal(github.branchPaths().includes(".skill-sync.json"), false);

    const release = github.releases.get("v1.0.0");
    assert.match(release.body, /alpha-skill/);
    assert.match(release.body, /--skill <skill-name>/);
    assert.equal(github.repository.description, "Shared skills for the lab.");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports collection status and stays idempotent", async () => {
  const root = await createCollectionPack();
  try {
    const config = collectionConfig();
    const github = new FakeGitHub({ fullName: "acme/oncesaid-labs-skills" });
    await publishSkill({ root, config, github, version: "1.0.0" });
    const mutations = github.mutationCount();

    const status = await getStatus({ root, config, github });
    assert.equal(status.mode, "collection");
    assert.equal(status.state, "clean");
    assert.deepEqual(
      status.skills.map((skill) => skill.name),
      ["alpha-skill", "beta-skill"],
    );
    assert.equal(
      status.installCommand,
      "npx skills add acme/oncesaid-labs-skills@v1.0.0 --list",
    );

    const again = await publishSkill({ root, config, github, version: "1.0.0" });
    assert.equal(again.status, "already-published");
    assert.equal(github.mutationCount(), mutations);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
