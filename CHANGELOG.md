# Changelog

## 1.1.0 — 2026-12-17
- Added: TypeScript declarations (`src/index.d.ts`, wired via `types`/`exports`).
- Added: custom invariants — `check(before, after)` or `invariants.custom`; new `stats.customViolations`.
- Added: `schemas: [...]` to generate saves from several old versions in rotation.
- Added: CLI `--samples <file.json>` (replay real saves) and `--out <file.json>` (write minimized failures).
- Tests: 22 -> 29.
- Not published to npm yet; 1.0.0 was never released, so 1.1.0 is the first release if published.

## 1.0.0
- Initial release.
