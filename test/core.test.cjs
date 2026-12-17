'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/index.cjs');
const { createRng, generateSave, applyDeclarative, runMigrations, checkInvariants,
  minimizeFailingCase, fuzzMigrations, checksum, stableStringify, inventoryTotal } = lib;

const schema = { version: 1, fields: {
  gold: { type: 'currency' }, bag: { type: 'inventory', items: ['sword', 'potion'] },
  name: { type: 'string' }, level: { type: 'int', min: 1, max: 99 },
  cls: { type: 'enum', values: ['warrior', 'mage'] }, guild: { type: 'string', required: false },
} };

test('rng is deterministic per seed', () => {
  const a = createRng(42), b = createRng(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(createRng(1)(), createRng(2)());
});
test('string seeds work', () => assert.equal(createRng('boss')(), createRng('boss')()));
test('generateSave sets version and produces varied saves', () => {
  const rng = createRng(7);
  const saves = Array.from({ length: 50 }, () => generateSave(schema, rng));
  assert.ok(saves.every((s) => s.version === 1));
  assert.ok(new Set(saves.map(stableStringify)).size > 40);
});
test('generator produces corruption: missing fields, wrong types, negatives', () => {
  const rng = createRng(3);
  const saves = Array.from({ length: 500 }, () => generateSave(schema, rng));
  assert.ok(saves.some((s) => !('gold' in s)), 'missing field');
  assert.ok(saves.some((s) => typeof s.gold !== 'number'), 'corrupted type');
  assert.ok(saves.some((s) => typeof s.gold === 'number' && s.gold < 0), 'negative currency');
  assert.ok(saves.some((s) => Array.isArray(s.bag) && s.bag.length >= 100), 'huge inventory');
});
test('stableStringify ignores key order; checksum follows', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  assert.equal(checksum({ a: 1, b: 2 }), checksum({ b: 2, a: 1 }));
  assert.notEqual(checksum({ a: 1 }), checksum({ a: 2 }));
});
test('declarative: rename, defaults, drop, transforms, toVersion', () => {
  const out = applyDeclarative({ version: 1, gold: -50, temp: 1 }, {
    toVersion: 2, rename: { gold: 'coins' }, drop: ['temp'],
    defaults: { gems: 0, coins: 0 }, transforms: { coins: 'clampNonNegative' } });
  assert.deepEqual(out, { version: 2, coins: 0, gems: 0 });
});
test('declarative: nested move and unknown transform error', () => {
  assert.deepEqual(applyDeclarative({ stats: { hp: 5 } }, { move: { 'stats.hp': 'health' } }),
    { stats: {}, health: 5 });
  assert.throws(() => applyDeclarative({ a: 1 }, { transforms: { a: 'nope' } }), /Unknown transform/);
});
test('runMigrations applies only matching versions, in order, without mutating input', () => {
  const input = { version: 1, gold: 10 };
  const out = runMigrations(input, [
    { from: 1, to: 2, migrate: (s) => ({ ...s, version: 2, coins: s.gold }) },
    { from: 2, to: 3, migrate: (s) => ({ ...s, version: 3 }) },
    { from: 9, to: 10, migrate: () => { throw new Error('must not run'); } },
  ]);
  assert.equal(out.version, 3);
  assert.deepEqual(input, { version: 1, gold: 10 });
});
test('runMigrations accepts a version map and a bare function', () => {
  assert.equal(runMigrations({ version: 1 }, { 1: (s) => ({ ...s, version: 2 }) }).version, 2);
  assert.equal(runMigrations({ version: 1 }, (s) => ({ ...s, version: 2 })).version, 2);
});
test('migration returning undefined is an error', () => {
  assert.throws(() => runMigrations({ version: 1 }, () => undefined), /returned undefined/);
});
test('invariants: currency gain and loss are caught, declared loss is allowed', () => {
  const opts = { currencyFields: ['coins'] };
  assert.equal(checkInvariants({ coins: 10 }, { coins: 10 }, opts).length, 0);
  assert.equal(checkInvariants({ coins: 10 }, { coins: 110 }, opts)[0].kind, 'currency-gain');
  assert.equal(checkInvariants({ coins: 10 }, { coins: 5 }, opts)[0].kind, 'currency-loss');
  assert.equal(checkInvariants({ coins: 10 }, { coins: 5 },
    { ...opts, declared: { coins: { maxLoss: 5 } } }).length, 0);
});
test('invariants: negative / NaN currency and wrong version', () => {
  const kinds = checkInvariants({}, { version: 1, coins: -5 },
    { currencyFields: ['coins'], targetVersion: 2 }).map((v) => v.kind);
  assert.ok(kinds.includes('negative-currency') && kinds.includes('version'));
  assert.equal(checkInvariants({}, { coins: NaN }, { currencyFields: ['coins'] })[0].kind, 'currency-not-finite');
});
test('invariants: item loss, gain, and unique-id duplication', () => {
  const opts = { inventoryFields: ['bag'] };
  assert.equal(inventoryTotal([{ id: 'a', qty: 3 }, 'b']), 4);
  assert.ok(checkInvariants({ bag: ['a', 'b'] }, { bag: ['a'] }, opts).some((v) => v.kind === 'item-loss'));
  assert.ok(checkInvariants({ bag: ['a'] }, { bag: ['a', 'a'] }, opts).some((v) => v.kind === 'item-duplication'));
  assert.equal(checkInvariants({ bag: ['a', 'a'] }, { bag: ['a', 'a'] }, opts).length, 0);
});
test('minimize shrinks a failing save to the essential field', () => {
  const minimal = minimizeFailingCase(
    { version: 1, gold: -5000, name: 'a very long name here', bag: [1, 2, 3, 4, 5], junk: true },
    (s) => typeof s.gold === 'number' && s.gold < 0);
  assert.deepEqual(Object.keys(minimal).sort(), ['gold', 'version']);
  assert.ok(minimal.gold < 0 && minimal.gold >= -1);
});
const good = (s) => ({ version: 2, coins: Number.isFinite(s.gold) ? Math.max(0, Math.trunc(s.gold)) : 0,
  bag: Array.isArray(s.bag) ? s.bag.filter((i) => i && typeof i === 'object' ? i.qty > 0 : typeof i === 'string') : [] });
const goodOpts = { schema, migrations: [{ from: 1, to: 2, migrate: good }],
  invariants: { currencyFields: ['gold'], rename: { gold: 'coins' }, inventoryFields: ['bag'],
    targetVersion: 2, declared: { gold: { maxLoss: 1e18 }, bag: { maxLoss: 1e18 } } } };
test('fuzz: a careful migration survives 2000 corrupted saves', () => {
  const r = fuzzMigrations({ ...goodOpts, iterations: 2000, seed: 11 });
  assert.equal(r.ok, true, JSON.stringify(r.failures[0]));
  assert.equal(r.minimalFailingCase, null);
});
test('fuzz: crash is caught with a minimal case', () => {
  const r = fuzzMigrations({ schema, iterations: 200, seed: 5,
    migrations: [{ from: 1, to: 2, migrate: (s) => ({ version: 2, coins: s.bag.length }) }] }); // bag may be missing/corrupt
  assert.equal(r.ok, false);
  assert.ok(r.failures.some((f) => f.kind === 'crash'));
  assert.ok(r.minimalFailingCase && typeof r.minimalFailingCase === 'object');
});
test('fuzz: duplication bug is caught as invariant violation', () => {
  const r = fuzzMigrations({ schema, iterations: 200, seed: 5,
    migrations: (s) => ({ version: 2, coins: (s.gold || 0) * 2, bag: [] }),
    invariants: { currencyFields: ['gold'], rename: { gold: 'coins' },
      declared: { gold: { maxLoss: 1e18 } } } });
  assert.ok(r.failures.some((f) => f.kind === 'invariant'));
});
test('fuzz: non-idempotent migration is caught', () => {
  const r = fuzzMigrations({ schema: { version: 1, fields: {} }, iterations: 5,
    migrations: (s) => ({ version: 2, runs: (s.runs || 0) + 1 }) });
  assert.ok(r.failures.some((f) => f.kind === 'not-idempotent'));
});
test('fuzz: declarative migration end-to-end', () => {
  const r = fuzzMigrations({ schema, iterations: 500, seed: 9,
    migrations: { toVersion: 2, rename: { gold: 'coins' },
      transforms: { coins: 'clampNonNegative' }, defaults: { gems: 0, coins: 0 } },
    invariants: { currencyFields: ['gold'], rename: { gold: 'coins' }, targetVersion: 2,
      declared: { gold: { maxLoss: 1e18 } } } });
  assert.equal(r.ok, true, JSON.stringify(r.failures[0]));
});
test('fuzz: same seed reproduces the same first failure', () => {
  const cfg = { schema, iterations: 100, seed: 77, migrations: (s) => ({ version: 2, x: s.name.length }) };
  assert.deepEqual(fuzzMigrations(cfg).failures[0].input, fuzzMigrations(cfg).failures[0].input);
});
test('fuzz: fixed samples mode', () => {
  const r = fuzzMigrations({ samples: [{ version: 1, gold: 5 }], iterations: 3,
    migrations: (s) => ({ version: 2, coins: s.coins ?? s.gold }),
    invariants: { currencyFields: ['gold'], rename: { gold: 'coins' }, targetVersion: 2 } });
  assert.equal(r.ok, true);
});
test('ESM entry exposes the same API', async () => {
  const esm = await import('../src/index.mjs');
  assert.equal(typeof esm.fuzzMigrations, 'function');
  assert.equal(esm.default.checksum, checksum);
});
