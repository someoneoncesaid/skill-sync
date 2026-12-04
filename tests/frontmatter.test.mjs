import assert from "node:assert/strict";
import test from "node:test";
import { parseSkillDocument } from "../src/frontmatter.mjs";
import { skillMarkdown } from "./helpers.mjs";

test("parses required frontmatter and body", () => {
  const parsed = parseSkillDocument(
    skillMarkdown({ name: "my-skill", description: "Use for: testing things" }),
  );
  assert.equal(parsed.name, "my-skill");
  assert.equal(parsed.description, "Use for: testing things");
  assert.match(parsed.body, /Follow these steps/);
});

test("parses block and quoted descriptions", () => {
  const folded = parseSkillDocument(`---
name: block-skill
description: >
  Use this skill
  for repeated tasks.
---

Body.
`);
  assert.equal(folded.description, "Use this skill for repeated tasks.");

  const quoted = parseSkillDocument(`---
name: quoted-skill
description: "Use for: exact, quoted matches"
---

Body.
`);
  assert.equal(quoted.description, "Use for: exact, quoted matches");
});

test("parses metadata.internal", () => {
  const parsed = parseSkillDocument(`---
name: internal-skill
description: Internal test skill
metadata:
  internal: true
---

Body.
`);
  assert.equal(parsed.metadata.internal, true);
});

test("rejects malformed skill documents", () => {
  assert.throws(() => parseSkillDocument("no frontmatter"), {
    code: "SKILL_FRONTMATTER_MISSING",
  });
  assert.throws(
    () => parseSkillDocument(`---
name: no-description
---

Body.
`),
    { code: "SKILL_DESCRIPTION_MISSING" },
  );
  assert.throws(
    () => parseSkillDocument(`---
name: Bad_Name
description: test
---

Body.
`),
    { code: "INVALID_SKILL_NAME" },
  );
  assert.throws(
    () =>
      parseSkillDocument(`---
name: duplicate
name: duplicate
description: test
---

Body.
`),
    { code: "INVALID_SKILL_FRONTMATTER" },
  );
});
