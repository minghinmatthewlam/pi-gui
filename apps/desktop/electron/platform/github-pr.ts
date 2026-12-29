import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePullReference, type PullRequestReview } from "../../contracts/github-pr";

const MAX_DIFF_BYTES = 1_500_000;

function apiBase(): string {
  return (process.env.GITHUB_API_BASE_URL?.trim() || "https://api.github.com").replace(/\/+$/, "");
}

function githubToken(): string | undefined {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  return token || undefined;
}

/**
 * Fetch a pull request with a read-only token and save its diff inside the workspace.
 * Nothing is posted to GitHub; the agent reviews the saved diff locally.
 */
export async function fetchPullRequest(
  reference: string,
  workspacePath: string,
): Promise<PullRequestReview> {
  const parsed = parsePullReference(reference);
  if (!parsed) throw new Error("Enter a GitHub PR URL or owner/repo#number.");
  const token = githubToken();
  if (!token) throw new Error("Set GITHUB_TOKEN or GH_TOKEN to review a pull request.");

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "pi-gui",
  };
  const pullUrl = `${apiBase()}/repos/${parsed.owner}/${parsed.repo}/pulls/${parsed.number}`;
  const metaResponse = await fetch(pullUrl, { headers });
  if (!metaResponse.ok) {
    const detail = (await metaResponse.text()).replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`GitHub API ${metaResponse.status}: ${detail || "request failed"}`);
  }
  const meta = (await metaResponse.json()) as {
    title?: unknown;
    html_url?: unknown;
    changed_files?: unknown;
  };

  const diffResponse = await fetch(pullUrl, {
    headers: { ...headers, Accept: "application/vnd.github.v3.diff" },
  });
  if (!diffResponse.ok) {
    throw new Error(`GitHub API ${diffResponse.status}: the diff could not be read.`);
  }
  const diff = await diffResponse.text();
  if (Buffer.byteLength(diff, "utf8") > MAX_DIFF_BYTES) {
    throw new Error("This pull request diff is larger than 1.5 MB; review it in smaller parts.");
  }

  const directory = join(workspacePath, ".pi", "pr-review");
  await mkdir(directory, { recursive: true });
  const diffPath = join(directory, `${parsed.repo}-${parsed.number}.diff`);
  await writeFile(diffPath, diff, "utf8");

  return {
    title:
      typeof meta.title === "string" && meta.title.trim()
        ? meta.title.trim()
        : `PR #${parsed.number}`,
    url:
      typeof meta.html_url === "string" && meta.html_url.trim()
        ? meta.html_url
        : `https://github.com/${parsed.owner}/${parsed.repo}/pull/${parsed.number}`,
    changedFiles: typeof meta.changed_files === "number" ? meta.changed_files : 0,
    diffPath,
  };
}
