import { expect, test } from "@playwright/test";
import { describeComposerError } from "../../src/features/conversation/composer-error";

test("provider failures match error semantics rather than numbers or words inside other text", () => {
  expect(describeComposerError("Custom validator rejected 4090 records")).toBeNull();
  expect(describeComposerError("The networking policy rejected this action")).toBeNull();
  expect(describeComposerError("ECONNREFUSED 127.0.0.1:4090")?.title).toContain("unreachable");
  expect(describeComposerError("HTTP 409: service unavailable")?.title).toContain("unreachable");
});

test("composer errors give actionable guidance for auth, quota, overload and timeout failures", () => {
  expect(describeComposerError("401 Unauthorized: invalid API key")?.title).toContain(
    "credentials",
  );
  expect(describeComposerError("insufficient_quota: billing limit")?.title).toContain("limit");
  expect(describeComposerError("429 Too Many Requests")?.title).toContain("rate-limit");
  expect(describeComposerError("The model is overloaded")?.title).toContain("overloaded");
  expect(describeComposerError("request timed out")?.title).toContain("respond in time");
  expect(describeComposerError("500 Internal Server Error")?.title).toContain("server error");
  expect(describeComposerError("404 model_not_found")?.title).toContain("unavailable");
  expect(describeComposerError("maximum context length exceeded")?.title).toContain(
    "context limit",
  );
});
