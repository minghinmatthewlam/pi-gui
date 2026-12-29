import { defineConfig } from "@playwright/test";
import base from "../../../../apps/desktop/playwright.config";

export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: ["tests8-14.spec.ts"],
  retries: 0,
  workers: 1,
});
