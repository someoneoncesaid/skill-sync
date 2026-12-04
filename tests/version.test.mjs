import assert from "node:assert/strict";
import test from "node:test";
import {
  bumpVersion,
  compareVersions,
  findEquivalentTag,
  formatTag,
  isPrerelease,
  latestStableTag,
  parseVersion,
} from "../src/version.mjs";

test("parses and formats SemVer tags", () => {
  assert.equal(parseVersion("v1.2.3").version, "1.2.3");
  assert.equal(parseVersion("1.2.3").version, "1.2.3");
  assert.equal(parseVersion("2.0.0-rc.1").version, "2.0.0-rc.1");
  assert.equal(formatTag("1.2.3"), "v1.2.3");
  assert.equal(isPrerelease("1.2.3-rc.1"), true);
  assert.equal(isPrerelease("1.2.3"), false);
});

test("compares SemVer precedence correctly", () => {
  assert.ok(compareVersions("1.0.0", "1.0.1") < 0);
  assert.ok(compareVersions("1.10.0", "1.9.0") > 0);
  assert.ok(compareVersions("1.0.0-alpha", "1.0.0") < 0);
  assert.ok(compareVersions("1.0.0-alpha.1", "1.0.0-alpha.beta") < 0);
  assert.ok(compareVersions("1.0.0-beta.11", "1.0.0-beta.2") > 0);
});

test("bumps versions from a stable base", () => {
  assert.equal(bumpVersion("1.2.3", "patch").version, "1.2.4");
  assert.equal(bumpVersion("1.2.3", "minor").version, "1.3.0");
  assert.equal(bumpVersion("1.2.3", "major").version, "2.0.0");
  assert.equal(bumpVersion(null, "patch").version, "0.0.1");
});

test("finds latest stable tag and ignores prereleases", () => {
  const latest = latestStableTag(["v1.2.3", "v1.4.0-rc.1", "v1.3.0", "not-a-version"]);
  assert.equal(latest?.tag, "v1.3.0");
  assert.equal(latestStableTag(["v2.0.0-rc.1"]), null);
});

test("finds equivalent tags and rejects malformed versions", () => {
  assert.equal(findEquivalentTag(["1.2.3"], "1.2.3"), "1.2.3");
  assert.equal(findEquivalentTag(["v1.2.3"], "1.2.4"), null);
  assert.throws(() => parseVersion("1.2"), { code: "INVALID_VERSION" });
  assert.throws(() => parseVersion("01.2.3"), { code: "INVALID_VERSION" });
  assert.throws(() => parseVersion("1.2.3-01"), { code: "INVALID_VERSION" });
});
