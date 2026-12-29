import { defineConfig } from "@playwright/test";
import base from "../../../../apps/desktop/playwright.config";

export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: ["r3-streaming.spec.ts"],
  retries: 0,
  workers: 1,
});
