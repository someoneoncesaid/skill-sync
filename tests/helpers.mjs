import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gitBlobSha } from "../src/files.mjs";
import { INITIALIZATION_FILE } from "../src/github.mjs";

export function skillMarkdown({
  name = "demo-skill",
  description = "Use this skill for repeatable demo tasks.",
  body = "# Demo Skill\n\nFollow these steps carefully and report the result.\n",
  extraFrontmatter = "",
} = {}) {
  return `---
name: ${name}
description: ${description}
${extraFrontmatter}---

${body}`;
}

export async function createTempSkill(files = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "skill-sync-test-"));
  const allFiles = {
    "SKILL.md": skillMarkdown(),
    ...files,
  };
  await writeFiles(root, allFiles);
  return root;
}

export async function writeFiles(root, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const filename = path.join(root, relativePath);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, content);
  }
}

export async function removeTempSkill(root) {
  await rm(root, { recursive: true, force: true });
}

function fakeError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sha(value) {
  return createHash("sha1").update(value).digest("hex");
}

export class FakeGitHub {
  constructor({
    fullName = "acme/skill-demo",
    repository = null,
    branch = "main",
    failNextRelease = false,
  } = {}) {
    this.fullName = fullName;
    const [owner, name] = fullName.split("/");
    this.owner = owner;
    this.name = name;
    this.repository = repository;
    this.branch = branch;
    this.branchSha = null;
    this.commits = new Map();
    this.trees = new Map();
    this.blobs = new Map();
    this.tags = new Map();
    this.releases = new Map();
    this.calls = [];
    this.failNextRelease = failNextRelease;
    this.counter = 0;
  }

  nextSha(prefix) {
    this.counter += 1;
    return sha(`${prefix}:${this.counter}`);
  }

  record(method, args) {
    this.calls.push({ method, args });
  }

  mutationCount() {
    const mutating = new Set([
      "createRepository",
      "initializeRepository",
      "createBlob",
      "createTree",
      "createCommit",
      "createBranch",
      "updateBranch",
      "createTag",
      "createRelease",
    ]);
    return this.calls.filter((call) => mutating.has(call.method)).length;
  }

  async getRepository() {
    this.record("getRepository");
    return this.repository;
  }

  async createRepository({ visibility = "private", description = "" } = {}) {
    this.record("createRepository", { visibility, description });
    if (!this.repository) {
      this.repository = {
        name: this.name,
        full_name: this.fullName,
        private: visibility === "private",
        archived: false,
        default_branch: "main",
        description,
        html_url: `https://github.com/${this.fullName}`,
      };
    }
    return this.repository;
  }

  async getRef(branch) {
    this.record("getRef", branch);
    if (branch !== this.branch) return null;
    return this.branchSha;
  }

  async listRefs() {
    this.record("listRefs");
    return this.branchSha ? [{ ref: `refs/heads/${this.branch}`, object: { sha: this.branchSha } }] : [];
  }

  async getCommit(commitSha) {
    this.record("getCommit", commitSha);
    const commit = this.commits.get(commitSha);
    if (!commit) throw fakeError(404, "Commit not found");
    return commit;
  }

  async getTree(treeSha) {
    this.record("getTree", treeSha);
    const tree = this.trees.get(treeSha);
    if (!tree) throw fakeError(404, "Tree not found");
    return tree;
  }

  async createBlob(content) {
    this.record("createBlob", content.length);
    const blobSha = gitBlobSha(content);
    this.blobs.set(blobSha, content);
    return blobSha;
  }

  async initializeRepository() {
    this.record("initializeRepository");
    const content = Buffer.from("Initialized by skill-sync.\n", "utf8");
    const blobSha = gitBlobSha(content);
    this.blobs.set(blobSha, content);
    const tree = await this.createTree({
      entries: [
        {
          path: INITIALIZATION_FILE,
          mode: "100644",
          type: "blob",
          sha: blobSha,
        },
      ],
    });
    const commit = await this.createCommit({
      message: "chore: initialize repository",
      tree: tree.sha,
    });
    this.branchSha = commit.sha;
    return {
      branch: this.branch,
      commitSha: commit.sha,
      treeSha: tree.sha,
      path: INITIALIZATION_FILE,
    };
  }

  async createTree({ entries, baseTree }) {
    this.record("createTree", { entries, baseTree });
    const next = new Map();
    if (baseTree) {
      const base = this.trees.get(baseTree);
      if (!base) throw fakeError(404, "Base tree not found");
      for (const entry of base.tree) next.set(entry.path, entry);
    }
    for (const entry of entries) {
      if (entry.sha === null) {
        next.delete(entry.path);
      } else {
        next.set(entry.path, {
          path: entry.path,
          mode: entry.mode,
          type: entry.type,
          sha: entry.sha,
          size: this.blobs.get(entry.sha)?.length ?? 0,
        });
      }
    }
    const treeSha = this.nextSha("tree");
    const tree = {
      sha: treeSha,
      truncated: false,
      tree: [...next.values()].sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      ),
    };
    this.trees.set(treeSha, tree);
    return tree;
  }

  async createCommit({ message, tree, parents = [] }) {
    this.record("createCommit", { message, tree, parents });
    const commitSha = this.nextSha("commit");
    this.commits.set(commitSha, {
      sha: commitSha,
      message,
      tree: { sha: tree },
      parents: parents.map((parent) => ({ sha: parent })),
    });
    return { sha: commitSha, tree: { sha: tree } };
  }

  async createBranch(branch, commitSha) {
    this.record("createBranch", { branch, commitSha });
    if (this.branchSha) throw fakeError(422, "Reference already exists");
    this.branch = branch;
    this.branchSha = commitSha;
  }

  async updateBranch(branch, commitSha) {
    this.record("updateBranch", { branch, commitSha });
    if (!this.branchSha) throw fakeError(422, "Reference does not exist");
    this.branch = branch;
    this.branchSha = commitSha;
  }

  async getTagCommit(tag) {
    this.record("getTagCommit", tag);
    return this.tags.get(tag)?.commit ?? null;
  }

  async createTag({ tag, commit, message }) {
    this.record("createTag", { tag, commit, message });
    if (this.tags.has(tag)) throw fakeError(422, "Tag already exists");
    this.tags.set(tag, { tag, commit, message });
  }

  async getRelease(tag) {
    this.record("getRelease", tag);
    return this.releases.get(tag) ?? null;
  }

  async createRelease({ tag, name, body, prerelease }) {
    this.record("createRelease", { tag, name, body, prerelease });
    if (this.failNextRelease) {
      this.failNextRelease = false;
      throw new Error("simulated release outage");
    }
    if (this.releases.has(tag)) throw fakeError(422, "Release already exists");
    const release = {
      tag_name: tag,
      name,
      body,
      prerelease,
      html_url: `https://github.com/${this.fullName}/releases/tag/${tag}`,
    };
    this.releases.set(tag, release);
    return release;
  }

  async listTags() {
    this.record("listTags");
    return [...this.tags.keys()];
  }

  fileAt(treeSha, filePath) {
    const tree = this.trees.get(treeSha);
    return tree?.tree.find((entry) => entry.path === filePath) ?? null;
  }

  branchFile(filePath) {
    if (!this.branchSha) return null;
    const commit = this.commits.get(this.branchSha);
    return this.fileAt(commit.tree.sha, filePath);
  }

  branchPaths() {
    if (!this.branchSha) return [];
    const commit = this.commits.get(this.branchSha);
    return this.trees.get(commit.tree.sha).tree.map((entry) => entry.path);
  }
}
