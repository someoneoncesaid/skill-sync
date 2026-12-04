import assert from "node:assert/strict";
import test from "node:test";
import { GitHubClient } from "../src/github.mjs";
import { SkillSyncError } from "../src/errors.mjs";

function notFound() {
  return new SkillSyncError("GITHUB_API_ERROR", "Not Found", { status: 404 });
}

test("builds ref and tag API paths and resolves annotated tags", async () => {
  const calls = [];
  const api = async (apiPath) => {
    calls.push(apiPath);
    if (apiPath.endsWith("/git/ref/tags/v1.0.0")) {
      return { object: { type: "tag", sha: "tag-object" } };
    }
    if (apiPath.endsWith("/git/tags/tag-object")) {
      return { object: { type: "commit", sha: "commit-sha" } };
    }
    return null;
  };
  const github = new GitHubClient({ repository: "acme/demo", api });

  assert.equal(await github.getTagCommit("v1.0.0"), "commit-sha");
  assert.equal(
    calls.at(-2),
    "repos/acme/demo/git/ref/tags/v1.0.0",
  );
});

test("treats tag and release lookups on an empty repository as absent", async () => {
  const github = new GitHubClient({
    repository: "acme/demo",
    api: async () => {
      throw new SkillSyncError("GITHUB_API_ERROR", "Git Repository is empty", { status: 409 });
    },
  });
  assert.equal(await github.getTagCommit("v1.0.0"), null);
  assert.equal(await github.getRelease("v1.0.0"), null);
});

test("treats missing and empty refs as unpublished", async () => {
  const github = new GitHubClient({
    repository: "acme/demo",
    api: async () => {
      throw notFound();
    },
  });
  assert.equal(await github.getRef("main"), null);

  const empty = new GitHubClient({
    repository: "acme/demo",
    api: async () => {
      throw new SkillSyncError("GITHUB_API_ERROR", "Git Repository is empty", { status: 409 });
    },
  });
  assert.equal(await empty.getRef("main"), null);
});

test("uses the correct repository creation endpoint for organizations", async () => {
  const calls = [];
  const api = async (apiPath, options = {}) => {
    calls.push({ apiPath, options });
    if (apiPath === "user") return { login: "someone" };
    if (apiPath === "users/acme") return { type: "Organization" };
    if (apiPath === "orgs/acme/repos") return { full_name: "acme/demo" };
    throw new Error(`unexpected ${apiPath}`);
  };
  const github = new GitHubClient({ repository: "acme/demo", api });
  await github.createRepository({ visibility: "private", description: "Demo" });

  const creation = calls.find((call) => call.apiPath === "orgs/acme/repos");
  assert.equal(creation.options.method, "POST");
  assert.equal(creation.options.body.name, "demo");
  assert.equal(creation.options.body.private, true);
  assert.equal(creation.options.body.auto_init, false);
});

test("creates a root commit without parents and sends tree deletions", async () => {
  const calls = [];
  const api = async (apiPath, options = {}) => {
    calls.push({ apiPath, options });
    if (apiPath.endsWith("/git/trees")) return { sha: "tree-sha" };
    if (apiPath.endsWith("/git/commits")) return { sha: "commit-sha" };
    throw new Error(`unexpected ${apiPath}`);
  };
  const github = new GitHubClient({ repository: "acme/demo", api });

  await github.createTree({
    entries: [{ path: "old.md", mode: "100644", type: "blob", sha: null }],
    baseTree: "base-tree",
  });
  await github.createCommit({ message: "root", tree: "tree-sha" });

  const treeCall = calls.find((call) => call.apiPath.endsWith("/git/trees"));
  assert.equal(treeCall.options.body.base_tree, "base-tree");
  assert.equal(treeCall.options.body.tree[0].sha, null);

  const commitCall = calls.find((call) => call.apiPath.endsWith("/git/commits"));
  assert.equal("parents" in commitCall.options.body, false);
});

test("paginates repository tags", async () => {
  const pages = [];
  const api = async (apiPath) => {
    const page = Number(/[?&]page=(\d+)/.exec(apiPath)?.[1]);
    pages.push(page);
    if (page === 1) {
      return Array.from({ length: 100 }, (_, index) => ({ name: `v1.0.${index}` }));
    }
    if (page === 2) return [{ name: "v2.0.0" }];
    return [];
  };
  const github = new GitHubClient({ repository: "acme/demo", api });
  const tags = await github.listTags();
  assert.equal(tags.length, 101);
  assert.equal(tags.at(-1), "v2.0.0");
  assert.deepEqual(pages, [1, 2]);
});
