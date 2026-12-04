import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createConfig } from "../src/config.mjs";
import { INITIALIZATION_FILE } from "../src/github.mjs";
import { publishSkill } from "../src/publish.mjs";
import { getStatus } from "../src/status.mjs";
import {
  createTempSkill,
  FakeGitHub,
  removeTempSkill,
  skillMarkdown,
  writeFiles,
} from "./helpers.mjs";

function configFor(overrides = {}) {
  return createConfig({
    repository: "acme/skill-demo",
    branch: "main",
    visibility: "private",
    create: true,
    ...overrides,
  });
}

test("creates a repository, one commit, a tag, and a release", async () => {
  const root = await createTempSkill({ "docs/notes.md": "notes\n" });
  try {
    const config = configFor();
    const github = new FakeGitHub();
    const result = await publishSkill({
      root,
      config,
      github,
      version: "1.0.0",
    });

    assert.equal(result.status, "published");
    assert.equal(result.repositoryCreated, true);
    assert.equal(result.commitCreated, true);
    assert.equal(result.tagCreated, true);
    assert.equal(result.releaseCreated, true);
    assert.equal(result.installCommand, "npx skills add acme/skill-demo@v1.0.0");
    assert.equal(github.repository.private, true);
    assert.deepEqual(github.branchPaths(), ["SKILL.md", "docs/notes.md"]);
    assert.equal(github.branchPaths().includes(INITIALIZATION_FILE), false);
    assert.equal(
      github.calls.some((call) => call.method === "initializeRepository"),
      true,
    );
    assert.equal(github.tags.get("v1.0.0").commit, github.branchSha);
    assert.match(github.releases.get("v1.0.0").body, /npx skills add acme\/skill-demo@v1\.0\.0/);
  } finally {
    await removeTempSkill(root);
  }
});

test("recovers an already-empty repository and removes the initialization file", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub({
      repository: {
        name: "skill-demo",
        full_name: "acme/skill-demo",
        private: true,
        archived: false,
        default_branch: "main",
      },
    });
    const result = await publishSkill({ root, config, github, version: "1.0.0" });

    assert.equal(result.status, "published");
    assert.equal(
      github.calls.some((call) => call.method === "initializeRepository"),
      true,
    );
    assert.equal(github.branchPaths().includes(INITIALIZATION_FILE), false);
  } finally {
    await removeTempSkill(root);
  }
});

test("retries after an interrupted initialization without --allow-delete", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub({
      repository: {
        name: "skill-demo",
        full_name: "acme/skill-demo",
        private: true,
        archived: false,
        default_branch: "main",
      },
    });
    await github.initializeRepository();

    const result = await publishSkill({ root, config, github, version: "1.0.0" });
    assert.equal(result.status, "published");
    assert.equal(github.branchPaths().includes(INITIALIZATION_FILE), false);
  } finally {
    await removeTempSkill(root);
  }
});

test("republishing the same version and content is idempotent", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub();
    await publishSkill({ root, config, github, version: "1.0.0" });
    const branchSha = github.branchSha;
    const mutations = github.mutationCount();

    const result = await publishSkill({ root, config, github, version: "1.0.0" });
    assert.equal(result.status, "already-published");
    assert.equal(github.branchSha, branchSha);
    assert.equal(github.mutationCount(), mutations);
  } finally {
    await removeTempSkill(root);
  }
});

test("recovers a tag that has no release", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub({ failNextRelease: true });
    await assert.rejects(
      () => publishSkill({ root, config, github, version: "1.0.0" }),
      /simulated release outage/,
    );
    const branchSha = github.branchSha;
    const tag = github.tags.get("v1.0.0");
    assert.ok(tag);
    assert.equal(github.releases.size, 0);

    const result = await publishSkill({ root, config, github, version: "1.0.0" });
    assert.equal(result.status, "published");
    assert.equal(result.recovered, true);
    assert.equal(result.releaseCreated, true);
    assert.equal(result.commitCreated, false);
    assert.equal(result.tagCreated, false);
    assert.equal(github.branchSha, branchSha);
    assert.equal(result.releaseUrl, "https://github.com/acme/skill-demo/releases/tag/v1.0.0");
  } finally {
    await removeTempSkill(root);
  }
});

test("refuses to reuse a version after local content changes", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub();
    await publishSkill({ root, config, github, version: "1.0.0" });
    await writeFiles(root, {
      "SKILL.md": skillMarkdown({ body: "# Demo Skill\n\nA changed body for the same version.\n" }),
    });

    await assert.rejects(() => publishSkill({ root, config, github, version: "1.0.0" }), {
      code: "VERSION_ALREADY_EXISTS",
    });
  } finally {
    await removeTempSkill(root);
  }
});

test("requires --allow-delete before removing remote files", async () => {
  const root = await createTempSkill({ "extra.md": "extra\n" });
  try {
    const config = configFor();
    const github = new FakeGitHub();
    await publishSkill({ root, config, github, version: "1.0.0" });
    await rm(path.join(root, "extra.md"));

    const plan = await publishSkill({
      root,
      config,
      github,
      version: "1.0.1",
      dryRun: true,
    });
    assert.deepEqual(plan.changes.deleted, ["extra.md"]);
    assert.equal(plan.status, "planned");

    await assert.rejects(() => publishSkill({ root, config, github, version: "1.0.1" }), {
      code: "DELETIONS_NOT_ALLOWED",
    });

    const published = await publishSkill({
      root,
      config,
      github,
      version: "1.0.1",
      allowDelete: true,
    });
    assert.equal(published.status, "published");
    assert.deepEqual(github.branchPaths(), ["SKILL.md"]);
  } finally {
    await removeTempSkill(root);
  }
});

test("bumps from the latest stable tag", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub();
    await publishSkill({ root, config, github, version: "1.0.0" });
    await writeFiles(root, {
      "SKILL.md": skillMarkdown({ body: "# Demo Skill\n\nA changed body for a minor release.\n" }),
    });

    const result = await publishSkill({ root, config, github, bump: "minor" });
    assert.equal(result.version, "1.1.0");
    assert.equal(github.tags.has("v1.1.0"), true);
  } finally {
    await removeTempSkill(root);
  }
});

test("does not auto-bump past a tag whose release is missing", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub({ failNextRelease: true });
    await assert.rejects(
      () => publishSkill({ root, config, github, version: "1.0.0" }),
      /simulated release outage/,
    );

    await assert.rejects(() => publishSkill({ root, config, github, bump: "patch" }), {
      code: "PENDING_RELEASE",
    });

    const recovered = await publishSkill({ root, config, github, version: "1.0.0" });
    assert.equal(recovered.recovered, true);
  } finally {
    await removeTempSkill(root);
  }
});

test("dry-run makes no GitHub mutations", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub();
    const result = await publishSkill({
      root,
      config,
      github,
      version: "1.0.0",
      dryRun: true,
    });

    assert.equal(result.status, "planned");
    assert.equal(result.repositoryCreated, true);
    assert.equal(github.repository, null);
    assert.equal(github.mutationCount(), 0);
    assert.deepEqual(result.actions, [
      "create-repository",
      "initialize-repository",
      "commit",
      "create-tag",
      "create-release",
      "add:1",
    ]);
  } finally {
    await removeTempSkill(root);
  }
});

test("rejects repository creation, visibility, and branch mismatches", async () => {
  const root = await createTempSkill();
  try {
    const github = new FakeGitHub();
    await assert.rejects(
      () => publishSkill({ root, config: configFor({ create: false }), github, version: "1.0.0" }),
      { code: "REPOSITORY_MISSING" },
    );

    const publicRepo = new FakeGitHub({
      repository: {
        name: "skill-demo",
        full_name: "acme/skill-demo",
        private: false,
        archived: false,
        default_branch: "main",
      },
    });
    await assert.rejects(
      () => publishSkill({ root, config: configFor(), github: publicRepo, version: "1.0.0" }),
      { code: "REPOSITORY_VISIBILITY_MISMATCH" },
    );

    const customBranch = new FakeGitHub({
      repository: {
        name: "skill-demo",
        full_name: "acme/skill-demo",
        private: true,
        archived: false,
        default_branch: "develop",
      },
    });
    await assert.rejects(
      () => publishSkill({ root, config: configFor(), github: customBranch, version: "1.0.0" }),
      { code: "BRANCH_NOT_DEFAULT" },
    );
  } finally {
    await removeTempSkill(root);
  }
});

test("status reports clean, modified, and release-missing states", async () => {
  const root = await createTempSkill();
  try {
    const config = configFor();
    const github = new FakeGitHub();
    await publishSkill({ root, config, github, version: "1.0.0" });

    const clean = await getStatus({ root, config, github });
    assert.equal(clean.state, "clean");
    assert.equal(clean.installCommand, "npx skills add acme/skill-demo@v1.0.0");

    await writeFiles(root, {
      "SKILL.md": skillMarkdown({ body: "# Demo Skill\n\nA changed body for status.\n" }),
    });
    const modified = await getStatus({ root, config, github });
    assert.equal(modified.state, "modified");

    await writeFiles(root, { "SKILL.md": skillMarkdown() });
    github.releases.delete("v1.0.0");
    const missingRelease = await getStatus({ root, config, github });
    assert.equal(missingRelease.state, "release-missing");
  } finally {
    await removeTempSkill(root);
  }
});
