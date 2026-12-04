import { loadArtifact } from "./collection.mjs";
import { fail } from "./errors.mjs";
import { INITIALIZATION_FILE } from "./github.mjs";
import {
  bumpVersion,
  findEquivalentTag,
  formatTag,
  isPrerelease,
  latestStableTag,
  parseVersion,
} from "./version.mjs";
import { diffLocalRemote, readRemoteSnapshot } from "./remote.mjs";

function buildReleaseBody({ artifact, repository, tag, notes }) {
  const summary = notes?.trim() || artifact.description;
  if (artifact.mode === "collection") {
    const skills = artifact.skills
      .map((skill) => `- \`${skill.name}\`: ${skill.description}`)
      .join("\n");
    return `${summary}

### Skills

${skills}

### Install one skill

\`\`\`bash
npx skills add ${repository}@${tag} --skill <skill-name>
\`\`\`
`;
  }

  return `${summary}

### Install

\`\`\`bash
npx skills add ${repository}@${tag}
\`\`\`
`;
}

function summaryBase({ artifact, config, version, tag, changes, dryRun }) {
  const collection = artifact.mode === "collection";
  const summary = {
    mode: artifact.mode,
    dryRun,
    status: dryRun ? "planned" : "published",
    skill: {
      name: artifact.name,
      description: artifact.description,
      hash: artifact.hash,
      files: artifact.files.length,
      bytes: artifact.totalBytes,
    },
    repository: config.repository,
    branch: config.branch,
    visibility: config.visibility,
    version: version.version,
    tag,
    installCommand: collection
      ? `npx skills add ${config.repository}@${tag} --list`
      : `npx skills add ${config.repository}@${tag}`,
    changes,
    warnings: artifact.warnings,
    commitSha: null,
    commitCreated: false,
    repositoryCreated: false,
    tagCreated: false,
    releaseCreated: false,
    recovered: false,
    releaseUrl: null,
  };
  if (collection) {
    summary.skills = artifact.skills.map(({ name, description, path, hash, files }) => ({
      name,
      description,
      path,
      hash,
      files,
    }));
  }
  return summary;
}

export async function publishSkill({
  root,
  config,
  github,
  version,
  bump,
  notes,
  message,
  create = config.create,
  allowDelete = false,
  dryRun = false,
  onProgress = () => {},
}) {
  if ((version === undefined) === (bump === undefined)) {
    fail("VERSION_REQUIRED", "Pass exactly one of --version <semver> or --bump patch|minor|major.");
  }
  if (github.fullName.toLowerCase() !== config.repository.toLowerCase()) {
    fail(
      "REPOSITORY_MISMATCH",
      `GitHub client targets ${github.fullName}, but config targets ${config.repository}.`,
    );
  }

  const artifact = await loadArtifact(root, config);
  const remote = await readRemoteSnapshot(github, config.branch);

  if (remote.repo) {
    const actualVisibility = remote.repo.private ? "private" : "public";
    if (actualVisibility !== config.visibility) {
      fail(
        "REPOSITORY_VISIBILITY_MISMATCH",
        `${config.repository} is ${actualVisibility}, but config expects ${config.visibility}. Update the config before publishing.`,
      );
    }
    if (remote.repo.default_branch && remote.repo.default_branch !== config.branch) {
      fail(
        "BRANCH_NOT_DEFAULT",
        `${config.repository} uses default branch "${remote.repo.default_branch}", but config publishes to "${config.branch}". Unpinned installs read the default branch, so these must match.`,
      );
    }
  } else if (!create) {
    fail(
      "REPOSITORY_MISSING",
      `${config.repository} does not exist and config/create is disabled.`,
    );
  }

  if (!version && bump && remote.repo && remote.branchSha) {
    const stable = latestStableTag(remote.tags);
    if (stable) {
      const stableCommit = await github.getTagCommit(stable.tag);
      if (stableCommit === remote.branchSha) {
        const stableRelease = await github.getRelease(stable.tag);
        if (!stableRelease) {
          fail(
            "PENDING_RELEASE",
            `Tag ${stable.tag} points at the branch head but has no GitHub release. ` +
              `Re-run with --version ${stable.version.version} to finish that publish before bumping again.`,
          );
        }
      }
    }
  }

  const parsedVersion = version
    ? parseVersion(version)
    : bumpVersion(latestStableTag(remote.tags)?.version ?? null, bump);
  const tag = formatTag(parsedVersion);
  const changes = diffLocalRemote(artifact.files, remote.files);

  const blockingDeletions = changes.deleted.filter((entry) => entry !== INITIALIZATION_FILE);
  if (blockingDeletions.length > 0 && !allowDelete && !dryRun) {
    const preview = blockingDeletions.slice(0, 5).join(", ");
    const suffix =
      blockingDeletions.length > 5 ? `, and ${blockingDeletions.length - 5} more` : "";
    fail(
      "DELETIONS_NOT_ALLOWED",
      `Publish would delete ${blockingDeletions.length} remote file(s): ${preview}${suffix}. Pass --allow-delete after reviewing --dry-run.`,
      { deleted: blockingDeletions },
    );
  }

  const summary = summaryBase({
    artifact,
    config,
    version: parsedVersion,
    tag,
    changes,
    dryRun,
  });
  summary.repositoryCreated = !remote.repo;

  let tagCommit = null;
  let release = null;
  if (remote.repo) {
    tagCommit = await github.getTagCommit(tag);
    if (!tagCommit) {
      const equivalent = findEquivalentTag(remote.tags, parsedVersion);
      if (equivalent && equivalent !== tag) {
        fail(
          "VERSION_ALREADY_EXISTS",
          `Version ${parsedVersion.version} already exists as tag ${equivalent}. Use a new version.`,
        );
      }
    }
    if (tagCommit) release = await github.getRelease(tag);
  }

  if (tagCommit) {
    if (tagCommit !== remote.branchSha) {
      fail(
        "VERSION_ALREADY_EXISTS",
        `Tag ${tag} already exists on commit ${tagCommit}, which is not the current branch head. Use a new version.`,
      );
    }
    if (changes.changed > 0) {
      fail(
        "VERSION_ALREADY_EXISTS",
        `Tag ${tag} is already published, but local content differs from the tagged commit. Use a new version.`,
      );
    }
    summary.commitSha = tagCommit;

    if (release) {
      summary.status = "already-published";
      summary.releaseUrl = release.html_url ?? null;
      return summary;
    }

    summary.recovered = true;
    summary.actions = ["create-release"];
    if (dryRun) return summary;

    await onProgress({ phase: "release", tag });
    const createdRelease = await github.createRelease({
      tag,
      name: tag,
      body: buildReleaseBody({
        artifact,
        repository: config.repository,
        tag,
        notes,
      }),
      prerelease: isPrerelease(parsedVersion),
    });
    summary.releaseCreated = true;
    summary.releaseUrl = createdRelease.html_url ?? null;
    return summary;
  }

  const commitNeeded = changes.changed > 0 || !remote.branchSha;
  summary.actions = [];
  if (!remote.repo) summary.actions.push("create-repository");
  if (!remote.branchSha) summary.actions.push("initialize-repository");
  if (commitNeeded) summary.actions.push("commit");
  summary.actions.push("create-tag", "create-release");
  if (changes.added.length) summary.actions.push(`add:${changes.added.length}`);
  if (changes.modified.length) summary.actions.push(`modify:${changes.modified.length}`);
  if (changes.deleted.length) summary.actions.push(`delete:${changes.deleted.length}`);

  if (dryRun) return summary;

  if (!remote.repo) {
    await onProgress({ phase: "repository", repository: config.repository });
    const createdRepository = await github.createRepository({
      visibility: config.visibility,
      description: artifact.description,
    });
    if (
      createdRepository?.default_branch &&
      createdRepository.default_branch !== config.branch
    ) {
      fail(
        "BRANCH_NOT_DEFAULT",
        `Repository was created with default branch "${createdRepository.default_branch}", but config publishes to "${config.branch}". Re-run init with --branch ${createdRepository.default_branch}.`,
      );
    }
    summary.repositoryCreated = true;
  }

  let commitSha = remote.branchSha;
  let commitCreated = false;
  let parentSha = remote.branchSha;
  let baseTreeSha = remote.baseTreeSha;
  let initializationFile = null;

  if (!parentSha) {
    await onProgress({ phase: "initialize" });
    const initialized = await github.initializeRepository();
    if (initialized.branch !== config.branch) {
      fail(
        "BRANCH_NOT_DEFAULT",
        `Repository uses default branch "${initialized.branch}", but config publishes to "${config.branch}".`,
      );
    }
    parentSha = initialized.commitSha;
    baseTreeSha = initialized.treeSha;
    initializationFile = initialized.path;
  }

  if (commitNeeded) {
    const remoteFiles = remote.files;
    const changedPaths = new Set([...changes.added, ...changes.modified]);
    const pendingEntries = [];

    let current = 0;
    for (const file of artifact.files) {
      if (!changedPaths.has(file.path)) continue;
      current += 1;
      await onProgress({
        phase: "upload",
        current,
        total: changedPaths.size,
        path: file.path,
      });

      const existing = remoteFiles.get(file.path);
      let blobSha = existing?.sha;
      if (!existing || existing.sha !== file.sha) {
        blobSha = await github.createBlob(file.content);
      }
      pendingEntries.push({
        path: file.path,
        mode: file.mode,
        type: "blob",
        sha: blobSha,
      });
    }

    for (const remotePath of changes.deleted) {
      const existing = remoteFiles.get(remotePath);
      pendingEntries.push({
        path: remotePath,
        mode: existing?.mode ?? "100644",
        type: "blob",
        sha: null,
      });
    }

    if (
      initializationFile &&
      !pendingEntries.some((entry) => entry.path === initializationFile)
    ) {
      pendingEntries.push({
        path: initializationFile,
        mode: "100644",
        type: "blob",
        sha: null,
      });
    }

    await onProgress({ phase: "tree" });
    const tree = await github.createTree({
      entries: pendingEntries,
      baseTree: baseTreeSha,
    });

    await onProgress({ phase: "commit" });
    const commit = await github.createCommit({
      message: message?.trim() || `release: ${artifact.name} ${tag}`,
      tree: tree.sha,
      parents: parentSha ? [parentSha] : [],
    });
    commitSha = commit.sha;
    commitCreated = true;

    try {
      await github.updateBranch(config.branch, commitSha);
    } catch (error) {
      if (error?.status === 409 || error?.status === 422) {
        fail(
          "BRANCH_UPDATE_CONFLICT",
          `Branch ${config.branch} changed during publish. Re-run the command to update it safely.`,
          { cause: error },
        );
      }
      throw error;
    }
  } else if (!commitSha) {
    fail("REMOTE_BRANCH_MISSING", `Branch ${config.branch} has no commit to tag.`);
  }

  summary.commitSha = commitSha;
  summary.commitCreated = commitCreated;

  await onProgress({ phase: "tag", tag });
  try {
    await github.createTag({
      tag,
      commit: commitSha,
      message: `${artifact.name} ${tag}`,
    });
  } catch (error) {
    if (error?.status === 409 || error?.status === 422) {
      fail("VERSION_ALREADY_EXISTS", `Tag ${tag} already exists. Use a new version.`);
    }
    throw error;
  }
  summary.tagCreated = true;

  await onProgress({ phase: "release", tag });
  const createdRelease = await github.createRelease({
    tag,
    name: tag,
    body: buildReleaseBody({
      artifact,
      repository: config.repository,
      tag,
      notes,
    }),
    prerelease: isPrerelease(parsedVersion),
  });
  summary.releaseCreated = true;
  summary.releaseUrl = createdRelease.html_url ?? null;

  return summary;
}
