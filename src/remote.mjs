import { fail } from "./errors.mjs";
import { isProtectedRemotePath } from "./files.mjs";

function treeToFileMap(tree) {
  const files = new Map();

  for (const entry of tree.tree ?? []) {
    if (entry.type === "tree") continue;
    if (entry.type !== "blob") {
      fail(
        "REMOTE_UNSUPPORTED_ENTRY",
        `Remote repository contains unsupported entry ${entry.path} (${entry.type}).`,
      );
    }
    if (isProtectedRemotePath(entry.path)) continue;
    if (entry.mode === "120000" || entry.mode === "160000") {
      fail(
        "REMOTE_UNSUPPORTED_ENTRY",
        `Remote repository contains a symlink or submodule at ${entry.path}; refusing to sync.`,
      );
    }
    files.set(entry.path, { sha: entry.sha, mode: entry.mode, size: entry.size ?? 0 });
  }

  return files;
}

export async function readRemoteSnapshot(github, branch) {
  const repo = await github.getRepository();
  if (!repo) {
    return {
      repo: null,
      branch,
      branchSha: null,
      baseTreeSha: null,
      files: new Map(),
      tags: [],
    };
  }

  if (repo.archived) {
    fail("REPOSITORY_ARCHIVED", `${github.fullName} is archived and cannot be updated.`);
  }

  const branchSha = await github.getRef(branch);
  let refs = [];
  if (!branchSha) {
    refs = await github.listRefs();
    if (refs.length > 0) {
      fail(
        "REMOTE_BRANCH_MISSING",
        `Repository ${github.fullName} already has refs, but branch "${branch}" does not exist.`,
      );
    }
  }

  let baseTreeSha = null;
  let files = new Map();
  if (branchSha) {
    const commit = await github.getCommit(branchSha);
    if (!commit?.tree?.sha) {
      fail("REMOTE_COMMIT_INVALID", `Could not read the tree for commit ${branchSha}.`);
    }
    baseTreeSha = commit.tree.sha;
    files = treeToFileMap(await github.getTree(baseTreeSha));
  }

  const tags = await github.listTags();
  return { repo, branch, branchSha, baseTreeSha, files, tags };
}

export function diffLocalRemote(localFiles, remoteFiles) {
  const local = new Map(localFiles.map((file) => [file.path, file]));
  const added = [];
  const modified = [];
  const deleted = [];

  for (const file of localFiles) {
    const remote = remoteFiles.get(file.path);
    if (!remote) {
      added.push(file.path);
    } else if (remote.sha !== file.sha || remote.mode !== file.mode) {
      modified.push(file.path);
    }
  }

  for (const remotePath of remoteFiles.keys()) {
    if (!local.has(remotePath)) deleted.push(remotePath);
  }

  const byPath = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  added.sort(byPath);
  modified.sort(byPath);
  deleted.sort(byPath);

  return {
    added,
    modified,
    deleted,
    changed: added.length + modified.length + deleted.length,
  };
}
