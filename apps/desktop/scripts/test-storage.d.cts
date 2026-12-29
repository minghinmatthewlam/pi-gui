export const testStorageRoot: string;
export const sandboxCacheRoot: string;
export const testTempRoot: string;
export function makeTestDirectory(prefix: string): Promise<string>;
export function trackTestProcess(directory: string, pid: number | undefined): void;
