import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ensureDefaultSkillsSh,
  loadCollection,
  validateSkillsSh,
} from "../src/collection.mjs";
import { skillMarkdown, writeFiles } from "./helpers.mjs";

async function createPack(files = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-collection-"));
  await writeFiles(root, {
    "skills/alpha/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "skills/beta/SKILL.md": skillMarkdown({ name: "beta-skill" }),
    "README.md": "# Collection\n",
    ...files,
  });
  return root;
}

test("loads a collection and generates skills.sh.json on demand", async () => {
  const root = await createPack();
  try {
    await assert.rejects(() => loadCollection(root), { code: "SKILLS_SH_MISSING" });

    const collection = await loadCollection(root, {
      allowMissingGrouping: true,
      description: "Shared skill pack",
    });
    assert.equal(collection.mode, "collection");
    assert.equal(collection.description, "Shared skill pack");
    assert.deepEqual(
      collection.skills.map((skill) => skill.name),
      ["alpha-skill", "beta-skill"],
    );
    assert.equal(collection.skillsSh.generated, true);
    assert.deepEqual(collection.skillsSh.data.groupings[0].skills, [
      "alpha-skill",
      "beta-skill",
    ]);

    const filename = await ensureDefaultSkillsSh(root, collection);
    assert.equal(path.basename(filename), "skills.sh.json");
    const written = JSON.parse(await readFile(filename, "utf8"));
    assert.deepEqual(written.groupings[0].skills, ["alpha-skill", "beta-skill"]);

    const loaded = await loadCollection(root);
    assert.equal(loaded.skillsSh.exists, true);
    assert.equal(loaded.skillsSh.generated, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validates skills.sh.json and reports unknown grouped skills", async () => {
  const root = await createPack({
    "skills.sh.json": JSON.stringify({
      $schema: "https://skills.sh/schemas/skills.sh.schema.json",
      notGrouped: "bottom",
      groupings: [
        {
          title: "Core",
          skills: ["alpha-skill", "missing-skill", "beta-skill"],
        },
      ],
    }),
  });
  try {
    const collection = await loadCollection(root);
    assert.equal(collection.skillsSh.exists, true);
    assert.ok(
      collection.warnings.some((warning) => warning.code === "UNKNOWN_GROUPED_SKILL"),
    );

    const direct = validateSkillsSh(
      { groupings: [{ title: "Core", skills: ["alpha-skill"] }] },
      ["alpha-skill"],
    );
    assert.equal(direct.groupedCount, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects invalid schema, duplicate skill names, and root SKILL.md", async () => {
  const invalid = await createPack({
    "skills.sh.json": JSON.stringify({
      groupings: [{ title: "Core", skills: ["alpha-skill"], unexpected: true }],
    }),
  });
  try {
    await assert.rejects(() => loadCollection(invalid), { code: "INVALID_SKILLS_SH" });
  } finally {
    await rm(invalid, { recursive: true, force: true });
  }

  const duplicate = await createPack({
    "skills/gamma/SKILL.md": skillMarkdown({ name: "alpha-skill" }),
    "skills.sh.json": JSON.stringify({
      groupings: [{ title: "Core", skills: ["alpha-skill"] }],
    }),
  });
  try {
    await assert.rejects(() => loadCollection(duplicate), { code: "DUPLICATE_SKILL_NAME" });
  } finally {
    await rm(duplicate, { recursive: true, force: true });
  }

  const rootSkill = await createPack({
    "SKILL.md": skillMarkdown({ name: "root-skill" }),
    "skills.sh.json": JSON.stringify({
      groupings: [{ title: "Core", skills: ["alpha-skill"] }],
    }),
  });
  try {
    await assert.rejects(() => loadCollection(rootSkill), { code: "ROOT_SKILL_NOT_ALLOWED" });
  } finally {
    await rm(rootSkill, { recursive: true, force: true });
  }
});

test("accepts paths-only skills.sh.json", async () => {
  const root = await createPack({
    "skills.sh.json": JSON.stringify({ paths: ["./tools/skills"] }),
  });
  try {
    const collection = await loadCollection(root);
    assert.deepEqual(collection.skillsSh.data.paths, ["./tools/skills"]);
    assert.ok(
      collection.warnings.some((warning) => warning.code === "CUSTOM_PATHS_PRESERVED"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
