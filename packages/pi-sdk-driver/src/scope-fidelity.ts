import { resolve } from "node:path";
import { messageText } from "./session-supervisor-utils.js";

/**
 * Deterministic scope/fidelity constraints taken only from explicit user wording
 * ("only these files ...", "do not touch ..."). Never inferred: text without an explicit
 * trigger and a concrete path yields no constraint, so ordinary tasks are not blocked.
 */
export interface ScopeConstraints {
  readonly allowed: readonly string[];
  readonly forbidden: readonly string[];
  /** Additive explicit approvals that expand/clear scope without narrowing all other paths. */
  readonly approved?: readonly string[];
}

const ALLOWED_TRIGGER =
  /(?:только\s+(?:файл[а-яё]*\s+|папк[а-яё]*\s+|в\s+|меня[йт][а-яё]*\s+|редактир[а-яё]*\s+|созда[йт][а-яё]*\s+)?|разреш(?:ить|ено|аю|и(?:ть)?)\s*|можно\s+(?:менять|редактировать|трогать|править)\s+|меня[йт][а-яё]*\s+только\s+|редактируй\s+только\s+|only\s+(?:modify|edit|touch|change|create|write)\s+|edit(?:s)?\s+only\s+(?:in|to)\s+|allowed\s+(?:paths?|files?|directories?)\s*:?\s*|only\s+files?\s*:?\s*|(?:yes[,\s]+)?(?:allow|approve)\s+(?:editing|changes?\s+to|the\s+edit)\s+|you\s+may\s+(?:edit|modify|change)\s+)/i;

const EXCLUSIVE_TRIGGER =
  /(?:только|(?<![a-z])only(?![a-z])|allowed\s+(?:paths?|files?|directories?)\s*:?)/i;

const FORBIDDEN_TRIGGER =
  /(?:не\s+(?:трогай|меняй|редактируй|изменяй|модифицируй|создавай|удаляй|запускай)[а-яё]*|без\s+изменени[а-яё]*|do\s+not\s+(?:touch|modify|edit|change|create|delete)|don['’]t\s+(?:touch|modify|edit|change|create|delete)|without\s+(?:changing|modifying|editing|touching)|leave\s+.+\s+unchanged)/i;

function looksLikePath(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 160 || /\s/.test(value)) return false;
  if (/^[a-z]+:\/\//i.test(value)) return false;
  if (/[\\/]/.test(value)) return true;
  return /^[\w.*-]+\.[A-Za-z0-9]{1,8}$/.test(value);
}

function normalizeScopeToken(raw: string): string | undefined {
  let token = raw.trim();
  if (!token) return undefined;
  if (token.endsWith("/*")) token = `${token.slice(0, -2)}/`;
  const directory = /[\\/]$/.test(token);
  token = token.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!token || token.includes("..") || /^[a-z]+:\/\//i.test(token)) return undefined;
  return directory ? `${token}/` : token;
}

interface LocatedToken {
  readonly token: string;
  readonly index: number;
}

function sentenceTokens(sentence: string): LocatedToken[] {
  const found: LocatedToken[] = [];
  const quoted = /`([^`\n]{1,160})`|"([^"\n]{1,160})"|'([^'\n]{1,160})'/g;
  for (const match of sentence.matchAll(quoted)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    if (!looksLikePath(raw)) continue;
    const token = normalizeScopeToken(raw);
    if (token) found.push({ token, index: match.index ?? 0 });
  }
  const plain = /(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.*-]+|\b[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,8}\b/g;
  for (const match of sentence.matchAll(plain)) {
    const raw = match[0];
    if (!looksLikePath(raw)) continue;
    const token = normalizeScopeToken(raw);
    if (token) found.push({ token, index: match.index ?? 0 });
  }
  const seen = new Set<string>();
  return found
    .sort((left, right) => left.index - right.index)
    .filter((entry) => {
      if (seen.has(entry.token)) return false;
      seen.add(entry.token);
      return true;
    });
}

export function extractScopeConstraints(text: string): ScopeConstraints {
  const allowed = new Set<string>();
  const forbidden = new Set<string>();
  const approved = new Set<string>();
  for (const sentence of String(text ?? "").split(/(?<=[.!?;\n])\s+/)) {
    const tokens = sentenceTokens(sentence);
    if (tokens.length === 0) continue;
    const allowMatch = ALLOWED_TRIGGER.exec(sentence);
    const forbidMatch = FORBIDDEN_TRIGGER.exec(sentence);
    const allowAt =
      allowMatch && /(?:^|\s)не\s*$/i.test(sentence.slice(0, allowMatch.index))
        ? -1
        : (allowMatch?.index ?? -1);
    const forbidAt = forbidMatch?.index ?? -1;
    const exclusive = allowAt >= 0 && EXCLUSIVE_TRIGGER.test(sentence);
    for (const entry of tokens) {
      if (forbidAt >= 0 && entry.index > forbidAt) {
        forbidden.add(entry.token);
        continue;
      }
      if (allowAt >= 0 && entry.index > allowAt && (forbidAt < 0 || entry.index < forbidAt)) {
        if (exclusive) allowed.add(entry.token);
        else approved.add(entry.token);
      }
    }
  }
  // An explicit later allow list for the same path wins over an earlier restriction.
  for (const token of allowed) forbidden.delete(token);
  for (const token of approved) forbidden.delete(token);
  return {
    allowed: [...allowed],
    forbidden: [...forbidden],
    ...(approved.size > 0 ? { approved: [...approved] } : {}),
  };
}

/** Effective constraints from the branch: latest allowed list wins, forbidden paths accumulate. */
export function collectScopeConstraints(branch: readonly unknown[]): ScopeConstraints {
  const allowed = new Set<string>();
  const forbidden = new Set<string>();
  for (const source of branch) {
    const entry = source as
      { readonly message?: { readonly role?: unknown; readonly content?: unknown } } | undefined;
    if (entry?.message?.role !== "user") continue;
    const text = messageText(entry.message as never);
    if (!text) continue;
    const scoped = extractScopeConstraints(text);
    if (scoped.allowed.length > 0) {
      allowed.clear();
      for (const token of scoped.allowed) {
        allowed.add(token);
        forbidden.delete(token);
      }
    }
    const approved = scoped.approved ?? [];
    for (const token of approved) {
      forbidden.delete(token);
      if (allowed.size > 0) allowed.add(token);
    }
    for (const token of scoped.forbidden) {
      if (!allowed.has(token) && !approved.includes(token)) forbidden.add(token);
    }
  }
  return { allowed: [...allowed], forbidden: [...forbidden] };
}

function absoluteScopePath(value: string, cwd: string): string {
  const slashed = resolve(cwd, value).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}

function tokenMatches(token: string, target: string, cwd: string): boolean {
  const directory = token.endsWith("/") || !/\.[A-Za-z0-9]{1,8}$/.test(token);
  const cleaned = token.replace(/\/+$/, "");
  const tokenPath = absoluteScopePath(cleaned, cwd);
  if (target === tokenPath) return true;
  return directory && target.startsWith(`${tokenPath}/`);
}

/** Concrete blocking reason when an edit/write target violates explicit user scope. */
export function scopeViolation(
  constraints: ScopeConstraints,
  targetPath: string,
  cwd = ".",
): string | undefined {
  if (!targetPath || (constraints.allowed.length === 0 && constraints.forbidden.length === 0))
    return undefined;
  const target = absoluteScopePath(targetPath, cwd);
  const forbidden = constraints.forbidden.find((token) => tokenMatches(token, target, cwd));
  if (forbidden)
    return `Blocked: ${targetPath} matches an explicit user restriction (${forbidden} must not be changed).`;
  if (
    constraints.allowed.length > 0 &&
    !constraints.allowed.some((token) => tokenMatches(token, target, cwd))
  )
    return `Blocked: ${targetPath} is outside the explicit user scope (${constraints.allowed.join(", ")}).`;
  return undefined;
}
