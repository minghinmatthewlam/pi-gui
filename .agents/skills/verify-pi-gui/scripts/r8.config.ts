import { defineConfig } from "@playwright/test";
import base from "../../../../apps/desktop/playwright.config";

export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: ["r8-lifecycle-audit.spec.ts"],
  retries: 0,
  workers: 1,
});
