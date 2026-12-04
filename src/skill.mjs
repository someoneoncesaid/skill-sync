import path from "node:path";
import { fail } from "./errors.mjs";
import { parseSkillDocument } from "./frontmatter.mjs";
import { scanSkillDirectory } from "./files.mjs";

export async function loadSkill(inputPath) {
  const scan = await scanSkillDirectory(inputPath);
  const skillFile = scan.files.find((file) => file.path === "SKILL.md");
  if (!skillFile) {
    fail("SKILL_FILE_MISSING", `SKILL.md was not found at the root of ${scan.root}.`);
  }

  let document;
  try {
    document = parseSkillDocument(skillFile.content.toString("utf8"));
  } catch (error) {
    if (error?.code) throw error;
    fail("INVALID_SKILL_FRONTMATTER", `Could not parse SKILL.md: ${error.message}`);
  }

  const warnings = [...scan.warnings];
  if (document.body.length < 20) {
    warnings.push({
      code: "SHORT_SKILL_BODY",
      message: "SKILL.md has little or no instruction body after the frontmatter.",
    });
  }

  return {
    ...document,
    root: scan.root,
    directoryName: path.basename(scan.root),
    files: scan.files,
    warnings,
    hash: scan.hash,
    totalBytes: scan.totalBytes,
  };
}
