/**
 * Deterministic validation of a proposed dev patch manifest against an editable surface.
 * Inspired by Harness2 tree.SurfaceSpec, limited to path/limit/syntax checks; never executes
 * proposed code and never replaces human review/CI.
 */
import { redactText } from "./bundle.mjs";

export const DEFAULT_ALLOW_PATHS = Object.freeze([
  "packages/pi-sdk-driver/src/**",
  "packages/pi-sdk-driver/test/**",
  "scripts/agent-eval/**",
  "docs/**",
]);

export const DEFAULT_DENY_PATHS = Object.freeze([
  "**/dist/**",
  "**/node_modules/**",
  "**/.git/**",
  "**/*.lock",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "**/.env",
  "**/.env.*",
  "**/.pi/**",
  "**/*.pem",
  "**/*.key",
]);

export const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 32,
  maxFileBytes: 64 * 1024,
  maxTotalBytes: 256 * 1024,
});

function globToRegExp(glob) {
  const normalized = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let out = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const ch = normalized[index];
    if (ch === "*") {
      if (normalized[index + 1] === "*") {
        index += 1;
        if (normalized[index + 1] === "/") {
          index += 1;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${out}$`);
}

function compilePatterns(patterns, label) {
  if (patterns === undefined) return [];
  if (!Array.isArray(patterns)) throw new Error(`${label} must be an array of glob strings.`);
  return patterns.map((pattern) => {
    if (typeof pattern !== "string" || !pattern.trim())
      throw new Error(`${label} entries must be non-empty glob strings.`);
    return { pattern, regex: globToRegExp(pattern) };
  });
}

/** Normalise a workspace-relative path and reject escapes/absolute paths. */
export function normalizeRelPath(value) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("path must be a non-empty string");
  const raw = value.trim();
  if (raw.length > 512) throw new Error("path exceeds 512 characters");
  if (raw.includes("\0")) throw new Error("path contains a NUL byte");
  if (raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw))
    throw new Error("absolute path escapes the editable surface");
  const normalized = raw.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (parts.some((part) => part === "..")) throw new Error("path escapes the editable surface");
  const clean = parts.filter((part) => part && part !== ".").join("/");
  if (!clean) throw new Error("path must name a file");
  return clean;
}

export function createSurface(options = {}) {
  const maxFiles = options.maxFiles ?? DEFAULT_LIMITS.maxFiles;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_LIMITS.maxTotalBytes;
  for (const [key, value] of [
    ["maxFiles", maxFiles],
    ["maxFileBytes", maxFileBytes],
    ["maxTotalBytes", maxTotalBytes],
  ]) {
    if (!Number.isInteger(value) || value < 1)
      throw new Error(`${key} must be a positive integer.`);
  }
  return {
    allow: compilePatterns(options.allowPaths ?? [], "allowPaths"),
    deny: compilePatterns(options.denyPaths ?? [], "denyPaths"),
    maxFiles,
    maxFileBytes,
    maxTotalBytes,
  };
}

/** Default dev patch surface for PIGUI harness/docs/bench changes. */
export function defaultPatchSurface(overrides = {}) {
  return createSurface({
    allowPaths: overrides.allowPaths ?? DEFAULT_ALLOW_PATHS,
    denyPaths: [...DEFAULT_DENY_PATHS, ...(overrides.denyPaths ?? [])],
    maxFiles: overrides.maxFiles ?? DEFAULT_LIMITS.maxFiles,
    maxFileBytes: overrides.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes,
    maxTotalBytes: overrides.maxTotalBytes ?? DEFAULT_LIMITS.maxTotalBytes,
  });
}

function validateFile(file, index, surface, totals, errors) {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    errors.push(`files[${index}]: expected an object with path`);
    return;
  }
  let path;
  try {
    path = normalizeRelPath(file.path);
  } catch (error) {
    errors.push(`files[${index}]: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (surface.allow.length > 0 && !surface.allow.some((entry) => entry.regex.test(path)))
    errors.push(`${path}: path is outside the allowed editable surface`);
  const denied = surface.deny.find((entry) => entry.regex.test(path));
  if (denied) errors.push(`${path}: path is denied by "${denied.pattern}"`);
  if (file.content === undefined) {
    totals.files += 1;
    return;
  }
  if (typeof file.content !== "string") {
    errors.push(`${path}: content must be a string`);
    return;
  }
  totals.files += 1;
  const bytes = Buffer.byteLength(file.content, "utf8");
  totals.bytes += bytes;
  if (bytes > surface.maxFileBytes)
    errors.push(`${path}: content is ${bytes} bytes, exceeds maxFileBytes ${surface.maxFileBytes}`);
  const redacted = redactText(file.content);
  if (redacted.count > 0)
    errors.push(
      `${path}: content contains a secret-like pattern; remove credentials before proposing`,
    );
  if (path.toLowerCase().endsWith(".json")) {
    try {
      JSON.parse(file.content.replace(/^\uFEFF/, ""));
    } catch (error) {
      const detail = error instanceof Error ? error.message.slice(0, 80) : "parse error";
      errors.push(`${path}: invalid JSON (${detail})`);
    }
  }
}

/**
 * Validate a proposal manifest: { files: [{ path, content? }], note? }. Returns structured
 * errors instead of throwing for invalid proposals; configuration errors still throw.
 */
export function validateProposal(proposal, surface) {
  const errors = [];
  if (!surface || !Array.isArray(surface.allow) || !Array.isArray(surface.deny))
    throw new Error("validateProposal needs a surface from createSurface().");
  if (!proposal || typeof proposal !== "object" || !Array.isArray(proposal.files)) {
    errors.push("proposal must be an object with a files array");
    return { ok: false, errors, summary: { files: 0, bytes: 0 } };
  }
  if (proposal.files.length === 0) errors.push("proposal must list at least one file");
  if (proposal.files.length > surface.maxFiles)
    errors.push(`proposal lists ${proposal.files.length} files; maxFiles is ${surface.maxFiles}`);
  const totals = { files: 0, bytes: 0 };
  proposal.files.forEach((file, index) => validateFile(file, index, surface, totals, errors));
  if (totals.bytes > surface.maxTotalBytes)
    errors.push(
      `total content is ${totals.bytes} bytes, exceeds maxTotalBytes ${surface.maxTotalBytes}`,
    );
  return {
    ok: errors.length === 0,
    errors,
    summary: { files: totals.files, bytes: totals.bytes },
  };
}
