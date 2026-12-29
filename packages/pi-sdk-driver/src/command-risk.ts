/**
 * Deterministic risk hints for a shell command. This is not a permission decision: the
 * sandbox and the user's approval remain the authority. It tells the person reading the dialog
 * (and the lifecycle audit) what kind of damage an approved command could do.
 *
 * Labels are fixed English strings so they are safe to display and to hash-free audit.
 */
export type CommandRiskLevel = "low" | "medium" | "high";

export interface CommandRisk {
  readonly level: CommandRiskLevel;
  readonly reasons: readonly string[];
}

const HIGH_RULES: readonly { readonly reason: string; readonly pattern: RegExp }[] = [
  {
    reason: "recursive delete",
    pattern:
      /\brm\s+-[a-z]*[rf][a-z]*\b|\b(?:rmdir|rd)\s+\/[sq]\b|\bdel\s+\/[sq]\b|Remove-Item\b[^\n]*-Recurse\b/i,
  },
  {
    reason: "system or disk command",
    pattern:
      /(?:^|[;&|]\s*)(?:format|diskpart|mkfs(?:\.\w+)?|shutdown|Restart-Computer|Stop-Computer)\b|\bdd\s+if=/i,
  },
  {
    reason: "privilege escalation",
    pattern: /\b(?:sudo|doas|runas)\b|Start-Process\b[^\n]*-Verb\s+RunAs\b/i,
  },
  {
    reason: "pipes a download into a shell",
    pattern:
      /\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n|]*\|\s*(?:sh|bash|zsh|iex|Invoke-Expression)\b/i,
  },
  {
    reason: "destructive Git command",
    pattern:
      /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*[xdf]|checkout\s+--\s+\.)\b|\bgit\s+push\b[^\n]*(?:--force(?!-with-lease)|(?:\s|^)-f(?:\s|$))/i,
  },
  {
    reason: "credential path",
    pattern:
      /(?:\.ssh[/\\]|id_rsa|\.aws[/\\]|auth\.json|models\.json|\.npmrc|\.netrc|credentials\.json|keychain|\.git-credentials)/i,
  },
];

const MEDIUM_RULES: readonly { readonly reason: string; readonly pattern: RegExp }[] = [
  {
    reason: "network access",
    pattern:
      /\b(?:curl|wget|nc|ncat|ssh|scp|sftp|ftp|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b(?!-)/i,
  },
  {
    reason: "package publish or global install",
    pattern: /\b(?:npm|pnpm|yarn)\s+(?:publish|(?:i|install|add)\s+(?:-g|--global)\b)/i,
  },
  { reason: "process termination", pattern: /\b(?:kill|pkill|taskkill|Stop-Process)\b/i },
  {
    reason: "system configuration",
    pattern: /\breg\s+(?:add|delete)\b|\b(?:Set|New)-ItemProperty\b/i,
  },
];

function classifyRules(command: string): string[] {
  const reasons: string[] = [];
  for (const rule of HIGH_RULES) {
    if (!reasons.includes(rule.reason) && rule.pattern.test(command)) reasons.push(rule.reason);
  }
  return reasons;
}

function mediumReasons(command: string): string[] {
  const reasons: string[] = [];
  for (const rule of MEDIUM_RULES) {
    if (!reasons.includes(rule.reason) && rule.pattern.test(command)) reasons.push(rule.reason);
  }
  return reasons;
}

export function classifyCommandRisk(command: string): CommandRisk {
  const high = classifyRules(command);
  if (high.length) return { level: "high", reasons: high };
  const medium = mediumReasons(command);
  if (medium.length) return { level: "medium", reasons: medium };
  return { level: "low", reasons: [] };
}

/** One dialog line; high risk leads with a warning so a long command cannot bury it. */
export function describeCommandRisk(risk: CommandRisk): string | undefined {
  if (risk.level === "low") return undefined;
  const reasons = risk.reasons.join("; ");
  return risk.level === "high"
    ? `High risk: ${reasons}. Review the exact command before approving.`
    : `Risk: ${reasons}.`;
}
