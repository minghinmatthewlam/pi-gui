import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { repairJsonStringFields } from "./argument-repair.js";
import { approveLocalCommand } from "./local-operation-safety.js";
import { withPowerShellExitPropagation } from "./powershell-exit.js";
import type { AgentPermissionPolicy } from "./agent-permissions.js";
import {
  cachedVerificationMessage,
  truncateCachedOutput,
  VerificationCheckCache,
} from "./verification-check-cache.js";
import { workspaceSourceFingerprint } from "./workspace-source-fingerprint.js";
import {
  createBashTool,
  createPowerShellTool,
  createLocalPowerShellOperations,
  createLocalBashOperations,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

const checks = ["build", "test", "typecheck", "lint"] as const;
type Check = (typeof checks)[number];

/** Text assertions (contains, JSON parse, schema) stay bounded like read results. */
const TEXT_ASSERTION_LIMIT = 1024 * 1024;
const MAX_EXACT_ENTRIES = 2000;
const MAX_SCHEMA_CHARS = 16_384;
const MAX_SCHEMA_DEPTH = 16;
const MAX_SCHEMA_NODES = 500;
const MAX_DOCUMENT_DEPTH = 64;
const MAX_DOCUMENT_NODES = 2000;
const MAX_SCHEMA_ERRORS = 5;

const JSON_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
/** JSON Schema keywords checked deterministically; anything else is rejected, not ignored. */
const SCHEMA_KEYWORDS = new Set([
  "type",
  "required",
  "properties",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
]);
const SCHEMA_ANNOTATIONS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "default",
  "examples",
  "$comment",
]);

export interface VerifyFileSpec {
  path: string;
  contains?: string;
  format?: "json";
  schema?: Record<string, unknown>;
  minBytes?: number;
  maxBytes?: number;
}

export interface VerifyFileConstraints {
  /** Paths that must not exist (extra or wrong deliverables). */
  absent?: readonly string[];
  /** Directories whose files must be exactly the listed files (recursively). */
  only?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function escapePointer(name: string): string {
  return name.replace(/~/g, "~0").replace(/\//g, "~1");
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length && left.every((item, index) => jsonEqual(item, right[index]))
    );
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(right, key) && jsonEqual(left[key], right[key]),
      )
    );
  }
  return false;
}

function matchesJsonType(value: unknown, type: string): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    default:
      return false;
  }
}

function jsonTypeLabel(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return "number";
  return typeof value;
}

function schemaError(pointer: string, detail: string): Error {
  return new Error(`Invalid JSON schema at ${pointer || "/"}: ${detail}.`);
}

/** Eager schema check: reject malformed or unsupported keywords instead of silently skipping them. */
function assertSchemaShape(
  schema: unknown,
  pointer: string,
  depth: number,
  state: { nodes: number },
): asserts schema is Record<string, unknown> {
  if (depth > MAX_SCHEMA_DEPTH)
    throw schemaError(pointer, `nesting exceeds ${MAX_SCHEMA_DEPTH} levels`);
  if (++state.nodes > MAX_SCHEMA_NODES)
    throw schemaError(pointer, `more than ${MAX_SCHEMA_NODES} schema nodes`);
  if (!isRecord(schema)) throw schemaError(pointer, "expected an object");
  for (const [key, value] of Object.entries(schema)) {
    if (SCHEMA_ANNOTATIONS.has(key)) continue;
    if (!SCHEMA_KEYWORDS.has(key))
      throw new Error(`Unsupported JSON schema keyword "${key}" at ${pointer || "/"}.`);
    if (key === "type") {
      const types =
        typeof value === "string" ? [value] : Array.isArray(value) ? (value as unknown[]) : [];
      if (
        types.length === 0 ||
        !types.every((entry) => typeof entry === "string" && JSON_TYPES.has(entry))
      )
        throw schemaError(`${pointer}/type`, `unknown type ${JSON.stringify(value)}`);
    } else if (key === "required") {
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))
        throw schemaError(`${pointer}/required`, "expected an array of property names");
    } else if (key === "properties") {
      if (!isRecord(value)) throw schemaError(`${pointer}/properties`, "expected an object");
      for (const [name, child] of Object.entries(value))
        assertSchemaShape(child, `${pointer}/properties/${escapePointer(name)}`, depth + 1, state);
    } else if (key === "additionalProperties") {
      if (typeof value !== "boolean")
        throw schemaError(`${pointer}/additionalProperties`, "expected a boolean");
    } else if (key === "items") {
      assertSchemaShape(value, `${pointer}/items`, depth + 1, state);
    } else if (key === "enum") {
      if (!Array.isArray(value) || value.length === 0)
        throw schemaError(`${pointer}/enum`, "expected a non-empty array");
    } else if (
      key === "minItems" ||
      key === "maxItems" ||
      key === "minLength" ||
      key === "maxLength"
    ) {
      if (!Number.isInteger(value) || (value as number) < 0)
        throw schemaError(`${pointer}/${key}`, "expected a non-negative integer");
    } else if (key === "minimum" || key === "maximum") {
      if (typeof value !== "number" || !Number.isFinite(value))
        throw schemaError(`${pointer}/${key}`, "expected a finite number");
    }
    // const accepts any JSON value.
  }
  const pairs: Array<[string, string]> = [
    ["minItems", "maxItems"],
    ["minLength", "maxLength"],
    ["minimum", "maximum"],
  ];
  for (const [min, max] of pairs)
    if (
      typeof schema[min] === "number" &&
      typeof schema[max] === "number" &&
      (schema[min] as number) > (schema[max] as number)
    )
      throw schemaError(pointer, `${min} cannot exceed ${max}`);
}

function validateJsonValue(
  value: unknown,
  schema: Record<string, unknown>,
  pointer: string,
  depth: number,
  state: { nodes: number; errors: string[] },
): void {
  if (state.errors.length >= MAX_SCHEMA_ERRORS) return;
  if (depth > MAX_DOCUMENT_DEPTH || ++state.nodes > MAX_DOCUMENT_NODES) {
    state.errors.push(
      `at ${pointer || "/"}: validation exceeds ${MAX_DOCUMENT_NODES} nodes or ${MAX_DOCUMENT_DEPTH} levels`,
    );
    return;
  }
  const at = pointer || "/";
  if (schema.type !== undefined) {
    const expected = Array.isArray(schema.type)
      ? (schema.type as string[])
      : [schema.type as string];
    if (!expected.some((type) => matchesJsonType(value, type))) {
      state.errors.push(`at ${at}: expected ${expected.join(" or ")}, got ${jsonTypeLabel(value)}`);
      return;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => jsonEqual(candidate, value)))
    state.errors.push(`at ${at}: value is not one of the allowed enum values`);
  if (Object.prototype.hasOwnProperty.call(schema, "const") && !jsonEqual(schema.const, value))
    state.errors.push(`at ${at}: value does not match const`);
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      state.errors.push(`at ${at}: shorter than minLength ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      state.errors.push(`at ${at}: longer than maxLength ${schema.maxLength}`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum)
      state.errors.push(`at ${at}: below minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum)
      state.errors.push(`at ${at}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      state.errors.push(`at ${at}: fewer than minItems ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      state.errors.push(`at ${at}: more than maxItems ${schema.maxItems}`);
    if (schema.items !== undefined)
      value.forEach((item, index) =>
        validateJsonValue(
          item,
          schema.items as Record<string, unknown>,
          `${pointer}/${index}`,
          depth + 1,
          state,
        ),
      );
  }
  if (isRecord(value)) {
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const name of required)
      if (!Object.prototype.hasOwnProperty.call(value, name))
        state.errors.push(`at ${at}: missing required property "${name}"`);
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [name, child] of Object.entries(properties))
      if (Object.prototype.hasOwnProperty.call(value, name))
        validateJsonValue(
          value[name],
          child as Record<string, unknown>,
          `${pointer}/${escapePointer(name)}`,
          depth + 1,
          state,
        );
    if (schema.additionalProperties === false)
      for (const name of Object.keys(value))
        if (!Object.prototype.hasOwnProperty.call(properties, name))
          state.errors.push(`at ${at}: unexpected property "${name}"`);
  }
}

/** Deterministic JSON Schema subset validation; throws on malformed/unsupported schema. */
export function validateJsonSchema(schema: Record<string, unknown>, value: unknown): string[] {
  assertSchemaShape(schema, "", 0, { nodes: 0 });
  const state = { nodes: 0, errors: [] as string[] };
  validateJsonValue(value, schema, "", 0, state);
  return state.errors;
}

/**
 * Evidence text for a project_verify call, including file assertion fields so a checklist
 * criterion about a schema field or format can cite this call. Never throws on history args.
 */
export function describeFileChecks(input: unknown): string {
  const args = isRecord(input) ? input : {};
  const parts: string[] = [typeof args.check === "string" ? args.check : ""];
  for (const value of Array.isArray(args.files) ? args.files : []) {
    const file = isRecord(value) ? value : {};
    if (typeof file.path === "string") parts.push(file.path);
    if (typeof file.contains === "string") parts.push(file.contains);
    if (typeof file.format === "string") parts.push(`format:${file.format}`);
    if (file.schema !== undefined) {
      let schema = "";
      try {
        schema = JSON.stringify(file.schema) ?? "";
      } catch {
        schema = "";
      }
      if (schema) parts.push(`schema:${schema}`);
    }
    if (typeof file.minBytes === "number") parts.push(`minBytes:${file.minBytes}`);
    if (typeof file.maxBytes === "number") parts.push(`maxBytes:${file.maxBytes}`);
  }
  for (const key of ["absent", "only"] as const)
    for (const path of Array.isArray(args[key]) ? (args[key] as unknown[]) : [])
      if (typeof path === "string") parts.push(`${key}:${path}`);
  return parts.filter(Boolean).join(" ").slice(0, 3000);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Ties checklist evidence to the exact check output, not just a tool-call ID. */
function verificationDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export async function planProjectCheck(root: string, check: Check): Promise<string> {
  if (!checks.includes(check)) throw new Error("Unknown project check.");
  if (await exists(join(root, "package.json"))) {
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      packageManager?: string;
      scripts?: Record<string, unknown>;
    };
    if (typeof manifest.scripts?.[check] !== "string" || !manifest.scripts[check].trim())
      throw new Error(
        `${check} is not declared in package.json. Choose another check or run a specific verification command with bash.`,
      );
    const declaredManager = /^(npm|pnpm|yarn|bun)@/.exec(manifest.packageManager ?? "")?.[1];
    const manager =
      declaredManager ??
      ((await exists(join(root, "pnpm-lock.yaml")))
        ? "pnpm"
        : (await exists(join(root, "yarn.lock")))
          ? "yarn"
          : (await exists(join(root, "bun.lock"))) || (await exists(join(root, "bun.lockb")))
            ? "bun"
            : "npm");
    return `${manager} run ${check}`;
  }
  if (await exists(join(root, "Cargo.toml")))
    return `cargo ${check === "typecheck" ? "check" : check === "lint" ? "clippy" : check}`;
  throw new Error(
    "No supported check manifest at workspace root. Use bash for this project's verification command.",
  );
}

export async function verifyProjectFiles(
  root: string,
  files: readonly VerifyFileSpec[],
  signal?: AbortSignal,
  extraRoots: readonly string[] = [],
  constraints: VerifyFileConstraints = {},
): Promise<string[]> {
  if (!Array.isArray(files) || files.length < 1 || files.length > 16)
    throw new Error("Provide 1–16 files.");
  const base = await realpath(root);
  // A session can verify a project that lives in another open folder (session 01a25608:
  // workspace on D:, Unity project on G:). Registered folders are explicit authority.
  const roots = [base];
  for (const extra of extraRoots) {
    if (!extra) continue;
    try {
      const resolved = await realpath(extra);
      if (!roots.includes(resolved)) roots.push(resolved);
    } catch {
      // An unregistered or removed folder is not authority.
    }
  }
  const inside = (target: string) =>
    roots.some((allowed) => {
      const rel = relative(allowed, target);
      return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel);
    });
  const resolveInside = (entry: unknown, tooLong: string): string => {
    if (typeof entry !== "string" || !entry.trim() || entry.length > 512) throw new Error(tooLong);
    const target = isAbsolute(entry) ? resolve(entry) : resolve(base, entry);
    if (!inside(target))
      throw new Error(
        `File must stay inside an open workspace. Allowed folders: ${roots.join(", ")}. Use a relative path or an absolute path inside one of them.`,
      );
    return target;
  };
  const resolvedReal = async (target: string, display: string): Promise<string> => {
    try {
      return await realpath(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Error(`${display} is missing or not a regular file.`);
      throw error;
    }
  };
  const verified: string[] = [];
  const verifiedReal = new Set<string>();
  for (const file of files as readonly VerifyFileSpec[]) {
    signal?.throwIfAborted();
    if (!isRecord(file))
      throw new Error("Each file needs a workspace-relative or allowed absolute path.");
    const path = resolveInside(
      file.path,
      "Each file needs a workspace-relative or allowed absolute path.",
    );
    const real = await resolvedReal(path, String(file.path));
    if (!inside(real)) throw new Error("File symlink leaves the allowed folders.");
    const info = await stat(path);
    if (!info.isFile() || info.size === 0)
      throw new Error(`${file.path} is missing, empty or not a regular file.`);
    for (const key of ["minBytes", "maxBytes"] as const) {
      const bound = file[key];
      if (bound !== undefined && (!Number.isInteger(bound) || bound < 0))
        throw new Error(`${file.path}: ${key} must be a non-negative integer.`);
    }
    if (file.minBytes !== undefined && file.maxBytes !== undefined && file.minBytes > file.maxBytes)
      throw new Error(`${file.path}: minBytes cannot exceed maxBytes.`);
    if (file.minBytes !== undefined && info.size < file.minBytes)
      throw new Error(`${file.path} is ${info.size} bytes, below minBytes ${file.minBytes}.`);
    if (file.maxBytes !== undefined && info.size > file.maxBytes)
      throw new Error(`${file.path} is ${info.size} bytes, exceeds maxBytes ${file.maxBytes}.`);
    if (file.format !== undefined && file.format !== "json")
      throw new Error(
        `Unsupported format ${JSON.stringify(file.format)}; files support format: "json".`,
      );
    let schema: Record<string, unknown> | undefined;
    if (file.schema !== undefined) {
      if (!isRecord(file.schema)) throw new Error(`${file.path}: schema must be a JSON object.`);
      let serialized = "";
      try {
        serialized = JSON.stringify(file.schema) ?? "";
      } catch {
        throw new Error(`${file.path}: schema must be JSON-serializable.`);
      }
      if (serialized.length > MAX_SCHEMA_CHARS)
        throw new Error(`${file.path}: schema exceeds ${MAX_SCHEMA_CHARS} characters.`);
      assertSchemaShape(file.schema, "", 0, { nodes: 0 });
      schema = file.schema;
    }
    const needsText = file.contains !== undefined || file.format === "json" || schema !== undefined;
    if (needsText) {
      if (file.contains !== undefined) {
        if (typeof file.contains !== "string" || !file.contains || file.contains.length > 200)
          throw new Error("contains must be 1–200 characters.");
      }
      if (info.size > TEXT_ASSERTION_LIMIT)
        throw new Error("Text assertions are limited to 1 MiB; use grep for larger files.");
      const content = await readFile(path, { encoding: "utf8", signal });
      if (file.contains !== undefined && !content.includes(file.contains))
        throw new Error(`${file.path} does not contain the expected text.`);
      if (file.format === "json" || schema !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch (error) {
          const detail = error instanceof Error ? error.message.slice(0, 120) : "parse error";
          throw new Error(`${file.path}: not valid JSON (${detail}).`);
        }
        if (schema !== undefined) {
          const errors = validateJsonSchema(schema, parsed);
          if (errors.length > 0)
            throw new Error(`${file.path}: schema mismatch: ${errors.join("; ")}.`);
        }
      }
    }
    verified.push(file.path);
    verifiedReal.add(real);
  }

  if (constraints.absent !== undefined) {
    if (!Array.isArray(constraints.absent) || constraints.absent.length > 16)
      throw new Error("absent must list at most 16 paths.");
    for (const entry of constraints.absent) {
      signal?.throwIfAborted();
      const target = resolveInside(
        entry,
        "Each absent path must be a workspace-relative or allowed absolute path.",
      );
      if (await exists(target)) throw new Error(`${entry} must not exist.`);
    }
  }

  if (constraints.only !== undefined) {
    if (!Array.isArray(constraints.only) || constraints.only.length > 8)
      throw new Error("only must list at most 8 directories.");
    for (const dir of constraints.only) {
      signal?.throwIfAborted();
      const dirPath = resolveInside(
        dir,
        "Each only directory must be a workspace-relative or allowed absolute path.",
      );
      const dirReal = await resolvedReal(dirPath, String(dir));
      if (!inside(dirReal)) throw new Error("File symlink leaves the allowed folders.");
      if (!(await stat(dirReal)).isDirectory()) throw new Error(`${dir} is not a directory.`);
      const extras: string[] = [];
      const stack = [dirReal];
      let visited = 0;
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const entry of await readdir(current, { withFileTypes: true })) {
          signal?.throwIfAborted();
          if (++visited > MAX_EXACT_ENTRIES)
            throw new Error(
              `${dir}: contains more than ${MAX_EXACT_ENTRIES} entries; narrow the directory.`,
            );
          const full = join(current, entry.name);
          const display = relative(dirReal, full).replace(/\\/g, "/");
          if (entry.isDirectory()) {
            stack.push(full);
            continue;
          }
          if (entry.isFile()) {
            if (!verifiedReal.has(full)) extras.push(display);
            continue;
          }
          if (entry.isSymbolicLink()) {
            let target: string;
            try {
              target = await realpath(full);
            } catch {
              extras.push(display);
              continue;
            }
            if (!inside(target)) throw new Error("File symlink leaves the allowed folders.");
            if ((await stat(target)).isFile() && verifiedReal.has(target)) continue;
          }
          extras.push(display);
        }
      }
      if (extras.length > 0)
        throw new Error(
          `Unexpected file in ${dir}: ${extras.slice(0, 5).join(", ")}${
            extras.length > 5 ? ` and ${extras.length - 5} more` : ""
          } (not listed in files).`,
        );
    }
  }
  return verified;
}

export function projectVerificationExtension(
  root: string,
  policy?: AgentPermissionPolicy,
  extraRoots?: () => Promise<readonly string[]>,
): ExtensionFactory {
  return (pi) => {
    const verificationCache = new VerificationCheckCache();
    if (typeof pi.on === "function") {
      pi.on("before_agent_start", (event) => {
        if (event.messageType === "custom") return;
        verificationCache.clear();
      });
    }
    pi.registerTool({
      name: "project_verify",
      label: "Project verification",
      exposure: "deferred",
      defaultActive: false,
      description:
        'Run a declared Node/Rust build, test, typecheck or lint (checks build/test/typecheck/lint), or assert deliverable files with check:"files". files: 1–16 existing nonempty paths inside an open workspace (absolute paths only there; never copies). Per file: contains (substring ≤1 MiB), format:"json" (valid JSON ≤1 MiB), schema (JSON Schema subset: type, required, properties, additionalProperties boolean, items, enum, const, minItems/maxItems, minLength/maxLength, minimum/maximum; rejects others; implies JSON), minBytes/maxBytes. absent: paths that must not exist; only: directories whose files must exactly match listed files (recursively). Example: {"check":"files","files":[{"path":"out/report.json","format":"json","schema":{"type":"object","required":["total"],"properties":{"total":{"type":"number"}}}}],"only":["out"]}. A successful call ID is checklist evidence; choose relevant checks.',
      prepareArguments: (args) =>
        repairJsonStringFields(args, ["files", "absent", "only"]) as never,
      parameters: {
        type: "object",
        required: ["check"],
        properties: {
          check: { type: "string", enum: [...checks, "files"] },
          timeout: {
            type: "integer",
            minimum: 1,
            maximum: 1800,
            description: "Seconds; default 300",
          },
          files: {
            type: "array",
            minItems: 1,
            maxItems: 16,
            items: {
              type: "object",
              required: ["path"],
              properties: {
                path: { type: "string", minLength: 1, maxLength: 512 },
                contains: { type: "string", minLength: 1, maxLength: 200 },
                format: {
                  type: "string",
                  enum: ["json"],
                  description: "File parses as JSON (implies 1 MiB text limit)",
                },
                schema: {
                  type: "object",
                  description:
                    "JSON Schema subset on parsed JSON: type, required, properties, additionalProperties (boolean), items, enum, const, minItems/maxItems, minLength/maxLength, minimum/maximum; other keywords rejected.",
                },
                minBytes: { type: "integer", minimum: 0 },
                maxBytes: { type: "integer", minimum: 0 },
              },
            },
          },
          absent: {
            type: "array",
            minItems: 1,
            maxItems: 16,
            items: { type: "string", minLength: 1, maxLength: 512 },
            description: "Paths that must not exist",
          },
          only: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 512 },
            description: "Directories whose files must exactly match the listed files (recursive)",
          },
        },
      },
      async execute(id, input, signal, onUpdate, ctx) {
        const params = input as unknown as {
          check: Check | "files";
          timeout?: number;
          files?: VerifyFileSpec[];
          absent?: string[];
          only?: string[];
        };
        if (params.check === "files") {
          const roots = extraRoots ? await extraRoots().catch(() => []) : [];
          if (policy) {
            const paths = [
              ...(params.files ?? []).map((file) => file?.path),
              ...(params.absent ?? []),
              ...(params.only ?? []),
            ].filter((path): path is string => typeof path === "string");
            for (const path of paths) await policy.authorizeFile(ctx, path, false);
          }
          const files = await verifyProjectFiles(root, params.files ?? [], signal, roots, {
            ...(params.absent !== undefined ? { absent: params.absent } : {}),
            ...(params.only !== undefined ? { only: params.only } : {}),
          });
          const assertions: string[] = [];
          if (
            (params.files ?? []).some(
              (file) => file?.format === "json" || file?.schema !== undefined,
            )
          )
            assertions.push("JSON/schema");
          if (
            (params.files ?? []).some(
              (file) => file?.minBytes !== undefined || file?.maxBytes !== undefined,
            )
          )
            assertions.push("byte bounds");
          if ((params.absent ?? []).length > 0)
            assertions.push(`absent: ${params.absent!.join(", ")}`);
          if ((params.only ?? []).length > 0) assertions.push(`only: ${params.only!.join(", ")}`);
          return {
            content: [
              {
                type: "text",
                text: `Verified ${files.length} nonempty files: ${files.join(", ")}${
                  assertions.length > 0 ? `\nAssertions: ${assertions.join("; ")}` : ""
                }\nCheck ID: ${id}`,
              },
            ],
            details: {
              verification: {
                success: true,
                check: "files",
                files,
                digest: verificationDigest(files.join("\n")),
              },
            },
          };
        }
        const timeout = params.timeout ?? 300;
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 1800)
          throw new Error("timeout must be an integer from 1 to 1800 seconds.");
        const command = await planProjectCheck(root, params.check);
        signal?.throwIfAborted();
        const cacheKey = `project_verify\0${root}\0${params.check}\0${command}`;
        const sourceGenerationBefore = policy?.sourceMutationGeneration;
        let fingerprintBefore: string | undefined;
        if (policy?.hasToolBeforeWorkspace(id)) {
          fingerprintBefore = policy.takeToolBeforeWorkspace(id);
        } else {
          fingerprintBefore = await workspaceSourceFingerprint(root);
        }
        if (fingerprintBefore) {
          const cached = verificationCache.get(cacheKey, fingerprintBefore, sourceGenerationBefore);
          if (cached) {
            return {
              content: [
                {
                  type: "text",
                  text: `Passed ${command}\nCheck ID: ${id}\n${cachedVerificationMessage(cached, command)}`,
                },
              ],
              structuredContent: { exit_code: cached.exitCode },
              details: {
                piGuiVerificationCache: {
                  hit: true,
                  fingerprint: fingerprintBefore,
                  cachedAt: cached.cachedAt,
                },
                verification: {
                  success: true,
                  check: params.check,
                  command,
                  digest: cached.digest ?? verificationDigest(cached.output),
                  exitCode: cached.exitCode,
                },
              },
            };
          }
        }
        if (!policy) await approveLocalCommand(ctx, command, signal);
        signal?.throwIfAborted();
        const host =
          process.platform === "win32"
            ? createLocalPowerShellOperations()
            : createLocalBashOperations();
        const operations = policy
          ? {
              exec: (cmd: string, cwd: string, opts: Parameters<typeof host.exec>[2]) =>
                policy.execute(cmd, cwd, opts, ctx, host),
            }
          : process.platform === "win32"
            ? {
                exec: (cmd: string, cwd: string, opts: Parameters<typeof host.exec>[2]) =>
                  host.exec(withPowerShellExitPropagation(cmd), cwd, opts),
              }
            : undefined;
        const shell =
          process.platform === "win32"
            ? createPowerShellTool(root, { ...(operations ? { operations } : {}) })
            : createBashTool(root, { ...(operations ? { operations } : {}) });
        const result = await shell.execute(id, { command, timeout }, signal, onUpdate);
        const success = result.isError !== true;
        const output = result.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n");
        const exitCode = (result.structuredContent as { exit_code?: unknown } | undefined)
          ?.exit_code;
        if (exitCode === 0 && result.isError !== true) {
          const fingerprintAfter = policy
            ? await policy.workspaceAfterFingerprint(id, root)
            : await workspaceSourceFingerprint(root);
          if (
            fingerprintAfter &&
            fingerprintBefore === fingerprintAfter &&
            (!policy || policy.sourceMutationGeneration === sourceGenerationBefore)
          ) {
            const truncated = truncateCachedOutput(output);
            verificationCache.set(cacheKey, {
              fingerprint: fingerprintBefore,
              output: truncated.text,
              literalOutputLength: truncated.literalLength,
              cachedAt: new Date().toISOString(),
              exitCode: 0,
              digest: verificationDigest(output),
              ...(sourceGenerationBefore !== undefined
                ? { sourceGeneration: sourceGenerationBefore }
                : {}),
            });
          }
        } else {
          verificationCache.delete(cacheKey);
        }
        return {
          ...result,
          content: result.content.map((part, index) =>
            part.type === "text" && index === 0
              ? {
                  ...part,
                  // The checklist needs this exact ID; without it the model guesses and gets rejected.
                  text: `${success ? "Passed" : "Failed"} ${command}\nCheck ID: ${id}\n${part.text}`,
                }
              : part,
          ),
          details: {
            ...result.details,
            verification: {
              success,
              check: params.check,
              command,
              digest: verificationDigest(output),
              ...(typeof exitCode === "number" ? { exitCode } : {}),
            },
          },
        };
      },
    });
  };
}
