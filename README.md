# skill-sync

把本地 Agent Skill 目录同步到 GitHub 的纯命令行工具。

默认是一个 Skill 对应一个 GitHub 仓库，使用 **Git tag + GitHub Release** 管理版本，发布结果可以直接被
[`vercel-labs/skills`](https://github.com/vercel-labs/skills) 安装：

```bash
npx skills add owner/skill-name@v1.2.3
```

也支持 **Collection 模式**：一个仓库放多个独立 Skill，共用一次 commit、tag 和 release，并用
[`skills.sh.json`](https://www.skills.sh/docs/customize) 在 skills.sh 页面分组展示。

这个工具不重写 Skill 安装器，也不维护自己的 Registry。GitHub 是源码、版本和 Release Notes 的唯一事实来源。

除了单个 Skill 的 `init` / `publish`，还支持把已有的存量 Skill 批量导入为独立仓库。

## 设计选择

- **单 Skill 或 Collection**：单个 Skill 放仓库根目录；Collection 由工具托管在 `~/.skill-sync/collections/<name>`。
- **从具体 Skill 操作**：Collection 成员可以在 `.agents`、`.claude` 或任意 Skill 目录中加入，不需要在 Agent 根目录写配置。
- **Skill 仍然独立安装**：Collection 只共享仓库和版本，不会把多个 `SKILL.md` 合并成一份。
- **版本由 tag 决定**：`v1.2.3` 不可移动；不在 `SKILL.md` 里重复维护版本号。
- **Release 负责说明**：GitHub Release 关联到不可变 tag，安装仍使用 tag / commit。
- **单次 commit**：通过 GitHub Git Data API 一次性提交全部文件，避免逐文件上传留下半成品。
- **幂等发布**：commit、tag、release 分步完成；失败后使用同一个版本重试可以继续完成。
- **无需 Git 客户端**：只依赖 Node.js、`gh` 和 GitHub REST API，不需要配置额外 Git 凭据。

## 前置条件

- Node.js `>= 22.11`
- [GitHub CLI](https://cli.github.com/) 已安装
- 已完成：

```bash
gh auth login
```

- 单 Skill 模式：本地目录根目录包含合法的 `SKILL.md`
- Collection 模式：通过 `collection add` 从单个 Skill 目录加入；托管目录会自动创建
- 高级显式 pack 模式：目录下使用 `skills/<name>/SKILL.md`，且根目录不要放 `SKILL.md`
- 目标仓库分支必须是仓库的 **default branch**。未固定版本的 `npx skills add owner/repo` 会读取默认分支。

## 安装

当前仓库是私有脚手架包，不需要发布到 npm。可以直接链接到全局：

```bash
cd /Users/zhiyuan/Workspace/skill-sync
npm link
skill-sync --version
```

不链接也可以直接运行：

```bash
node bin/skill-sync.mjs --help
```

## 交互式模式

在终端直接运行：

```bash
skill-sync
```

会进入操作菜单：

```text
skill-sync — what do you want to do?
  1) Publish current skill
  2) Add current skill to a collection
  3) Publish a collection
  4) Show collection status
  5) Initialize current skill
  6) Show status for current skill
  7) Run environment doctor
  8) Show help
  9) Exit
```

常用交互点：

- `skill-sync collection add` 不传名称：选择已有 Collection 或新建
- 新 Collection 会提示 repository 和 skills.sh group
- `skill-sync collection publish` 不传名称：选择 Collection
- 缺少 `--version` / `--bump`：选择 patch、minor、major 或自定义版本
- 交互式发布先展示 dry-run 计划，默认不确认执行
- `--json`、管道和 CI 环境不会进入交互模式
- 显式提供完整参数时保持原来的非交互行为

## 快速开始

假设本地 Skill 在 `~/skills/release-notes`：

```bash
skill-sync init ~/skills/release-notes
```

终端会给出候选仓库，并允许直接改写：

```text
Target repository:
  1) someoneoncesaid/oncesaid-release-notes-skill (recommended)
  2) someoneoncesaid/release-notes
Choose 1-2, enter a repo name or owner/name, or press Enter [1]:
```

- 按回车或输入 `1`：选择推荐仓库
- 输入 `2`：选择第二个候选
- 输入 `my-repo`：使用当前 owner 下的 `owner/my-repo`
- 输入 `acme/my-repo`：完整改写 owner 和仓库名

也可以完全跳过交互：

```bash
skill-sync init ~/skills/release-notes \
  --repo acme/oncesaid-release-notes-skill \
  --private
```

或使用当前 `gh` 账号自动选择推荐项：

```bash
skill-sync init ~/skills/release-notes --no-input --private
```

显式传 `--repo` 时，`init` 只做本地校验和配置写入，不访问 GitHub。省略 `--repo` 且未传 `--owner` 时，会读取当前 `gh` 登录账号来生成候选。

先看发布计划：

```bash
skill-sync publish ~/skills/release-notes \
  --version 1.0.0 \
  --notes "Initial release" \
  --dry-run
```

确认后发布：

```bash
skill-sync publish ~/skills/release-notes \
  --version 1.0.0 \
  --notes "Initial release"
```

输出包括：

```text
Published: acme/oncesaid-release-notes-skill@v1.0.0
Commit: ...
Release: https://github.com/acme/oncesaid-release-notes-skill/releases/tag/v1.0.0
Install: npx skills add acme/oncesaid-release-notes-skill@v1.0.0
```

## Collection 模式

Collection 适合一组需要一起发版、但在安装时仍然独立的 Skill，例如 Lark、OpenMotion、Obsidian 工具集。

Collection 不需要在 `.agents`、`.claude` 或其他 Agent 根目录里创建配置。工具把成员 Skill 复制到独立托管目录：

```text
~/.skill-sync/collections/labs/
├── .skill-sync.json
├── skills.sh.json
└── skills/
    ├── alpha-skill/
    │   └── SKILL.md
    └── beta-skill/
        └── SKILL.md
```

`.agents/skills/...`、`.claude/skills/...` 或其他目录只作为来源，不会写入配置，也不会被整体上传。

### 从单个 Skill 加入 Collection

先进入具体的 Skill 目录：

```bash
cd .agents/skills/apha-skill
```

第一次创建 Collection 并加入当前 Skill：

```bash
skill-sync collection add labs \
  --repo someoneoncesaid/oncesaid-labs-skills \
  --group Lark
```

解释：

- `labs` 是本地 Collection 名称
- 不传 Skill 路径时，默认使用当前目录
- `--repo` 只需第一次提供
- `--group` 指定 skills.sh 分组；省略时优先加入已有的 `Skills` 组
- 命令只加入，不发布
- 默认复制，不移动源 Skill

后续从其他 Skill 目录加入：

```bash
cd .claude/skills/beta-skill
```

```bash
skill-sync collection add labs --group Lark
```

也可以一次加入多个目录：

```bash
skill-sync collection add labs /path/to/skill-a /path/to/skill-b --group Lark
```

同名且内容相同的 Skill 会跳过。同名但内容不同会失败；确认替换时加 `--force`。

### 发布 Collection

从任意目录按名称发布，不需要进入 Collection 目录：

```bash
skill-sync collection publish labs --version 1.0.0 --dry-run
```

```bash
skill-sync collection publish labs --version 1.0.0 --notes "Initial collection"
```

查看状态：

```bash
skill-sync collection status labs
```

### 安装

整组共用一个 tag：

```bash
npx skills add someoneoncesaid/oncesaid-labs-skills@v1.0.0 --list
```

```bash
npx skills add someoneoncesaid/oncesaid-labs-skills@v1.0.0 --skill alpha-skill
```

### skills.sh.json

工具会在托管目录中生成 `skills.sh.json`：

```json
{
  "$schema": "https://skills.sh/schemas/skills.sh.schema.json",
  "notGrouped": "bottom",
  "groupings": [
    {
      "title": "Lark",
      "skills": ["alpha-skill", "beta-skill"]
    }
  ]
}
```

它只影响 skills.sh 页面展示，不改变安装行为，也不会合并 `SKILL.md`。`collection add --group` 会维护分组。

### 版本含义

Collection 的 `v1.0.0` 表示整组内容的一个快照。任何一个 Skill 发生变化，都需要发布新的 Collection 版本。

如果每个 Skill 需要独立版本节奏，继续使用单 Skill 单仓库模式。

Collection 中每个 Skill 目录必须自包含。`skills` CLI 安装的是单个 Skill 目录，不会带上 Collection 根目录的共享文件。

### 高级：显式 pack 目录

如果已经手工维护一个 `skills/<name>/SKILL.md` 的 pack，也可以直接使用：

```bash
skill-sync init ./labs --collection
```

日常从单个 Skill 管理成员时，优先使用 `collection add` / `collection publish`。

## 批量导入存量 Skill

先只读扫描并生成计划：

```bash
skill-sync import --discover --owner acme --version 0.1.0 --dry-run
```

计划会为每个 Skill 推导一个仓库，例如：

```text
skill-alpha -> acme/oncesaid-alpha-skill@v0.1.0
skill-beta  -> acme/oncesaid-beta-skill@v0.1.0
```

确认后必须显式加 `--yes`：

```bash
skill-sync import --discover --owner acme --version 0.1.0 --yes
```

也可以指定一个包含多个 Skill 的目录，或重复使用 `--scan`：

```bash
skill-sync import ~/my-skills --owner acme --version 0.1.0 --dry-run
```

```bash
skill-sync import \
  --scan ~/.agents/skills \
  --scan ~/.claude/skills \
  --owner acme \
  --version 0.1.0 \
  --yes
```

### 发现规则

- 位置参数和 `--scan` 指向的目录如果自身包含 `SKILL.md`，作为单个 Skill。
- 否则向下最多三层查找 `SKILL.md`。
- `--discover` 额外扫描：
  - `<cwd>/.agents/skills`
  - `<cwd>/.claude/skills`
  - `~/.agents/skills`
  - `~/.claude/skills`
- 没有位置参数、`--scan` 或 `--discover` 时，扫描当前目录。
- 目录符号链接会解析并跟随，同一真实路径只导入一次。
- Skill 内部的符号链接仍会被发布校验拒绝。

### 仓库命名与绑定

- 新 Skill 的仓库名默认为 `oncesaid-<skill-name>-skill`，即前缀 `oncesaid`、后缀 `skill`，连接符自动补齐。
- 如果 Skill 名本身已经以 `-skill` 结尾，不会重复追加，例如 `demo-skill` -> `oncesaid-demo-skill`。
- `--prefix` 和 `--suffix` 可以覆盖默认值，例如 `--prefix tools --suffix bot` -> `tools-<skill-name>-bot`。
- 默认使用当前 `gh` 登录账号作为 owner，也可以用 `--owner` 指定组织或用户。
- 已有 `.skill-sync.json` 的 Skill 沿用原仓库配置，不受 `--owner` / `--prefix` / `--suffix` / `--visibility` 影响。
- 目标仓库已经存在时必须加 `--reuse-existing`，避免误绑定到无关仓库。
- 多个本地安装副本推导到同一个仓库时：
  - 内容完全相同：只导入第一个，其余标记为 `skipped`。
  - 内容不同：整批导入在写入前失败，避免覆盖或混淆版本。

### 执行语义

1. 先发现并校验全部 Skill。
2. 对内容相同的重复安装去重，并检测仓库名冲突。
3. 对全部目标执行只读发布计划。
4. 默认跳过校验或计划失败的 Skill，继续处理有效项。
5. 写入有效项缺失的 `.skill-sync.json`。
6. 逐个创建仓库、提交、打 tag、创建 Release。
7. 单个发布失败不会阻止后续 Skill；命令最终以退出码 `1` 报告失败项。

如果需要“全有或全无”，加 `--strict`：任何 Skill 校验或计划失败都会在写入 GitHub 前中止整批导入。

批量导入不会自动覆盖已有仓库内容。首次绑定一个带旧文件的已有仓库时，先运行 `--dry-run`，确认后加 `--allow-delete`。

第三方安装的 Skill 可能有自己的许可证和来源约束；导入前应确认你有权重新发布其内容。

`import` 仍然是一个 Skill 一个仓库。如果想合并为 Collection，在具体 Skill 目录执行 `skill-sync collection add <name>`，再单独发布 Collection。

## 命令

### `skill-sync init [path]`

校验本地 Skill 或 Collection，写入 `.skill-sync.json`；Collection 缺失时会生成 `skills.sh.json`。

| 参数 | 说明 |
|---|---|
| `--repo <owner/name>` | 目标 GitHub 仓库；省略时交互选择或采用推荐项 |
| `--owner <owner>` | 生成候选仓库名时使用的用户或组织 |
| `--prefix <prefix>` | 推荐仓库名前缀，默认 `oncesaid` |
| `--suffix <suffix>` | 推荐仓库名后缀；单 Skill 默认 `skill`，Collection 默认 `skills` |
| `--collection` | 高级用法：初始化一个显式 pack 目录 |
| `--description <text>` | Collection 的仓库描述 |
| `--branch <name>` | 发布分支，默认 `main`，必须等于仓库默认分支 |
| `--private` | 首次发布时创建私有仓库，默认 |
| `--public` | 首次发布时创建公开仓库 |
| `--no-create` | 仓库不存在时拒绝创建 |
| `--no-input` | 不提示，直接使用第一个候选仓库 |
| `--force` | 覆盖已有 `.skill-sync.json` |
| `--json` | 机器可读输出，不提示 |

### `skill-sync publish [path]`

根据 `.skill-sync.json` 的 `mode` 同步单 Skill 或 Collection，并发布一个版本。非交互模式下 `--version` 与 `--bump` 必须二选一。

在交互式终端中省略 `--version` / `--bump` 时，会提示选择版本，先执行 dry-run，再询问是否发布。

| 参数 | 说明 |
|---|---|
| `--version <semver>` | 指定版本，例如 `1.2.3` 或 `1.3.0-rc.1` |
| `--bump <part>` | 基于最新稳定 tag 递增：`patch`、`minor`、`major` |
| `--notes <text>` | Release Notes |
| `--notes-file <file>` | 从文件读取 Release Notes |
| `--message <text>` | 自定义 commit message |
| `--dry-run` | 只读远端并展示计划，不写入 GitHub |
| `--allow-delete` | 允许删除远端存在、本地已删除的文件 |
| `--create` / `--no-create` | 覆盖 `.skill-sync.json` 的仓库创建设置 |
| `--json` | 机器可读输出 |

### `skill-sync import [path...]`

批量发现已有 Skill，并为每个 Skill 创建一个 GitHub 仓库和初始版本。非 `--dry-run` 执行必须同时传 `--yes`。

| 参数 | 说明 |
|---|---|
| `--version <semver>` | 必填，所有新仓库的初始版本 |
| `--owner <owner>` | GitHub 用户或组织，默认当前 `gh` 账号 |
| `--prefix <prefix>` | 仓库名前缀，默认 `oncesaid` |
| `--suffix <suffix>` | 仓库名后缀，默认 `skill` |
| `--branch <name>` | 新配置使用的分支，默认 `main` |
| `--private` / `--public` | 新仓库可见性，默认私有 |
| `--no-create` | 不创建缺失仓库 |
| `--reuse-existing` | 允许绑定已存在的仓库 |
| `--discover` | 扫描项目级和用户级标准 Skill 目录 |
| `--scan <dir>` | 增加扫描根目录，可重复 |
| `--dry-run` | 只生成计划，不写配置、不改 GitHub |
| `--yes` | 确认执行非 dry-run 导入 |
| `--strict` | 任意 Skill 失败时整批中止 |
| `--allow-delete` | 允许已有仓库删除本地不存在的文件 |
| `--notes` / `--notes-file` | 所有初始 Release 共用的说明 |
| `--message` | 所有初始 commit 共用的消息 |
| `--json` | 机器可读输出 |

### `skill-sync collection add <name> [skill...]`

把当前目录或其他目录中的 Skill 加入托管 Collection。默认不提供路径时使用当前目录，只加入、不发布。交互式终端中省略名称时会提示选择已有 Collection 或新建。

| 参数 | 说明 |
|---|---|
| `<name>` | 本地 Collection 名称，例如 `labs` |
| `[skill...]` | 可选来源目录；省略时使用当前目录 |
| `--repo <owner/name>` | 第一次创建 Collection 时必填 |
| `--group <title>` | 加入或创建 skills.sh 分组 |
| `--force` | 替换同名但内容不同的 Skill |
| `--description <text>` | 新 Collection 的仓库描述 |
| `--branch <name>` | 新 Collection 的分支，默认 `main` |
| `--private` / `--public` | 新 Collection 的仓库可见性 |
| `--no-create` | 不创建缺失仓库 |
| `--json` | 机器可读输出 |

托管位置：

```text
~/.skill-sync/collections/<name>
```

可以用 `SKILL_SYNC_HOME` 覆盖 `~/.skill-sync` 的根位置。

### `skill-sync collection publish <name>`

发布托管 Collection，参数与 `publish` 相同。交互式终端中省略名称或版本会逐步提示，并在 dry-run 后询问是否发布：

```bash
skill-sync collection publish labs --version 1.0.0 --dry-run
skill-sync collection publish labs --version 1.0.0
skill-sync collection publish labs --bump patch
```

### `skill-sync collection status <name>`

查看托管 Collection 与远端的差异：

```bash
skill-sync collection status labs
skill-sync collection status labs --json
```

### `skill-sync status [path]`

比较本地单 Skill 或 Collection 与远端默认分支，报告：

- `clean`
- `modified`
- `remote-missing`
- `unpublished`
- `unreleased`
- `release-missing`

```bash
skill-sync status ~/skills/release-notes
skill-sync status ~/skills/release-notes --json
```

### `skill-sync doctor`

检查 Node、`gh`、GitHub 登录状态，以及当前目录的 `.skill-sync.json`。环境不可用时退出码为 `1`。

## `.skill-sync.json`

单 Skill：

```json
{
  "version": 1,
  "mode": "skill",
  "repository": "acme/oncesaid-release-notes-skill",
  "branch": "main",
  "visibility": "private",
  "create": true
}
```

Collection：

```json
{
  "version": 1,
  "mode": "collection",
  "repository": "acme/oncesaid-labs-skills",
  "branch": "main",
  "visibility": "private",
  "create": true,
  "description": "Lark skill collection"
}
```

旧配置没有 `mode` 时按 `skill` 处理。

这个文件只存在于本地，**不会被发布**。它记录的是本地 Skill 或 Collection 和远端仓库的绑定关系，不记录版本；版本以 Git tag 为准。

交互式子命令或脚本模式都可以生成它；已经绑定的 Skill 再次执行 `init` 需要 `--force` 才会覆盖。

如果本地 Skill 目录被另一台机器重新克隆，需要重新执行 `init`。

## 版本规则

```text
main       最新已发布内容（默认分支）
v1.0.0     不可变版本
v1.1.0-rc.1 预发布版本（通过 --version 显式指定）
```

- **Patch**：文字修正、资源修复、不改变行为的调整
- **Minor**：新增向后兼容的能力、步骤或参考文档
- **Major**：改变必要输入、输出、工具权限或核心流程

Collection 使用同一套 SemVer 规则，但 tag 代表整组快照。

版本发布后：

- 不覆盖 tag，不 force push，不移动已发布版本。
- 需要回滚时安装旧 tag，或发布修复版本。
- `--bump` 只从最新的稳定 tag 递增，并自动忽略预发布 tag。
- `--version` 可以发布预发布版本。
- 已存在同版本 tag 时会报错。

## 发布状态与恢复

发布不是单个跨 API 原子事务，因此工具把状态设计成可重试流程：

```text
validated -> committed -> tagged -> released
```

### 仓库为空或初始化中断

新仓库会先创建一个临时初始化提交，再写入正式内容并删除临时文件。此前失败的 empty repository 可以直接重试同一版本。

### commit 已完成，tag 未创建

再次执行相同 `--version`。远端内容已经一致时不会创建重复 commit，只会补 tag 和 release。

### tag 已完成，release 未创建

再次执行相同 `--version`。工具检测到 tag 已指向当前分支，会只补 GitHub Release。

### 使用 `--bump` 时存在未完成 release

工具会拒绝继续 bump，并提示改用显式版本完成上一次发布，避免误升到下一个版本。

## 同步范围

会发布本地 Skill 目录中的所有普通文件，包括脚本、参考资料和资源。

以下内容不会发布：

- `.skill-sync.json`
- `.git/`
- `.DS_Store`
- 依赖和缓存目录（`node_modules/`、`__pycache__/`、`.venv/` 等）

以下内容会被拒绝并中止发布：

- 符号链接
- `.github/`，避免上传内容直接获得仓库工作流执行能力
- `.env` / `.env.*`（`.env.example` 等模板除外）
- `.npmrc`、`.netrc`、`.git-credentials`、私钥文件
- 明显包含私钥的内容

高置信度的 token 模式会产生 warning，但不会代替人工审查。

远端 `.github/` 被视为受保护目录，不会被同步或删除。除此之外，工具把仓库内容视为本地目录的镜像；删除远端文件必须显式传 `--allow-delete`。

首次同步到带有旧 README 或其他文件的已有仓库时，先运行 `--dry-run`，确认后加 `--allow-delete`。

## 安全边界

- 默认创建私有仓库。
- 不执行 Skill 中的任何脚本。
- 不保存 GitHub token；所有 API 请求通过已登录的 `gh` 发起。
- 发布前展示文件变化；`--dry-run` 不写入任何内容。
- 拒绝路径穿越风险条目、符号链接、环境文件和私钥。
- Skill 内容仍可能包含提示词注入或高风险链接；结构校验不是安全认证，公开前需要人工审查。

## 当前限制

- 只支持 GitHub.com，不支持 GitHub Enterprise Server。
- 单 Skill 模式一个仓库只管理一个根级 Skill；Collection 模式一个仓库管理一组 Skill。
- Collection 使用整组版本号，不支持每个 Skill 独立版本。
- 托管 Collection 位于 `~/.skill-sync/collections/`；显式 pack 根目录不允许 `SKILL.md`。
- 目标分支必须是仓库默认分支。
- 批量导入使用同一个初始版本号，不支持为每个 Skill 单独指定版本。
- 批量导入默认跳过失败项；需要全有或全无时使用 `--strict`。
- 批量导入仍会在发布阶段继续处理后续 Skill，并汇总所有失败。
- 不自动生成 README、CHANGELOG 或 LICENSE。
- 不自动修改已有仓库的可见性。
- 不支持 tag 删除、版本覆盖或强制推送。
- 本地配置不随仓库共享，每个本地副本需要单独 `init` 或重新导入。

## 开发

```bash
npm test
npm run check
```

项目没有运行时依赖。测试使用内存中的 GitHub fake，不会创建真实仓库。

主要模块：

```text
src/cli.mjs       命令解析和输出
src/interactive.mjs  交互式菜单与提示
src/skill.mjs     单 Skill 加载
src/collection.mjs  Collection 加载、skills.sh.json 校验与生成
src/collection-add.mjs  从 Skill 目录加入 Collection
src/collection-store.mjs  托管 Collection 存储
src/discovery.mjs   Skill 目录发现
src/files.mjs     文件扫描、限制、哈希和敏感内容检查
src/frontmatter.mjs  SKILL.md 解析
src/import.mjs    存量 Skill 发现、批量规划和执行
src/publish.mjs   发布计划和状态机
src/remote.mjs    远端快照和 diff
src/github.mjs    GitHub CLI / REST API 适配
src/status.mjs    本地/远端状态
```
