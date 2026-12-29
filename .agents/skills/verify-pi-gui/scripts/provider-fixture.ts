import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface RealProviderFixture {
  /** auth.json content for the isolated agent dir; empty for a loopback endpoint. */
  readonly credentials: Record<string, unknown>;
  /** models.json content for a custom provider; undefined for one pi knows natively. */
  readonly models?: { providers: Record<string, unknown> };
}

function loopback(baseUrl: unknown): boolean {
  if (typeof baseUrl !== "string") return false;
  try {
    const url = new URL(baseUrl);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * A proof run uses the user's real provider. A loopback endpoint (Strata, LM Studio) is declared in
 * models.json and needs no auth.json entry; a cloud provider must have one, so a missing key blocks
 * the run instead of letting it pass. Only the selected provider is copied: other inline keys stay out.
 */
export async function realProviderFixture(
  source: string,
  provider: string,
): Promise<RealProviderFixture> {
  const auth = await readJson(join(source, "auth.json"));
  const models = await readJson(join(source, "models.json"));
  const providers = (models?.providers ?? {}) as Record<string, unknown>;
  const entry = providers[provider];
  const saved = auth?.[provider];
  if (!saved && !loopback((entry as { baseUrl?: unknown } | undefined)?.baseUrl)) {
    throw new Error(`BLOCKED: no saved credentials for ${provider}`);
  }
  return {
    credentials: saved ? { [provider]: saved } : {},
    ...(entry ? { models: { providers: { [provider]: entry } } } : {}),
  };
}
