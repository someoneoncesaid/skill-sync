import { spawn } from "node:child_process";
import { isNotFound, SkillSyncError, fail } from "./errors.mjs";
import { parseRepository } from "./config.mjs";

const GH_ENV = {
  ...process.env,
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
};

function run(command, args, { input, env = GH_ENV } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];

    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => {
      if (error?.code === "ENOENT") {
        reject(
          new SkillSyncError(
            "GH_NOT_INSTALLED",
            "GitHub CLI (gh) is required. Install it from https://cli.github.com/ and run gh auth login.",
            { cause: error },
          ),
        );
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });

    child.stdin.on("error", () => {
      // The child can exit before reading stdin; the close event carries the real error.
    });
    child.stdin.end(input ?? "");
  });
}

export const INITIALIZATION_FILE = ".skill-sync-init";

function parseGitHubError(result) {
  const raw = (result.stderr || result.stdout || "GitHub API request failed").trim();
  const statusMatch = /\(HTTP (\d{3})\)/.exec(raw);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;
  let message = raw.replace(/^gh:\s*/, "").replace(/\s*\(HTTP \d{3}\)\s*$/, "");

  try {
    const payload = JSON.parse(raw);
    if (payload?.message) message = payload.message;
  } catch {
    // Keep the plain-text gh error.
  }
  message = message.replace(/[.。]\s*$/, "");

  const hint =
    status === 401
      ? " Run gh auth login first."
      : status === 403
        ? " Check token scopes and repository permissions."
        : "";

  return new SkillSyncError(
    "GITHUB_API_ERROR",
    `${message || "GitHub API request failed"}.${hint}`,
    { status },
  );
}

export async function ghApi(apiPath, { method = "GET", body } = {}) {
  const args = [
    "api",
    apiPath,
    "--method",
    method,
    "--header",
    "Accept: application/vnd.github+json",
    "--header",
    "X-GitHub-Api-Version: 2022-11-28",
  ];
  if (body !== undefined) args.push("--input", "-");

  const result = await run("gh", args, {
    input: body === undefined ? undefined : JSON.stringify(body),
  });
  if (result.code !== 0) throw parseGitHubError(result);
  const output = result.stdout.trim();
  return output === "" ? null : JSON.parse(output);
}

export async function getAuthenticatedLogin() {
  const user = await ghApi("user");
  if (!user?.login) fail("GH_USER_UNAVAILABLE", "Could not read the authenticated GitHub user.");
  return user.login;
}

export async function assertGitHubReady() {
  const version = await run("gh", ["--version"]);
  if (version.code !== 0) {
    fail("GH_NOT_READY", version.stderr.trim() || "GitHub CLI is not available.");
  }

  const auth = await run("gh", ["auth", "status", "--hostname", "github.com"]);
  if (auth.code !== 0) {
    fail(
      "GH_NOT_AUTHENTICATED",
      "GitHub CLI is not authenticated for github.com. Run gh auth login, then retry.",
    );
  }
}

export async function checkGitHubCli() {
  const result = {
    installed: false,
    authenticated: false,
    version: null,
    account: null,
    message: null,
  };

  try {
    const version = await run("gh", ["--version"]);
    if (version.code !== 0) {
      result.message = version.stderr.trim() || "gh --version failed.";
      return result;
    }
    result.installed = true;
    result.version = version.stdout.split(/\r?\n/)[0]?.trim() ?? null;

    const auth = await run("gh", ["auth", "status", "--hostname", "github.com"]);
    if (auth.code === 0) {
      result.authenticated = true;
      const account = /Logged in to github\.com account (\S+)/.exec(auth.stderr + auth.stdout);
      result.account = account?.[1] ?? null;
    } else {
      result.message = "gh is installed but not authenticated for github.com.";
    }
  } catch (error) {
    result.message = error.message;
  }

  return result;
}

function encodePathPart(value) {
  return encodeURIComponent(value);
}

function branchPath(branch) {
  return branch.split("/").map(encodeURIComponent).join("/");
}

export class GitHubClient {
  constructor({ repository, api = ghApi }) {
    const parsed = typeof repository === "string" ? parseRepository(repository) : repository;
    this.owner = parsed.owner;
    this.name = parsed.name;
    this.fullName = parsed.fullName;
    this.api = api;
  }

  repoPath(suffix = "") {
    return `repos/${encodePathPart(this.owner)}/${encodePathPart(this.name)}${suffix}`;
  }

  async getRepository() {
    try {
      return await this.api(this.repoPath());
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async createRepository({ visibility = "private", description = "" } = {}) {
    const user = await this.api("user");
    let endpoint;

    if (user.login.toLowerCase() === this.owner.toLowerCase()) {
      endpoint = "user/repos";
    } else {
      const owner = await this.api(`users/${encodePathPart(this.owner)}`);
      if (owner.type !== "Organization") {
        fail(
          "REPOSITORY_OWNER_INVALID",
          `Cannot create ${this.fullName}: ${this.owner} is not the authenticated user or an organization.`,
        );
      }
      endpoint = `orgs/${encodePathPart(this.owner)}/repos`;
    }

    try {
      return await this.api(endpoint, {
        method: "POST",
        body: {
          name: this.name,
          private: visibility === "private",
          description: description.slice(0, 350),
          auto_init: false,
        },
      });
    } catch (error) {
      if (error?.status === 422) {
        const existing = await this.getRepository();
        if (existing) return existing;
      }
      throw error;
    }
  }

  async getRef(branch) {
    try {
      const ref = await this.api(this.repoPath(`/git/ref/heads/${branchPath(branch)}`));
      return ref.object?.sha ?? null;
    } catch (error) {
      if (isNotFound(error) || error?.status === 409) return null;
      throw error;
    }
  }

  async listRefs() {
    try {
      return await this.api(this.repoPath("/git/refs?per_page=100"));
    } catch (error) {
      if (error?.status === 409) return [];
      throw error;
    }
  }

  async getCommit(sha) {
    return this.api(this.repoPath(`/git/commits/${sha}`));
  }

  async getTree(sha) {
    const tree = await this.api(this.repoPath(`/git/trees/${sha}?recursive=1`));
    if (tree.truncated) {
      fail("REMOTE_TREE_TRUNCATED", "Remote Git tree is truncated; refusing to sync partial data.");
    }
    return tree;
  }

  async initializeRepository() {
    const initialized = await this.api(
      this.repoPath(`/contents/${encodeURIComponent(INITIALIZATION_FILE)}`),
      {
        method: "PUT",
        body: {
          message: "chore: initialize repository",
          content: Buffer.from("Initialized by skill-sync.\n", "utf8").toString("base64"),
        },
      },
    );

    const repository = await this.getRepository();
    const branch = repository?.default_branch;
    if (!branch) {
      fail("REPOSITORY_INIT_FAILED", "Could not determine the repository default branch.");
    }
    const commitSha = initialized?.commit?.sha ?? (await this.getRef(branch));
    if (!commitSha) {
      fail("REPOSITORY_INIT_FAILED", "Initialization commit was not created.");
    }
    const commit = await this.getCommit(commitSha);
    if (!commit?.tree?.sha) {
      fail("REPOSITORY_INIT_FAILED", "Initialization commit has no tree.");
    }
    return {
      branch,
      commitSha,
      treeSha: commit.tree.sha,
      path: INITIALIZATION_FILE,
    };
  }

  async createBlob(content) {
    const blob = await this.api(this.repoPath("/git/blobs"), {
      method: "POST",
      body: { content: content.toString("base64"), encoding: "base64" },
    });
    return blob.sha;
  }

  async createTree({ entries, baseTree }) {
    const body = { tree: entries };
    if (baseTree) body.base_tree = baseTree;
    return this.api(this.repoPath("/git/trees"), { method: "POST", body });
  }

  async createCommit({ message, tree, parents = [] }) {
    const body = { message, tree };
    if (parents.length > 0) body.parents = parents;
    return this.api(this.repoPath("/git/commits"), { method: "POST", body });
  }

  async createBranch(branch, sha) {
    return this.api(this.repoPath("/git/refs"), {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha },
    });
  }

  async updateBranch(branch, sha) {
    return this.api(this.repoPath(`/git/refs/heads/${branchPath(branch)}`), {
      method: "PATCH",
      body: { sha, force: false },
    });
  }

  async getTagCommit(tag) {
    try {
      const ref = await this.api(this.repoPath(`/git/ref/tags/${encodePathPart(tag)}`));
      if (ref.object?.type === "tag") {
        const annotated = await this.api(this.repoPath(`/git/tags/${ref.object.sha}`));
        return annotated.object?.sha ?? null;
      }
      return ref.object?.sha ?? null;
    } catch (error) {
      if (isNotFound(error) || error?.status === 409) return null;
      throw error;
    }
  }

  async createTag({ tag, commit, message }) {
    const annotated = await this.api(this.repoPath("/git/tags"), {
      method: "POST",
      body: { tag, message, object: commit, type: "commit" },
    });
    await this.api(this.repoPath("/git/refs"), {
      method: "POST",
      body: { ref: `refs/tags/${tag}`, sha: annotated.sha },
    });
    return annotated;
  }

  async getRelease(tag) {
    try {
      return await this.api(this.repoPath(`/releases/tags/${encodePathPart(tag)}`));
    } catch (error) {
      if (isNotFound(error) || error?.status === 409) return null;
      throw error;
    }
  }

  async createRelease({ tag, name, body, prerelease }) {
    return this.api(this.repoPath("/releases"), {
      method: "POST",
      body: { tag_name: tag, name, body, prerelease, draft: false },
    });
  }

  async listTags() {
    const tags = [];
    for (let page = 1; page <= 10; page += 1) {
      let batch;
      try {
        batch = await this.api(this.repoPath(`/tags?per_page=100&page=${page}`));
      } catch (error) {
        if (error?.status === 409) return [];
        throw error;
      }
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const tag of batch) tags.push(tag.name);
      if (batch.length < 100) break;
    }
    return tags;
  }
}
