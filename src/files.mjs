import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fail } from "./errors.mjs";
import { CONFIG_FILENAME } from "./config.mjs";

export const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 1000,
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 25 * 1024 * 1024,
});

export const PROTECTED_REMOTE_PREFIXES = Object.freeze([".github/"]);

const DENIED_FILES = new Set([".npmrc", ".netrc", ".git-credentials", ".pypirc"]);
const DENIED_DIRS = new Set(["node_modules", "__pycache__", ".venv", "venv", ".pnpm-store"]);

const SECRET_PATTERNS = [
  { label: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "OpenAI-style key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
];

export function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

export function isProtectedRemotePath(remotePath) {
  return PROTECTED_REMOTE_PREFIXES.some((prefix) => remotePath.startsWith(prefix));
}

function isDeniedEnvFile(name) {
  if (!name.startsWith(".env")) return false;
  if (name === ".env.example" || name === ".env.sample" || name === ".env.template") return false;
  return name === ".env" || name.startsWith(".env.");
}

export function gitBlobSha(content) {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

export function normalizeContent(buffer) {
  if (buffer.includes(0)) return buffer;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return Buffer.from(text.replace(/\r\n/g, "\n"), "utf8");
  } catch {
    return buffer;
  }
}

export function computeSkillHash(files) {
  const hash = createHash("sha256");
  const sorted = [...files].sort((left, right) =>
    Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)),
  );

  for (const file of sorted) {
    hash.update(Buffer.from(file.path, "utf8"));
    hash.update(Buffer.from([0]));
    hash.update(Buffer.from(String(file.content.length), "utf8"));
    hash.update(Buffer.from([0]));
    hash.update(file.content);
  }

  return hash.digest("hex");
}

function validateEntryName(name, relativePath) {
  if (/[\u0000-\u001f\u007f\\]/.test(name)) {
    fail("INVALID_FILE_NAME", `Unsupported control character or backslash in ${relativePath}.`);
  }
}

async function walkDirectory(root, directory, context) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    const relativePath = toPosix(path.relative(root, absolute));
    validateEntryName(entry.name, relativePath);

    if (entry.isSymbolicLink()) {
      fail(
        "SYMLINK_NOT_ALLOWED",
        `Skill contains a symbolic link: ${relativePath}. Copy the target into the skill instead.`,
      );
    }

    if (entry.isDirectory()) {
      if (entry.name === ".git") continue;
      if (relativePath === ".github" || relativePath.startsWith(".github/")) {
        fail(
          "GITHUB_DIRECTORY_NOT_ALLOWED",
          `Refusing to publish ${relativePath}. Workflow files are not part of skill content.`,
        );
      }
      if (DENIED_DIRS.has(entry.name)) {
        fail(
          "DENIED_DIRECTORY",
          `Refusing to publish ${relativePath}. Remove dependency/cache directories from the skill.`,
        );
      }
      if (relativePath.split("/").length > 32) {
        fail("SKILL_TOO_DEEP", `Skill directory is nested too deeply at ${relativePath}.`);
      }
      await walkDirectory(root, absolute, context);
      continue;
    }

    if (!entry.isFile()) {
      fail("UNSUPPORTED_FILE", `Unsupported filesystem entry: ${relativePath}`);
    }

    if (relativePath === CONFIG_FILENAME || entry.name === ".DS_Store") continue;
    if (relativePath.split("/").includes(".git")) continue;

    if (isDeniedEnvFile(entry.name) || DENIED_FILES.has(entry.name)) {
      fail(
        "SENSITIVE_FILE",
        `Refusing to publish sensitive file ${relativePath}. Remove it from the skill directory.`,
      );
    }
    if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(entry.name)) {
      fail("SENSITIVE_FILE", `Refusing to publish private key file ${relativePath}.`);
    }

    const fileStat = await stat(absolute);
    if (!fileStat.isFile()) {
      fail("UNSUPPORTED_FILE", `Unsupported filesystem entry: ${relativePath}`);
    }

    const raw = await readFile(absolute);
    if (raw.length > context.limits.maxFileBytes) {
      fail(
        "FILE_TOO_LARGE",
        `${relativePath} is ${raw.length} bytes; the per-file limit is ${context.limits.maxFileBytes}.`,
      );
    }

    const content = normalizeContent(raw);
    if (content.length !== raw.length) {
      context.warnings.push({
        code: "CRLF_NORMALIZED",
        message: `${relativePath} will be published with LF line endings.`,
      });
    }

    context.totalBytes += content.length;
    if (context.totalBytes > context.limits.maxTotalBytes) {
      fail(
        "SKILL_TOO_LARGE",
        `Skill exceeds the total size limit of ${context.limits.maxTotalBytes} bytes.`,
      );
    }

    context.files.push({
      path: relativePath,
      content,
      size: content.length,
      mode: (fileStat.mode & 0o111) !== 0 ? "100755" : "100644",
      sha: gitBlobSha(content),
    });
    context.count += 1;
    if (context.count > context.limits.maxFiles) {
      fail("TOO_MANY_FILES", `Skill exceeds the file limit of ${context.limits.maxFiles}.`);
    }

    if (content.length > 1024 * 1024) {
      context.warnings.push({
        code: "LARGE_FILE",
        message: `${relativePath} is larger than 1 MiB.`,
      });
    }

    if (content.includes(0)) continue;
    const text = content.toString("utf8");
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) {
      fail("PRIVATE_KEY_DETECTED", `Private key material found in ${relativePath}.`);
    }
    for (const { label, pattern } of SECRET_PATTERNS) {
      if (pattern.test(text)) {
        context.warnings.push({
          code: "POSSIBLE_SECRET",
          message: `${relativePath} contains a possible ${label}. Review before publishing.`,
        });
      }
    }
  }
}

export async function scanSkillDirectory(inputPath, { limits = DEFAULT_LIMITS } = {}) {
  let root = path.resolve(inputPath);
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail("SKILL_PATH_NOT_FOUND", `Skill directory does not exist: ${root}`);
    }
    throw error;
  }

  if (rootStat.isSymbolicLink()) {
    root = await realpath(root);
    rootStat = await stat(root);
  }
  if (!rootStat.isDirectory()) {
    fail("SKILL_PATH_NOT_DIRECTORY", `Skill path is not a directory: ${root}`);
  }

  const context = {
    files: [],
    warnings: [],
    totalBytes: 0,
    count: 0,
    limits,
  };
  await walkDirectory(root, root, context);

  context.files.sort((left, right) =>
    Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)),
  );

  const caseMap = new Map();
  for (const file of context.files) {
    const folded = file.path.toLowerCase();
    if (caseMap.has(folded)) {
      fail(
        "CASE_COLLISION",
        `Paths differ only by case: ${caseMap.get(folded)} and ${file.path}.`,
      );
    }
    caseMap.set(folded, file.path);
  }

  return {
    root,
    files: context.files,
    warnings: context.warnings,
    totalBytes: context.totalBytes,
    hash: computeSkillHash(context.files),
  };
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
