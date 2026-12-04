import { SkillSyncError, fail } from "./errors.mjs";

const VERSION_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseCorePart(value) {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) {
    throw new SkillSyncError("INVALID_VERSION", `Invalid SemVer number: ${value}`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new SkillSyncError("INVALID_VERSION", `SemVer number is too large: ${value}`);
  }
  return number;
}

export function parseVersion(input) {
  if (typeof input !== "string") {
    fail("INVALID_VERSION", "Version must be a string such as 1.2.3.");
  }
  const raw = input.trim();
  const match = VERSION_PATTERN.exec(raw);
  if (!match) {
    fail("INVALID_VERSION", `Invalid SemVer "${input}". Use a version such as 1.2.3.`);
  }

  const major = parseCorePart(match[1]);
  const minor = parseCorePart(match[2]);
  const patch = parseCorePart(match[3]);
  const prerelease = match[4] ? match[4].split(".") : [];
  const build = match[5] ? match[5].split(".") : [];

  for (const identifier of prerelease) {
    if (/^\d+$/.test(identifier) && !/^(?:0|[1-9]\d*)$/.test(identifier)) {
      fail("INVALID_VERSION", `Invalid prerelease identifier "${identifier}" (leading zero).`);
    }
  }

  const version = `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join(".")}` : ""}${
    build.length ? `+${build.join(".")}` : ""
  }`;

  return { major, minor, patch, prerelease, build, version };
}

export function formatTag(version) {
  return `v${typeof version === "string" ? parseVersion(version).version : version.version}`;
}

function compareIdentifiers(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareVersions(left, right) {
  const a = typeof left === "string" ? parseVersion(left) : left;
  const b = typeof right === "string" ? parseVersion(right) : right;

  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const result = compareIdentifiers(leftPart, rightPart);
    if (result !== 0) return result;
  }
  return 0;
}

export function isPrerelease(version) {
  const parsed = typeof version === "string" ? parseVersion(version) : version;
  return parsed.prerelease.length > 0;
}

export function bumpVersion(base, part) {
  if (!["patch", "minor", "major"].includes(part)) {
    fail("INVALID_BUMP", `Invalid bump "${part}". Use patch, minor, or major.`);
  }

  const parsed =
    base === null || base === undefined
      ? { major: 0, minor: 0, patch: 0 }
      : typeof base === "string"
        ? parseVersion(base)
        : base;

  let { major, minor, patch } = parsed;
  if (part === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (part === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return parseVersion(`${major}.${minor}.${patch}`);
}

export function parseTags(tags) {
  const parsed = [];
  const seen = new Set();

  for (const tag of tags) {
    try {
      const version = parseVersion(tag);
      if (seen.has(version.version)) continue;
      seen.add(version.version);
      parsed.push({ tag, version });
    } catch {
      // A skill repository may contain unrelated tags; ignore them.
    }
  }

  parsed.sort((a, b) => compareVersions(b.version, a.version));
  return parsed;
}

export function latestStableTag(tags) {
  return parseTags(tags).find((entry) => !isPrerelease(entry.version)) ?? null;
}

export function findEquivalentTag(tags, version) {
  const target = typeof version === "string" ? parseVersion(version) : version;
  return (
    parseTags(tags).find((entry) => entry.version.version === target.version)?.tag ?? null
  );
}
