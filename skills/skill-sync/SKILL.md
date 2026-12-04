---
name: skill-sync
description: Use the skill-sync CLI to publish local Agent Skills to GitHub, create SemVer releases, import installed skills, or manage multi-skill Collections with shared versioning and skills.sh grouping. Use when the user asks to publish, version, update, migrate, or organize SKILL.md skills into a single repository or a collection.
---

# skill-sync

`skill-sync` publishes local Agent Skill directories to GitHub using one repository per skill, or one shared repository for a Collection. It creates immutable SemVer tags and GitHub Releases, and the result is installable with `vercel-labs/skills`.

Do not replace this workflow with ad-hoc GitHub API calls unless the CLI is unavailable and the user explicitly approves.

## Preconditions

Verify the local toolchain before changing anything:

```bash
skill-sync --version
gh auth status
```

If `skill-sync` is missing, install it from its repository and run `npm link`. Ask before changing global tooling.

If the user has not chosen a GitHub repository, show the suggested repository and ask for approval before the first real publish.

## Interactive mode

In a terminal, run `skill-sync` with no arguments for a guided menu. The following flows prompt for missing choices:

- `skill-sync collection add` chooses an existing Collection or creates one
- `skill-sync collection publish` chooses a Collection and version
- `skill-sync publish` chooses a version when `--version` / `--bump` is absent
- Interactive publishes run a dry-run plan first and require confirmation

Explicit flags, `--json`, pipes, and CI remain non-interactive.

## Choose the publication mode

Use **single-skill mode** when:

- the skill needs its own version history
- it should be installed with `npx skills add owner/repo@v1.2.3`
- other skills should not be forced to release when it changes

Use **Collection mode** when:

- related skills should share a repository and release tag
- the user wants a `skills.sh.json` grouping
- each skill should still be installed independently with `--skill`

A Collection version is a snapshot of all member skills. Any member change requires a new Collection version.

## Single-skill publish

Run from the concrete Skill directory, not from `.agents` or `.claude` roots.

```bash
skill-sync init . --repo <owner>/<repository>
```

```bash
skill-sync publish . --version 1.0.0 --dry-run
```

Review the plan with the user. Only after explicit confirmation:

```bash
skill-sync publish . --version 1.0.0
```

Check state and installability:

```bash
skill-sync status .
```

```bash
npx skills add <owner>/<repository>@v1.0.0
```

## Manage a Collection

Collections are stored outside Agent directories:

```text
~/.skill-sync/collections/<collection>/skills/<skill-name>/
```

Never write collection configuration into `.agents`, `.claude`, or another Agent root.

### Add the current skill

First add creates the Collection and binds its repository:

```bash
skill-sync collection add <collection> \
  --repo <owner>/<repository> \
  --group <group-title>
```

Subsequent adds from other Skill directories:

```bash
skill-sync collection add <collection> --group <group-title>
```

The current directory is the source when no path is supplied. `collection add` copies the skill and does **not** publish.

Use `--force` only after inspecting the conflict; it replaces a same-name skill with different content.

### Publish the Collection separately

```bash
skill-sync collection publish <collection> --version 1.0.0 --dry-run
```

After the user confirms:

```bash
skill-sync collection publish <collection> --version 1.0.0
```

```bash
skill-sync collection status <collection>
```

Discover and install one member:

```bash
npx skills add <owner>/<repository>@v1.0.0 --list
```

```bash
npx skills add <owner>/<repository>@v1.0.0 --skill <skill-name>
```

## Import existing skills

```bash
skill-sync import <directory> --owner <owner> --version 0.1.0 --dry-run
```

Import creates one repository per discovered skill. Applying it requires `--yes`. Use `--strict` when a partially valid batch must not proceed. For a Collection, use `collection add` instead.

## Safety rules

- Always run `--dry-run` before a real publish or import.
- Do not run `--yes` or a real publish without the user's explicit approval.
- Do not add `--allow-delete` until the remote deletions have been reviewed.
- Do not publish from or write configuration into `.agents`, `.claude`, or another Agent root.
- Do not execute scripts contained in a skill during validation.
- Treat third-party skills as potentially restricted by their own licenses.
- Never move, overwrite, or delete published tags.
- Do not force-push, and do not rewrite a tag that already has a Release.

## Versioning

- `patch`: wording, fixes, non-behavioral resource changes
- `minor`: backward-compatible capabilities or references
- `major`: changed inputs, outputs, tool permissions, or required workflow

Collection tags version the entire set. Prefer `--version` for recovery because `--bump` advances from the latest stable tag.

## Recovery

If a commit or tag exists but no Release was created, rerun the exact same `--version`. The CLI is idempotent for matching content and will create the missing Release.

A tag must never be reused for different content. Publish a new version instead.

## References

Read [`references/command-reference.md`](references/command-reference.md) for all flags, configuration fields, Collection storage behavior, and troubleshooting.
