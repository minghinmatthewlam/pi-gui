/**
 * PowerShell 5.1 turns native stderr progress into NativeCommandError records, which can make
 * the shell process exit 1 even when the native command exited 0; a trailing pipeline or
 * Write-Output can also hide a nonzero native exit behind a successful last statement.
 * Preserve the native exit status explicitly when one was set, while leaving pure PowerShell
 * commands and parser/throw failures untouched.
 */
export const POWERSHELL_EXIT_PROPAGATION = "if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }";

/** Appends one idempotent native-exit propagation tail to a PowerShell command. */
export function withPowerShellExitPropagation(command: string): string {
  if (!command.trim()) return command;
  if (command.trimEnd().endsWith(POWERSHELL_EXIT_PROPAGATION)) return command;
  return `${command}\n${POWERSHELL_EXIT_PROPAGATION}`;
}
