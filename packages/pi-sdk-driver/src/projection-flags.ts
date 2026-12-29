/**
 * Request-only projection rewrites earlier messages when a message crosses a "recent" boundary.
 * Strata caches an exact prompt prefix, and a boundary that moves on every tool result throws that
 * cache away. Measured on the loaded qwen4-35b model: with the moving boundary every growing turn
 * cached 0 tokens (2.3 s → 7.4 s from 8k to 26k prompt), with the user-message anchor every turn
 * cached the whole previous prompt and stayed ~2.2 s. Enabled by default; set
 * PI_GUI_STABLE_PROJECTION=0 to restore the moving boundary.
 */
export function stableProjectionEnabled(
  env: string | undefined = process.env.PI_GUI_STABLE_PROJECTION,
): boolean {
  return env !== "0";
}

export function lastUserIndex(messages: readonly { readonly role?: string }[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}
