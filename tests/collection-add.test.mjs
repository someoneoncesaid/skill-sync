import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addSkillsToCollection } from "../src/collection-add.mjs";
import { createConfig, readConfig, writeConfig } from "../src/config.mjs";
import { createTempSkill, removeTempSkill, skillMarkdown, writeFiles } from "./helpers.mjs";

async function emptyCollection() {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-managed-"));
  await writeFiles(root, { "skills/.keep": "" });
  await writeConfig(
    root,
    createConfig({
      repository: "acme/oncesaid-labs-skills",
      mode: "collection",
      description: "Labs collection",
    }),
  );
  return root;
}

test("adds a standalone skill to an empty collection", async () => {
  const root = await emptyCollection();
  const source = await createTempSkill({ "references/notes.md": "notes\n" });
  try {
    const result = await addSkillsToCollection({
      packRoot: root,
      skillRoots: [source],
      groupTitle: "Core",
    });
    assert.deepEqual(result.added, ["demo-skill"]);
    assert.deepEqual(result.collection.skills, ["demo-skill"]);
    assert.equal(result.group, "Core");

    const config = await readConfig(root);
    assert.equal(config.mode, "collection");
    const grouping = JSON.parse(await readFile(path.join(root, "skills.sh.json"), "utf8"));
    assert.equal(grouping.groupings[0].title, "Core");
    assert.deepEqual(grouping.groupings[0].skills, ["demo-skill"]);
    assert.equal(
      (
        await readFile(path.join(root, "skills", "demo-skill", "references", "notes.md"), "utf8")
      ),
      "notes\n",
    );
  } finally {
    await removeTempSkill(source);
    await rm(root, { recursive: true, force: true });
  }
});

test("adds more skills to an existing group and skips identical copies", async () => {
  const root = await emptyCollection();
  const alpha = await createTempSkill();
  const beta = await createTempSkill({ "SKILL.md": skillMarkdown({ name: "beta-skill" }) });
  try {
    await addSkillsToCollection({ packRoot: root, skillRoots: [alpha], groupTitle: "Core" });
    const second = await addSkillsToCollection({
      packRoot: root,
      skillRoots: [beta],
      groupTitle: "Core",
    });
    assert.deepEqual(second.added, ["beta-skill"]);
    assert.deepEqual([...second.collection.skills].sort(), ["beta-skill", "demo-skill"]);

    const grouping = JSON.parse(await readFile(path.join(root, "skills.sh.json"), "utf8"));
    assert.deepEqual(grouping.groupings[0].skills, ["demo-skill", "beta-skill"]);

    const again = await addSkillsToCollection({
      packRoot: root,
      skillRoots: [alpha],
      groupTitle: "Core",
    });
    assert.deepEqual(again.added, []);
    assert.deepEqual(again.skipped, ["demo-skill"]);
  } finally {
    await removeTempSkill(alpha);
    await removeTempSkill(beta);
    await rm(root, { recursive: true, force: true });
  }
});

test("requires --force to replace different content under the same skill name", async () => {
  const root = await emptyCollection();
  const source = await createTempSkill();
  try {
    await addSkillsToCollection({ packRoot: root, skillRoots: [source] });
    await writeFiles(source, {
      "SKILL.md": skillMarkdown({
        name: "demo-skill",
        body: "# Demo Skill\n\nChanged content for the same name.\n",
      }),
    });

    await assert.rejects(
      () => addSkillsToCollection({ packRoot: root, skillRoots: [source] }),
      { code: "SKILL_EXISTS" },
    );
    const replaced = await addSkillsToCollection({
      packRoot: root,
      skillRoots: [source],
      force: true,
    });
    assert.deepEqual(replaced.replaced, ["demo-skill"]);
  } finally {
    await removeTempSkill(source);
    await rm(root, { recursive: true, force: true });
  }
});

test("validates collection configuration and group titles", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-not-collection-"));
  const source = await createTempSkill();
  try {
    await writeConfig(root, createConfig({ repository: "acme/once-single-skill" }));
    await assert.rejects(
      () => addSkillsToCollection({ packRoot: root, skillRoots: [source] }),
      { code: "NOT_A_COLLECTION" },
    );
    await assert.rejects(
      () =>
        addSkillsToCollection({
          packRoot: root,
          skillRoots: [source],
          groupTitle: "x".repeat(121),
        }),
      { code: "INVALID_GROUP_TITLE" },
    );
  } finally {
    await removeTempSkill(source);
    await rm(root, { recursive: true, force: true });
  }
});
