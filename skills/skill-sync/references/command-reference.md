# skill-sync command reference

## Requirements

- Node.js 22.11 or later
- GitHub CLI authenticated with `gh auth login`
- A valid `SKILL.md` with `name` and `description`

The target repository branch must be its GitHub default branch.

## Interactive mode

`skill-sync` without arguments opens a menu when stdin is a TTY. Missing Collection names and version choices are prompted. Interactive publishing always runs a dry-run first and asks for confirmation. `--json`, pipes, and CI do not prompt.

## Single-skill commands

```bash
skill-sync init [path] [options]
skill-sync publish [path] (--version <semver> | --bump <part>) [options]
skill-sync status [path] [--json]
```

`init` options:

- `--repo <owner/name>`: explicit repository; skips the interactive prompt
- `--owner <owner>`: owner for suggested repositories
- `--prefix <prefix>`: default `oncesaid`
- `--suffix <suffix>`: default `skill`
- `--private` / `--public`: default private
- `--no-create`: do not create a missing repository
- `--no-input`: use the first suggested repository
- `--force`: replace an existing `.skill-sync.json`

Suggested repository shape:

```text
oncesaid-<skill-name>-skill
```

If the skill name already ends in `-skill`, the suffix is not repeated.

`publish` options:

- `--version <semver>`: exact version, including prereleases
- `--bump patch|minor|major`: increment from the latest stable tag
- `--notes <text>` / `--notes-file <file>`
- `--message <text>`
- `--dry-run`: read-only plan
- `--allow-delete`: permit deletion of remote files missing locally
- `--create` / `--no-create`
- `--json`

## Managed Collection commands

```bash
skill-sync collection add <name> [skill...] [options]
skill-sync collection publish <name> (--version <semver> | --bump <part>) [options]
skill-sync collection status <name> [--json]
```

Storage:

```text
~/.skill-sync/collections/<name>/
├── .skill-sync.json
├── skills.sh.json
└── skills/
```

Override the storage root with `SKILL_SYNC_HOME`.

`collection add` options:

- `--repo <owner/name>`: required only on the first add
- `--group <title>`: add or create a skills.sh group
- `--force`: replace a same-name skill with different content
- `--description <text>`
- `--branch <name>`
- `--private` / `--public`
- `--no-create`
- `--json`

If `--group` is omitted, an existing group titled `Skills` is preferred; otherwise the new skill remains ungrouped and appears under `Other skills` on skills.sh.

`collection add` is local-only. It does not contact GitHub and does not publish.

`collection publish` accepts the same publication flags as `publish`.

## Local configuration

Single skill:

```json
{
  "version": 1,
  "mode": "skill",
  "repository": "acme/oncesaid-example-skill",
  "branch": "main",
  "visibility": "private",
  "create": true
}
```

Managed Collection:

```json
{
  "version": 1,
  "mode": "collection",
  "repository": "acme/oncesaid-labs-skills",
  "branch": "main",
  "visibility": "private",
  "create": true,
  "description": "Skill collection labs."
}
```

Configuration files are local and are never published.

## Collection publication scope

Only these files are published from a managed Collection:

- `skills/<name>/**`
- `skills.sh.json`

Agent runtime files such as `.skill-lock.json`, `open-artifact/`, logs, daemons, and session data are never included.

Each skill remains a separate installable unit. Collection membership does not merge `SKILL.md` files.

## skills.sh.json

```json
{
  "$schema": "https://skills.sh/schemas/skills.sh.schema.json",
  "notGrouped": "bottom",
  "groupings": [
    {
      "title": "Lark",
      "skills": ["lark-base", "lark-doc"]
    }
  ]
}
```

Limits:

- at most 50 groups
- at most 500 skills per group
- `groupings` and `paths` may coexist
- unknown grouped names are warnings
- invalid JSON or schema fails publication

`skills.sh.json` only controls the website presentation. It does not change CLI installation behavior.

## Import

```bash
skill-sync import [paths...] --version <semver> [options]
```

- `--discover`: scan project and user `.agents/skills` and `.claude/skills`
- `--scan <dir>`: add discovery roots
- `--owner`, `--prefix`, `--suffix`, `--branch`, `--private` / `--public`
- `--dry-run`
- `--yes`: required for a real import
- `--strict`: no valid subset publishing if any skill fails planning
- `--reuse-existing`
- `--allow-delete`
- `--json`

Import creates one repository per skill. Use `collection add` for a shared repository.

## Failure recovery

- Empty repository: the CLI creates a temporary initialization commit automatically; retry the same version.
- Commit exists, tag missing: rerun the same version.
- Tag exists, Release missing: rerun the same version.
- Tag exists with different content: choose a new version.
- `PENDING_RELEASE` from `--bump`: finish the existing version explicitly before bumping.
- Branch changed during publish: rerun; the CLI refuses non-fast-forward updates.
- Repository visibility/branch mismatch: correct the local configuration.

## Recommended checks

```bash
skill-sync doctor
skill-sync status <skill-or-collection>
skill-sync publish <path> --version <semver> --dry-run
```
