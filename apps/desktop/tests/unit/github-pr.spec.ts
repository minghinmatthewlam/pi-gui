import { expect, test } from "@playwright/test";
import { buildPullReviewPrompt, parsePullReference } from "../../contracts/github-pr";

test("pull request references parse from a URL or owner/repo#number", () => {
  expect(parsePullReference("https://github.com/acme/widget/pull/7")).toEqual({
    owner: "acme",
    repo: "widget",
    number: 7,
  });
  expect(parsePullReference("https://github.com/acme/widget/pull/7/files")).toEqual({
    owner: "acme",
    repo: "widget",
    number: 7,
  });
  expect(parsePullReference("acme/widget#7")).toEqual({ owner: "acme", repo: "widget", number: 7 });
  expect(parsePullReference("acme/widget 7")).toEqual({ owner: "acme", repo: "widget", number: 7 });
  expect(parsePullReference("https://gitlab.com/acme/widget/pull/7")).toBeUndefined();
  expect(parsePullReference("acme/widget#0")).toBeUndefined();
  expect(parsePullReference("not a pull request")).toBeUndefined();
  expect(parsePullReference("")).toBeUndefined();
});

test("the review prompt points at the saved diff, not the whole patch", () => {
  const prompt = buildPullReviewPrompt({
    title: "Fix the widget",
    url: "https://github.com/acme/widget/pull/7",
    changedFiles: 2,
    diffPath: "C:\project\.pi\pr-review\widget-7.diff",
  });
  expect(prompt).toContain("https://github.com/acme/widget/pull/7");
  expect(prompt).toContain("Fix the widget");
  expect(prompt).toContain("widget-7.diff");
  expect(prompt).toContain("Do not edit files");
});
