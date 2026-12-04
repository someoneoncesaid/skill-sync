import { fail } from "./errors.mjs";

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function indentOf(line) {
  const match = /^ */.exec(line);
  return match ? match[0].length : 0;
}

function collectIndented(lines, start, parentIndent) {
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    if (indentOf(line) <= parentIndent) break;
    index += 1;
  }
  return index;
}

function stripPlainComment(value) {
  let singleQuoted = false;
  let doubleQuoted = false;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "'" && !doubleQuoted) {
      singleQuoted = !singleQuoted;
      continue;
    }
    if (char === '"' && !singleQuoted) {
      doubleQuoted = !doubleQuoted;
      continue;
    }
    if (
      char === "#" &&
      !singleQuoted &&
      !doubleQuoted &&
      (index === 0 || /\s/.test(value[index - 1]))
    ) {
      return value.slice(0, index).trimEnd();
    }
  }

  return value.trim();
}

function parseQuotedValue(raw, lines, index, quote) {
  let segment = raw;
  let segmentIndex = index;
  let cursor = 1;
  let value = "";

  while (true) {
    if (cursor >= segment.length) {
      segmentIndex += 1;
      if (segmentIndex >= lines.length) {
        fail("INVALID_SKILL_FRONTMATTER", "Unterminated quoted value in SKILL.md frontmatter.");
      }
      value += quote === '"' ? "\n" : "\n";
      segment = lines[segmentIndex].trim();
      cursor = 0;
      continue;
    }

    const char = segment[cursor];
    if (char === quote) {
      if (quote === "'" && segment[cursor + 1] === "'") {
        value += "'";
        cursor += 2;
        continue;
      }
      return { value, next: segmentIndex + 1 };
    }

    if (quote === '"' && char === "\\") {
      const escaped = segment[cursor + 1];
      if (escaped === undefined) {
        fail("INVALID_SKILL_FRONTMATTER", "Invalid escape at end of quoted string.");
      }
      const escapes = {
        0: "\0",
        a: "\x07",
        b: "\b",
        e: "\x1b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
        v: "\v",
        '"': '"',
        "/": "/",
        "\\": "\\",
        " ": " ",
      };
      if (escaped === "u") {
        const code = segment.slice(cursor + 2, cursor + 6);
        if (!/^[0-9A-Fa-f]{4}$/.test(code)) {
          fail("INVALID_SKILL_FRONTMATTER", `Invalid Unicode escape \\u${code}.`);
        }
        value += String.fromCharCode(Number.parseInt(code, 16));
        cursor += 6;
        continue;
      }
      if (!(escaped in escapes)) {
        fail("INVALID_SKILL_FRONTMATTER", `Unsupported escape \\${escaped} in quoted value.`);
      }
      value += escapes[escaped];
      cursor += 2;
      continue;
    }

    value += char;
    cursor += 1;
  }
}

function parseBlockValue(raw, lines, index, parentIndent) {
  const style = raw[0];
  const end = collectIndented(lines, index + 1, parentIndent);
  const block = lines.slice(index + 1, end);

  const populated = block.filter((line) => line.trim() !== "");
  const minimumIndent =
    populated.length === 0 ? 0 : Math.min(...populated.map((line) => indentOf(line)));
  const content = block.map((line) =>
    line.trim() === "" ? "" : line.slice(Math.min(minimumIndent, indentOf(line))),
  );

  let value;
  if (style === "|") {
    value = content.join("\n");
  } else {
    value = "";
    for (const line of content) {
      if (line.trim() === "") {
        if (value && !value.endsWith("\n")) value += "\n";
        continue;
      }
      if (value && !value.endsWith("\n")) value += " ";
      value += line.trim();
    }
  }

  return { value: value.trim(), next: end };
}

function parseScalar(raw, lines, index, parentIndent) {
  let value = raw.trim();
  if (value === "") {
    return { value: "", next: index + 1 };
  }

  if (value.startsWith("'") || value.startsWith('"')) {
    return parseQuotedValue(value, lines, index, value[0]);
  }

  if (/^[|>][+-]?$/.test(value)) {
    return parseBlockValue(value, lines, index, parentIndent);
  }

  const parts = [];
  const first = stripPlainComment(value);
  if (first !== "") parts.push(first);

  let next = index + 1;
  while (next < lines.length) {
    const line = lines[next];
    if (line.trim() === "") break;
    if (indentOf(line) <= parentIndent) break;
    const continuation = stripPlainComment(line.trim());
    if (continuation !== "") parts.push(continuation);
    next += 1;
  }

  return { value: parts.join(" ").trim(), next };
}

function parseMetadata(lines, index, parentIndent) {
  const end = collectIndented(lines, index + 1, parentIndent);
  const block = lines.slice(index + 1, end);
  const metadata = {};

  for (const line of block) {
    const match = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = stripPlainComment(rawValue);
    if (value === "true" || value === "1") metadata[key] = true;
    else if (value === "false" || value === "0") metadata[key] = false;
    else if (value !== "") metadata[key] = value.replace(/^['"]|['"]$/g, "");
  }

  return { metadata, next: end };
}

export function parseSkillDocument(text) {
  const source = String(text).replace(/^﻿/, "");
  const lines = source.split(/\r?\n/);

  if (lines[0]?.trim() !== "---") {
    fail("SKILL_FRONTMATTER_MISSING", "SKILL.md must start with YAML frontmatter delimited by ---.");
  }

  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (/^---\s*$/.test(lines[index])) {
      closing = index;
      break;
    }
  }
  if (closing === -1) {
    fail("SKILL_FRONTMATTER_UNCLOSED", "SKILL.md frontmatter is missing its closing ---.");
  }

  const frontmatter = lines.slice(1, closing);
  const fields = {};
  const metadata = {};
  const seenKeys = new Set();
  let index = 0;

  while (index < frontmatter.length) {
    const line = frontmatter[index];
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      index += 1;
      continue;
    }

    const indent = indentOf(line);
    if (indent > 0) {
      index += 1;
      continue;
    }

    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      fail("INVALID_SKILL_FRONTMATTER", `Invalid frontmatter line: ${line}`);
    }

    const [, key, rawValue] = match;
    if (seenKeys.has(key)) {
      fail("INVALID_SKILL_FRONTMATTER", `Duplicate frontmatter key: ${key}`);
    }
    seenKeys.add(key);

    if (key === "metadata") {
      const parsed = parseMetadata(frontmatter, index, indent);
      Object.assign(metadata, parsed.metadata);
      index = parsed.next;
      continue;
    }

    const parsed = parseScalar(rawValue, frontmatter, index, indent);
    fields[key] = parsed.value;
    index = parsed.next;
  }

  const name = fields.name?.trim() ?? "";
  const description = fields.description?.trim() ?? "";
  const body = lines.slice(closing + 1).join("\n").trim();

  if (name === "") {
    fail("SKILL_NAME_MISSING", "SKILL.md frontmatter must include a non-empty name.");
  }
  if (description === "") {
    fail("SKILL_DESCRIPTION_MISSING", "SKILL.md frontmatter must include a non-empty description.");
  }
  if (name.length > 64 || !NAME_PATTERN.test(name)) {
    fail(
      "INVALID_SKILL_NAME",
      "Skill name must be at most 64 characters of lowercase letters, digits, and single hyphens.",
    );
  }
  if (description.length > 1024) {
    fail("INVALID_SKILL_DESCRIPTION", "Skill description must be at most 1024 characters.");
  }

  return { name, description, body, metadata };
}
