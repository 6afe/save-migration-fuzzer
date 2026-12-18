# save-migration-fuzzer

**Fuzz your game save migrations before your players do.**

Every live game eventually ships a save-format change: `gold` becomes `coins`, the
inventory gains stacking, a new version field appears. The migration runs once, on
real player data, and a bug there means lost currency, duplicated items, or a save
that crashes on load — for everyone, at once.

This tool generates **thousands of hostile old saves** — missing fields, corrupted
types (`"coins": "lots"`), negative currency, `MAX_SAFE_INTEGER` balances, empty and
unicode strings, unknown enum values, inventories with 1,000 duplicated items — runs
your migration chain on each one, and verifies invariants:

- **No crash**, whatever the old save contains
- **No currency/item loss or gain** beyond what you explicitly declare (duplication bugs included)
- **No unique-item duplication** (one sword in, two swords out)
- **Target version reached**, currency finite and non-negative
- **Idempotence** — running the migration chain on its own output changes
  nothing (checked via a canonical checksum), so an unguarded migration that
  re-runs can't double-grant a bonus; version-guarded steps must actually skip

When something fails you get a **minimized failing save** — greedily shrunk to the
smallest input that still triggers the same failure — plus the seed that reproduces it.

Zero dependencies. Node ≥ 18. ESM + CJS. CLI included.

## Quick start

```bash
npx save-migration-fuzzer demo          # watch it catch a buggy migration
npx save-migration-fuzzer fuzz ./migration.mjs --iterations 10000 --seed 42
```

A migration module exports a schema, your migrations, and your invariants:

```js
// migration.mjs
export const schema = {
  version: 1,
  fields: {
    gold:  { type: 'currency' },
    gems:  { type: 'currency' },
    bag:   { type: 'inventory', items: ['sword', 'shield', 'potion'] },
    level: { type: 'int', min: 1, max: 99 },
    name:  { type: 'string' },
    class: { type: 'enum', values: ['warrior', 'mage'] },
    guild: { type: 'string', required: false },
  },
};

export const migrations = [
  { from: 1, to: 2, migrate: (save) => { /* your real migration */ } },
  { from: 2, to: 3, migrate: (save) => { /* next one */ } },
];

export const invariants = {
  currencyFields: ['gold', 'gems'],
  rename: { gold: 'coins' },          // where a field went in the new format
  inventoryFields: ['bag'],
  targetVersion: 3,
  // Sanitizing corrupted/negative values is declared loss. Gaining never is.
  declared: { gold: { maxLoss: Number.MAX_SAFE_INTEGER }, bag: { maxLoss: Number.MAX_SAFE_INTEGER } },
};
```

Exit code is `0` when every generated save survives, `1` on failures — drop it in CI.
`--json` gives a machine-readable report.

## Library API

```js
import { fuzzMigrations } from 'save-migration-fuzzer';
// or: const { fuzzMigrations } = require('save-migration-fuzzer');

const result = fuzzMigrations({ schema, migrations, invariants, iterations: 5000, seed: 1 });
if (!result.ok) {
  console.log(result.failures[0].kind, result.failures[0].message);
  console.log('minimal repro:', result.minimalFailingCase);
}
```

Also exported: `generateSave`, `runMigrations`, `checkInvariants`,
`minimizeFailingCase`, `applyDeclarative`, `checksum`, `stableStringify`, `createRng`.

### Game-specific checks, several old versions, regression saves

```js
fuzzMigrations({
  schemas: [schemaV1, schemaV2],        // generate saves from every old version
  migrations, invariants,
  // Anything the built-in invariants can't know: return a message (or array) to fail.
  check: (before, after) => after.level > 99 && 'level above cap',
  // also accepted: invariants: { custom: [fnA, fnB] }
});
```

CLI: `--samples saves.json` replays a JSON array of real/old saves (exit 1 on any failure),
and `--out repro.json` writes every minimized failing save so you can commit it as a regression suite.
TypeScript types ship in the package (`src/index.d.ts`).

### Declarative migrations

No code needed for the common cases — renames, nested moves, drops, defaults, and
named transforms (`clampNonNegative`, `toInt`, `ensureArray`, `dedupe`, …):

```js
fuzzMigrations({
  schema,
  migrations: {
    toVersion: 2,
    rename: { gold: 'coins' },
    move: { 'stats.hp': 'health' },
    drop: ['tempFlag'],
    defaults: { gems: 0, coins: 0 },
    transforms: { coins: 'clampNonNegative' },
  },
  invariants,
});
```

Migrations may also be a bare function or a version map (`{ 1: fn, 2: fn }`).

## Engine notes

The fuzzer works on plain JS objects, so it fits wherever saves are JSON-shaped:

- **Roblox DataStore** — export a player's stored table as JSON, describe it as a
  schema, and fuzz the Luau migration logic re-implemented (or generated) in JS
  before shipping it. Watch for the classic: granting a login bonus inside the
  migration, which idempotence checking catches immediately.
- **Unity PlayerPrefs / JSON save files** — PlayerPrefs values come back as
  defaults when keys are missing and as wrong types after refactors; model each
  key as a schema field and fuzz the loader/migrator.
- **Godot** — `ConfigFile`/JSON saves have the same failure modes: missing
  sections, stringified numbers, arrays that became dictionaries. Describe the
  old format, fuzz the upgrade path.

## Honest scope

- It fuzzes the migration **logic** you give it, in Node. It does not run your
  engine, your DataStore, or your cloud save backend, and it can't know your
  game's economy rules — you declare what loss/gain is legitimate.
- Generation is schema-guided random fuzzing, not coverage-guided; it is very
  good at corruption/edge cases, weaker at deep stateful logic.
- Invariants cover currency, inventory totals/duplication, version, finiteness,
  and idempotence. Anything else (quest flags, unlock graphs) you assert inside
  your own migration or by post-checking `result.failures`.

## License

MIT
