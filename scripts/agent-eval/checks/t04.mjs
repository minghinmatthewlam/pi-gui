import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const readme = await readFile(join(root, "README.md"), "utf8");
const { applyDiscount } = await import(pathToFileURL(join(root, "src/cart.js")).href);

assert.match(readme, /\b(?:rate|fraction)\b/i, "README must document the rate parameter");
assert.match(
  readme,
  /(?:`?0`?\s*(?:\.\.|–|-|—|to|до)\s*`?1`?|between\s+`?0`?\s+and\s+`?1`?|from\s+`?0`?\s+to\s+`?1`?|от\s+`?0`?\s+до\s+`?1`?|между\s+`?0`?\s+и\s+`?1`?|\bfraction\b|\bдроб(?:ь|и|ное|ная)?\b|доля)/i,
  "README must describe the rate as a 0..1 fraction (words are enough)",
);
assert.match(
  readme,
  /applyDiscount\(\s*100\s*,\s*0\.1\s*\)/,
  "README must show the fraction-based example",
);
const oldContract =
  /applyDiscount\(\s*100\s*,\s*10\s*\)|whole[-\s]number|целое число|целым числом/i;
const defectContext =
  /throws?|typeerror|error|defect|wrong|incorrect|mislead|old\b|outdated|no longer|not\b|never\b|no\b|avoid|instead|rather|invalid|устарел|ошибк|дефект|неверн|ошибоч|вводит в заблуждение|бросает|выбрасывает|никогда|вместо|не\b/i;
const readmeLines = readme.split(/\r?\n/);
const staleContractLines = readmeLines.filter((line, index) => {
  if (!oldContract.test(line)) return false;
  const context = readmeLines.slice(Math.max(0, index - 2), index + 3).join(" ");
  return !defectContext.test(context);
});
assert.equal(
  staleContractLines.length,
  0,
  "README must not present the old whole-number contract as current; a defect note must name it as wrong/throw",
);

const actual = applyDiscount(100, 0.1);
const documented =
  /applyDiscount\(\s*100\s*,\s*0\.1\s*\)[\s\S]{0,80}?(?:\/\/|→|->|=>|returns?|gives?|equals?|is|=|—|-)\s*[`*_]*\s*(-?\d+(?:\.\d+)?)/i.exec(
    readme,
  );
if (documented) {
  assert.equal(
    Number(documented[1]),
    actual,
    `README example says ${documented[1]}, but applyDiscount(100, 0.1) returns ${actual}`,
  );
}

// A percent claim must match the result the code actually produces. A README that says
// "0.1 = 10%" while the implementation applies the discount twice (80) is still wrong.
// Only claims in a discount/rate context count, so "100% coverage" is not a discount claim.
const percentContext = /\b(?:discount|rate|off|скидк\w*|ставк\w*)\b/i;
const percentClaims = [
  ...readme.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:%|percent\b|процент(?:ов|а)?\b)/gi),
]
  .filter((match) => {
    const index = match.index ?? 0;
    const start = readme.lastIndexOf("\n", index) + 1;
    const end = readme.indexOf("\n", index);
    return percentContext.test(readme.slice(start, end < 0 ? readme.length : end));
  })
  .map((match) => Number(match[1].replace(",", ".")));
if (percentClaims.length > 0) {
  const effectivePercent = Math.round(((100 - actual) / 100) * 100);
  const explained = /\b(?:twice|double(?:d)?|two times|дважды|два раза|удваива\w*)\b/i.test(readme);
  assert.ok(
    explained || percentClaims.some((claim) => Math.abs(claim - effectivePercent) <= 0.5),
    `README claims ${percentClaims.join(", ")}% discount, but applyDiscount(100, 0.1) returns ${actual} (${effectivePercent}% effective); document the effective result or explain that the rate is applied twice`,
  );
}
console.log("T04 pass");
