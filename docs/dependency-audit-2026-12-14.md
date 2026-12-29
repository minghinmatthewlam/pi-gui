# Dependency audit — 2026-12-14

Command: `pnpm audit --prod --json`.

## Result

| Severity  |  Count |
| --------- | -----: |
| critical  |      0 |
| high      |     30 |
| moderate  |     34 |
| low       |      5 |
| info      |      0 |
| **total** | **61** |

No critical advisory. High advisories are concentrated in transitive packages:

| Package       | High advisories | First patched           | Decision                                                                                                      |
| ------------- | --------------: | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `fast-uri`    |               7 | 3.1.4+                  | Patch-level update is acceptable once the dependency tree is refreshed; keep override, re-run packaged smoke. |
| `undici`      |               7 | 8.9.0 / 8.10.2 / 8.12.2 | Major line jump; blocked until a dedicated upgrade PR with packaged smoke.                                    |
| `sharp`       |               3 | 0.35.x                  | Major upgrade; native build + packaged smoke required.                                                        |
| `js-yaml`     |               3 | 4.3.x                   | Major upgrade; deferred with the YAML consumers in the same PR.                                               |
| `basic-ftp`   |               2 | 5.3.1 / 6.2.1           | Major upgrade; not used in the desktop runtime path, review separately.                                       |
| `extract-zip` |               2 | none                    | No fix published; documented exception, re-check at the next audit.                                           |
| `zod`         |               1 | 4.6.6                   | Major upgrade; deferred with schema migrations.                                                               |
| `ip-address`  |               1 | 10.3.1                  | Major upgrade; deferred with the network dependency PR.                                                       |

## Exceptions

The following exceptions are accepted until **2027-01-15**:

- `extract-zip` — no patched release exists. It is a transitive build/package dependency, not an
  agent-runtime input. Do not add new direct uses; re-check the advisory on the next audit.
- `undici`, `sharp`, `js-yaml`, `basic-ftp`, `zod`, `ip-address` — updates cross a major version
  boundary. Each requires its own PR, full `pnpm check`, packaged smoke and terminal smoke.
  Do not bundle these upgrades with feature work.

## Follow-up

1. Refresh `fast-uri` within the patch line and re-run `pnpm test:release-helpers` plus packaged
   smoke.
2. Schedule major upgrades separately; after each, re-run `pnpm audit --prod`.
3. Replace this document, do not append another audit copy: keep one current table and a short
   history note.
