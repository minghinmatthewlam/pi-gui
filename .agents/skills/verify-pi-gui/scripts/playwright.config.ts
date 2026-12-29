import { defineConfig } from "@playwright/test";
import base from "../../../../apps/desktop/playwright.config";
export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: [
    "proof.spec.ts",
    "conversation.spec.ts",
    "maintenance.spec.ts",
    "kill.spec.ts",
    "compaction-measure.spec.ts",
    "review-flicker.spec.ts",
  ],
  retries: 0,
});
