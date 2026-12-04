import assert from "node:assert/strict";
import { chmod, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  computeSkillHash,
  isProtectedRemotePath,
  normalizeContent,
  scanSkillDirectory,
} from "../src/files.mjs";
import { createTempSkill, removeTempSkill } from "./helpers.mjs";

test("matches the upstream skill hash test vectors", () => {
  assert.equal(
    computeSkillHash([]),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    computeSkillHash([{ path: "SKILL.md", content: Buffer.from("# hi\n") }]),
    "93c36952d8843b33e68ae970ebabcc03e1687c9bb0dd1ecaf357060318952f55",
  );
  assert.equal(
    computeSkillHash([
      { path: "SKILL.md", content: Buffer.from("a\n") },
      { path: "docs/b.md", content: Buffer.from("b\n") },
    ]),
    "b22c4d22aa319d2924312fa18fcbfedc88fa89c74dbd8f298c683e1caf7b7f24",
  );
});

test("normalizes CRLF text but leaves binary content untouched", () => {
  assert.equal(normalizeContent(Buffer.from("a\r\nb\r\n")).toString(), "a\nb\n");
  const binary = Buffer.from([0, 1, 2, 13, 10]);
  assert.deepEqual(normalizeContent(binary), binary);
});

test("scans nested files and excludes control files", async () => {
  const root = await createTempSkill({
    "docs/guide.md": "guide\n",
    "scripts/run.sh": "#!/bin/sh\necho ok\n",
    ".skill-sync.json": '{"version":1}\n',
    ".git/config": "ignored\n",
    ".DS_Store": "ignored\n",
  });
  await chmod(path.join(root, "scripts/run.sh"), 0o755);

  try {
    const scan = await scanSkillDirectory(root);
    assert.deepEqual(
      scan.files.map((file) => file.path),
      ["SKILL.md", "docs/guide.md", "scripts/run.sh"],
    );
    assert.equal(scan.files.find((file) => file.path === "scripts/run.sh").mode, "100755");
  } finally {
    await removeTempSkill(root);
  }
});

test("rejects symlinks, env files, and private keys", async () => {
  const root = await createTempSkill();
  try {
    await symlink(path.join(root, "SKILL.md"), path.join(root, "linked.md"));
    await assert.rejects(() => scanSkillDirectory(root), { code: "SYMLINK_NOT_ALLOWED" });
  } finally {
    await removeTempSkill(root);
  }

  const envRoot = await createTempSkill({ ".env.local": "TOKEN=secret\n" });
  try {
    await assert.rejects(() => scanSkillDirectory(envRoot), { code: "SENSITIVE_FILE" });
  } finally {
    await removeTempSkill(envRoot);
  }

  const keyRoot = await createTempSkill({
    "key.txt": "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n",
  });
  try {
    await assert.rejects(() => scanSkillDirectory(keyRoot), { code: "PRIVATE_KEY_DETECTED" });
  } finally {
    await removeTempSkill(keyRoot);
  }
});

test("normalizes CRLF in scanned files and protects remote workflows", async () => {
  const root = await createTempSkill({ "SKILL.md": "# hi\r\n" });
  try {
    await writeFile(path.join(root, "SKILL.md"), "# hi\r\n");
    const scan = await scanSkillDirectory(root);
    assert.equal(scan.files[0].content.toString(), "# hi\n");
    assert.equal(isProtectedRemotePath(".github/workflows/ci.yml"), true);
    assert.equal(isProtectedRemotePath("SKILL.md"), false);
  } finally {
    await removeTempSkill(root);
  }
});

