/** A fetched pull request whose diff is saved inside the workspace for a local review. */
export interface PullRequestReview {
  readonly title: string;
  readonly url: string;
  readonly changedFiles: number;
  readonly diffPath: string;
}

export interface PullReference {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}

/** Accepts a GitHub PR URL, owner/repo#123, or owner/repo 123. */
export function parsePullReference(input: string): PullReference | undefined {
  const text = input.trim();
  const url =
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(text);
  if (url) return reference(url[1]!, url[2]!, url[3]!);
  const short = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/.exec(text);
  if (short) return reference(short[1]!, short[2]!, short[3]!);
  const spaced = /^([^/\s#]+)\/([^/\s#]+)\s+(\d+)$/.exec(text);
  if (spaced) return reference(spaced[1]!, spaced[2]!, spaced[3]!);
  return undefined;
}

function reference(owner: string, repo: string, rawNumber: string): PullReference | undefined {
  const number = Number(rawNumber);
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return undefined;
  if (!Number.isSafeInteger(number) || number < 1) return undefined;
  return { owner, repo, number };
}

/** The message sent to the agent: the diff stays on disk, so a large PR does not fill the prompt. */
export function buildPullReviewPrompt(review: PullRequestReview): string {
  return [
    `Review GitHub PR ${review.url}: "${review.title}" (${review.changedFiles} files changed).`,
    `The full diff is saved at ${review.diffPath}.`,
    "Read it and report prioritized, actionable findings with file:line references.",
    "Do not edit files, post comments, or run commands that change the checkout.",
  ].join("\n");
}
