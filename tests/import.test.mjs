import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readConfig, writeConfig, createConfig } from "../src/config.mjs";
import {
  defaultDiscoveryRoots,
  discoverSkillDirectories,
  importSkills,
} from "../src/import.mjs";
import {
  createTempSkill,
  FakeGitHub,
  removeTempSkill,
  skillMarkdown,
  writeFiles,
} from "./helpers.mjs";

async function createWorkspace(files) {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-import-"));
  await writeFiles(root, files);
  return root;
}

function fakeFactory() {
  const fakes = new Map();
  return {
    fakes,
    factory(repository) {
      if (!fakes.has(repository)) {
        fakes.set(repository, new FakeGitHub({ fullName: repository }));
      }
      return fakes.get(repository);
    },
  };
}

test("discovers root skills, nested skills, and symlink duplicates", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "alpha/notes.md": "notes\n",
    "catalog/beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
    "not-a-skill/readme.md": "not a skill\n",
  });
  try {
    await symlink(path.join(root, "alpha"), path.join(root, "alpha-link"));
    const resolvedRoot = await realpath(root);
    const found = await discoverSkillDirectories([root]);
    const relative = found.map((entry) => path.relative(resolvedRoot, entry)).sort();
    assert.deepEqual(relative, ["alpha", "catalog/beta"]);

    const fromFile = await discoverSkillDirectories([path.join(root, "alpha", "SKILL.md")]);
    assert.deepEqual(fromFile, [found.find((entry) => entry.endsWith("/alpha"))]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uses a skill directory itself when it contains SKILL.md", async () => {
  const root = await createTempSkill();
  try {
    const found = await discoverSkillDirectories([root]);
    assert.equal(found.length, 1);
    assert.equal(found[0], await realpath(root));
  } finally {
    await removeTempSkill(root);
  }
});

test("reports empty discovery and exposes default roots", async () => {
  const root = await createWorkspace({ "readme.md": "nothing\n" });
  try {
    await assert.rejects(() => discoverSkillDirectories([root]), { code: "NO_SKILLS_FOUND" });
    const defaults = defaultDiscoveryRoots("/work", "/home/user");
    assert.deepEqual(defaults, [
      "/work/.agents/skills",
      "/work/.claude/skills",
      "/home/user/.agents/skills",
      "/home/user/.claude/skills",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plans imports for multiple skills without writing config or GitHub", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { fakes, factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.requiresConfirmation, false);
    assert.equal(result.applied, false);
    assert.equal(result.failures.length, 0);
    assert.deepEqual(
      result.items.map((item) => item.repository).sort(),
      ["acme/oncesaid-alpha-skill", "acme/oncesaid-beta-skill"],
    );
    for (const item of result.items) {
      assert.equal(item.plan.status, "planned");
      assert.equal(item.plan.repositoryCreated, true);
    }
    assert.equal(await readConfig(path.join(root, "alpha"), { optional: true }), null);
    assert.equal([...fakes.values()].every((fake) => fake.mutationCount() === 0), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("requires --yes before applying a batch import", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { fakes, factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: false,
      yes: false,
      githubFactory: factory,
    });

    assert.equal(result.requiresConfirmation, true);
    assert.equal(result.applied, false);
    assert.equal(await readConfig(path.join(root, "alpha"), { optional: true }), null);
    assert.equal([...fakes.values()].every((fake) => fake.mutationCount() === 0), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("applies imports, writes configs, and publishes initial releases", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { fakes, factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      notes: "Imported",
      dryRun: false,
      yes: true,
      githubFactory: factory,
    });

    assert.equal(result.applied, true);
    assert.equal(result.failures.length, 0);
    assert.equal(result.items.filter((item) => item.result).length, 2);

    for (const item of result.items) {
      const config = await readConfig(item.root);
      assert.equal(config.repository, item.repository);
      assert.equal(item.result.tag, "v0.1.0");
      const fake = fakes.get(item.repository);
      assert.ok(fake.repository);
      assert.ok(fake.branchSha);
      assert.equal(fake.tags.has("v0.1.0"), true);
      assert.equal(fake.releases.has("v0.1.0"), true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects existing repositories unless --reuse-existing is set", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { fakes, factory } = fakeFactory();
    fakes.set(
      "acme/oncesaid-alpha-skill",
      new FakeGitHub({
        fullName: "acme/oncesaid-alpha-skill",
        repository: {
          name: "oncesaid-alpha-skill",
          full_name: "acme/oncesaid-alpha-skill",
          private: true,
          archived: false,
          default_branch: "main",
        },
      }),
    );

    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].error.code, "REPOSITORY_EXISTS");
    assert.equal(await readConfig(path.join(root, "alpha"), { optional: true }), null);
    assert.equal(fakes.get("acme/oncesaid-alpha-skill").mutationCount(), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("honors an existing config and detects duplicate target repositories", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
  });
  try {
    await writeConfig(
      path.join(root, "alpha"),
      createConfig({
        repository: "other/alpha-imported",
        branch: "main",
        visibility: "private",
        create: true,
      }),
    );
    const directories = await discoverSkillDirectories([root]);
    const { factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });
    const alpha = result.items.find((item) => item.skill.name === "alpha-skill");
    assert.equal(alpha.repository, "other/alpha-imported");
    assert.equal(alpha.existingConfig, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  const duplicateRoot = await createWorkspace({
    "one/SKILL.md": skillMarkdown({ name: "same-skill" }),
    "two/SKILL.md": skillMarkdown({
      name: "same-skill",
      body: "# Same Skill\n\nA different body with different content.\n",
    }),
  });
  try {
    const directories = await discoverSkillDirectories([duplicateRoot]);
    const { factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].error.code, "DUPLICATE_REPOSITORY");
  } finally {
    await rm(duplicateRoot, { recursive: true, force: true });
  }
});

test("continues with valid skills by default and supports strict mode", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "broken/SKILL.md": `---
name: Bad Name
description: Invalid name
---

Broken.
`,
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { factory } = fakeFactory();
    const partial = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });
    assert.equal(partial.items.length, 1);
    assert.equal(partial.failures.length, 1);
    assert.equal(partial.failures[0].error.code, "INVALID_SKILL_NAME");

    const strict = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      strict: true,
      githubFactory: factory,
    });
    assert.equal(strict.items.length, 0);
    assert.equal(strict.failures.length, 1);
    assert.equal(await readConfig(path.join(root, "alpha"), { optional: true }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skips duplicate installations with identical content", async () => {
  const root = await createWorkspace({
    "agents/alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "claude/alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { factory } = fakeFactory();
    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: true,
      githubFactory: factory,
    });

    assert.equal(result.failures.length, 0);
    assert.equal(result.items.length, 1);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].reason, "same-content");
    assert.equal(result.skipped[0].repository, "acme/oncesaid-alpha-skill");
    assert.equal(result.skipped[0].duplicateOf, result.items[0].root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("continues publishing remaining skills when one release fails", async () => {
  const root = await createWorkspace({
    "alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
  });
  try {
    const directories = await discoverSkillDirectories([root]);
    const { fakes, factory } = fakeFactory();
    const alpha = new FakeGitHub({
      fullName: "acme/oncesaid-alpha-skill",
      failNextRelease: true,
    });
    fakes.set("acme/oncesaid-alpha-skill", alpha);

    const result = await importSkills({
      directories,
      owner: "acme",
      version: "0.1.0",
      dryRun: false,
      yes: true,
      githubFactory: factory,
    });

    assert.equal(result.applied, true);
    assert.equal(result.failures.length, 1);
    assert.equal(result.items.filter((item) => item.result).length, 1);
    assert.equal(result.failures[0].repository, "acme/oncesaid-alpha-skill");
    assert.equal(result.items.find((item) => item.repository === "acme/oncesaid-alpha-skill").error.code, "IMPORT_FAILED");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
