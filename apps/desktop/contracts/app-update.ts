/** In-app update state pushed from the main process to every window. */
export type AppUpdateStatus = "idle" | "checking" | "available" | "downloading" | "ready" | "error";

export interface AppUpdateState {
  readonly status: AppUpdateStatus;
  /** The version offered by the latest published release. */
  readonly version?: string;
  /** Download progress, 0-100, while `status` is "downloading". */
  readonly percent?: number;
  readonly error?: string;
}
