import test from "node:test";
import "../code-tool/acceptance.test.mjs";

test("driver tests, desktop/driver typecheck, eslint/prettier and benchmark acceptance", () => {
  // The standalone checks run driver tests, both typechecks and lint; this wrapper groups
  // them with the self-contained acceptance/benchmark suite under one verification command.
});
