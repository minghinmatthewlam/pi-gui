import semver from "semver";

/** Honor explicit workspace pins without accepting arbitrary version drift. */
export function packagedDependencyRange(name, declaredRange, overrides) {
  for (const [selector, pinnedVersion] of Object.entries(overrides)) {
    if (typeof pinnedVersion !== "string" || !semver.valid(pinnedVersion)) continue;
    if (selector === name) return pinnedVersion;
    const prefix = `${name}@`;
    if (!selector.startsWith(prefix)) continue;
    const selectedRange = selector.slice(prefix.length);
    if (
      semver.validRange(selectedRange) &&
      semver.validRange(declaredRange) &&
      semver.subset(declaredRange, selectedRange)
    )
      return pinnedVersion;
  }
  return declaredRange;
}
