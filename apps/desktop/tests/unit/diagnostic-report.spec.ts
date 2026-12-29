import { expect, test } from "@playwright/test";
import { validateDiagnosticReport } from "../../electron/platform/diagnostic-report";

test("report save rejects invalid and oversized payloads before opening a dialog", () => {
  expect(() => validateDiagnosticReport({ operations: [] })).toThrow(/JSON text/);
  expect(() => validateDiagnosticReport('{"version":2,"operations":[]}')).toThrow(/Invalid/);
  expect(() => validateDiagnosticReport("x".repeat(8 * 1024 * 1024 + 1))).toThrow(/8 MiB/);
  expect(validateDiagnosticReport('{"version":1,"operations":[]}')).toBe(
    '{"version":1,"operations":[]}',
  );
});
