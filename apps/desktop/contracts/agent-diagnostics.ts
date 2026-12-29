/** Read-only agent diagnostics for Settings; counts only, never prompts or command text. */
export interface AgentDiagnosticsSummary {
  readonly total: number;
  readonly approvals: number;
  readonly denials: number;
  readonly shellExec: number;
  readonly compactions: number;
  readonly contextOverflows: number;
  readonly contextProjections: number;
  readonly contextSavedBytes: number;
  readonly updatedAt?: string;
}

export interface AgentDiagnostics {
  readonly auditPath: string;
  readonly crashLogPath: string;
  readonly auditExists: boolean;
  readonly summary: AgentDiagnosticsSummary;
}
