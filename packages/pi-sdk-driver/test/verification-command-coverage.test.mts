import assert from "node:assert/strict";
import test from "node:test";
import { checkCommand, isVerificationCommand } from "../dist/verification-command.js";

await test("common test and build commands count as standalone verification", () => {
  for (const command of [
    "go test ./...",
    "go build ./cmd/app",
    "go vet ./...",
    "cargo fmt --check",
    "cargo clippy -- -D warnings",
    "tsc --noEmit",
    "npx tsc -p tsconfig.json --noEmit",
    "eslint .",
    "npx prettier --check .",
    "mypy src",
    "ruff check .",
    "swift test",
    "flutter test",
    "deno test -A",
    "gradle test",
    "mvn verify",
    "pytest -q",
    "dotnet test",
    "git diff --check",
    "pnpm test",
  ]) {
    assert.equal(isVerificationCommand(command), true, command);
  }
});

await test("runs that rewrite files are not evidence and chaining is still refused", () => {
  for (const command of [
    "eslint --fix .",
    "prettier --write .",
    "cargo fmt",
    "ruff check --fix .",
    "tsc --noEmit && rm -rf dist",
    "go run ./cmd/app",
    "npm install",
    "make test",
    "go test ./... --help",
  ]) {
    assert.equal(isVerificationCommand(command), false, command);
  }
  assert.equal(checkCommand("eslint --fix .", "it fixes style"), false);
  assert.equal(checkCommand("go test ./..."), true);
});
