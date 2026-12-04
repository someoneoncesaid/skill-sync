import { loadArtifact } from "./collection.mjs";
import { isPrerelease, latestStableTag, parseTags } from "./version.mjs";
import { diffLocalRemote, readRemoteSnapshot } from "./remote.mjs";

export async function getStatus({ root, config, github }) {
  const artifact = await loadArtifact(root, config);
  const remote = await readRemoteSnapshot(github, config.branch);
  const changes = diffLocalRemote(artifact.files, remote.files);
  const stable = latestStableTag(remote.tags);
  const versions = parseTags(remote.tags);

  let state = "clean";
  if (!remote.repo) state = "remote-missing";
  else if (!remote.branchSha) state = "unpublished";
  else if (changes.changed > 0) state = "modified";

  let latestRelease = null;
  let latestTagCommit = null;
  if (stable && remote.repo) {
    latestTagCommit = await github.getTagCommit(stable.tag);
    latestRelease = await github.getRelease(stable.tag);
    if (state === "clean") {
      if (!latestRelease) state = "release-missing";
      else if (latestTagCommit !== remote.branchSha) state = "unreleased";
    }
  } else if (remote.repo && remote.branchSha && state === "clean") {
    state = "unreleased";
  }

  const actualVisibility = remote.repo ? (remote.repo.private ? "private" : "public") : null;

  return {
    state,
    mode: artifact.mode,
    skill: {
      name: artifact.name,
      description: artifact.description,
      hash: artifact.hash,
      files: artifact.files.length,
      bytes: artifact.totalBytes,
    },
    ...(artifact.mode === "collection"
      ? {
          skills: artifact.skills.map(({ name, description, path, hash, files }) => ({
            name,
            description,
            path,
            hash,
            files,
          })),
        }
      : {}),
    repository: config.repository,
    branch: config.branch,
    expectedVisibility: config.visibility,
    remote: remote.repo
      ? {
          exists: true,
          visibility: actualVisibility,
          visibilityMatches: actualVisibility === config.visibility,
          branchIsDefault:
            !remote.repo.default_branch || remote.repo.default_branch === config.branch,
          branchSha: remote.branchSha,
          latestStableTag: stable?.tag ?? null,
          latestTagCommit,
          latestRelease: latestRelease?.html_url ?? null,
        }
      : {
          exists: false,
          visibility: null,
          visibilityMatches: true,
          branchIsDefault: true,
          branchSha: null,
          latestStableTag: null,
          latestTagCommit: null,
          latestRelease: null,
        },
    changes,
    versions: versions.slice(0, 10).map(({ tag, version }) => ({
      tag,
      version: version.version,
      prerelease: isPrerelease(version),
    })),
    installCommand: stable
      ? artifact.mode === "collection"
        ? `npx skills add ${config.repository}@${stable.tag} --list`
        : `npx skills add ${config.repository}@${stable.tag}`
      : null,
    warnings: artifact.warnings,
  };
}
