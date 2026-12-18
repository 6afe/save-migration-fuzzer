#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fuzzMigrations } = require('../src/core.cjs');

const HELP = `save-migration-fuzzer — fuzz game save migrations before your players do

Usage:
  save-migration-fuzzer fuzz <migration-module> [--iterations N] [--seed S] [--json]
                                     [--samples saves.json] [--out repro.json]
  save-migration-fuzzer demo [--iterations N] [--seed S] [--json]
  save-migration-fuzzer --help

The migration module (ESM or CJS) exports:
  export const schema = { version: 1, fields: { coins: { type: 'currency' }, bag: { type: 'inventory' } } };
  export const migrations = [ { from: 1, to: 2, migrate: (save) => ({ ...save, version: 2 }) } ];
  export const invariants = { currencyFields: ['coins'], inventoryFields: ['bag'], targetVersion: 2 };
(or a default export with those keys; migrations may also be a declarative mapping)

--samples replays a JSON array of real/old saves instead of generating them (regression suite).
--out writes every minimized failing save to a JSON array, ready to feed back via --samples.

Exit code: 0 = all saves survived, 1 = failures found, 2 = usage/load error.`;

function parseArgs(argv) {
  const opts = { iterations: 1000, seed: 1, json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--iterations' || a === '-n') opts.iterations = Number(argv[++i]);
    else if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a === '--samples') opts.samples = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('--samples=')) opts.samples = a.slice(10);
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a.startsWith('--iterations=')) opts.iterations = Number(a.split('=')[1]);
    else if (a.startsWith('--seed=')) opts.seed = Number(a.split('=')[1]);
    else positional.push(a);
  }
  return { opts, positional };
}

const demoSchema = {
  version: 1,
  fields: {
    gold: { type: 'currency' },
    gems: { type: 'currency' },
    bag: { type: 'inventory', items: ['sword', 'shield', 'potion', 'gem'] },
    level: { type: 'int', min: 1, max: 99 },
    name: { type: 'string' },
  },
};
const demoInvariants = {
  currencyFields: ['gold', 'gems'], rename: { gold: 'coins' },
  inventoryFields: ['bag'], targetVersion: 2,
  declared: { gold: { maxLoss: Number.MAX_SAFE_INTEGER, maxGain: Number.MAX_SAFE_INTEGER },
              gems: { maxLoss: Number.MAX_SAFE_INTEGER, maxGain: Number.MAX_SAFE_INTEGER } },
};
// A careful migration: sanitize corrupted values instead of trusting them.
const goodMigration = (save) => {
  const num = (v) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
  const bag = Array.isArray(save.bag) ? save.bag : [];
  const { gold, ...rest } = save;
  return { ...rest, version: 2, coins: num(gold), gems: num(save.gems),
    bag: bag.filter((i) => i && typeof i === 'object' ? Number.isFinite(i.qty) && i.qty > 0 : typeof i === 'string'),
    level: Math.min(99, Math.max(1, num(save.level) || 1)),
    name: typeof save.name === 'string' ? save.name : 'player' };
};
// The classic bug: grants a "welcome bonus" every run and doubles the bag on re-migration.
const buggyMigration = (save) => ({
  ...save, version: 2, coins: (save.gold || 0) + 100, gems: save.gems || 0,
  bag: [...(Array.isArray(save.bag) ? save.bag : []), ...(Array.isArray(save.bag) ? save.bag : [])],
});

function report(result, opts, label) {
  if (opts.json) { console.log(JSON.stringify({ label, ...result }, null, 2)); return; }
  console.log(`${label}: ${result.iterations} saves, seed ${result.seed}, ${result.stats.durationMs}ms`);
  if (result.ok) { console.log('  ✓ no crashes, no loss/duplication, idempotent'); return; }
  console.log(`  ✗ ${result.failures.length} failure(s): ${result.stats.crashes} crash, ` +
    `${result.stats.invariantViolations} invariant, ${result.stats.notIdempotent} not-idempotent`);
  for (const f of result.failures.slice(0, 3)) {
    console.log(`  [${f.kind}] iteration ${f.iteration}: ${f.message}`);
    console.log(`    minimal failing save: ${JSON.stringify(f.minimal)}`);
  }
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(HELP); return 0; }
  if (!Number.isFinite(opts.iterations) || opts.iterations < 1) { console.error('Invalid --iterations'); return 2; }

  if (cmd === 'demo') {
    const good = fuzzMigrations({ schema: demoSchema, migrations: [{ from: 1, to: 2, migrate: goodMigration }],
      invariants: { ...demoInvariants, declared: { ...demoInvariants.declared, bag: { maxLoss: Number.MAX_SAFE_INTEGER } } },
      iterations: opts.iterations, seed: opts.seed });
    // The buggy one is judged strictly: no declared loss/gain at all.
    const buggy = fuzzMigrations({ schema: demoSchema, migrations: [{ from: 1, to: 2, migrate: buggyMigration }],
      invariants: { currencyFields: ['gold'], rename: { gold: 'coins' }, inventoryFields: ['bag'], targetVersion: 2,
        declared: { gold: { maxLoss: Number.MAX_SAFE_INTEGER } } },
      iterations: opts.iterations, seed: opts.seed });
    if (opts.json) console.log(JSON.stringify({ good, buggy }, null, 2));
    else {
      report(good, opts, 'demo: careful migration');
      report(buggy, opts, 'demo: buggy migration (bonus + duplicated bag — should be caught)');
    }
    return good.ok && !buggy.ok ? 0 : 1;
  }

  if (cmd === 'fuzz') {
    const target = positional[1];
    if (!target) { console.error('Usage: save-migration-fuzzer fuzz <migration-module>'); return 2; }
    let mod;
    try { mod = await import(pathToFileURL(path.resolve(target)).href); }
    catch (err) { console.error(`Could not load ${target}: ${err.message}`); return 2; }
    const config = { ...(mod.default || {}), ...mod };
    if (!config.migrations) { console.error('Module must export `migrations` (and usually `schema` + `invariants`)'); return 2; }
    const run = { ...config, iterations: opts.iterations, seed: opts.seed };
    if (opts.samples) {
      try {
        const samples = JSON.parse(fs.readFileSync(path.resolve(opts.samples), 'utf8'));
        if (!Array.isArray(samples) || !samples.length) throw new Error('expected a non-empty JSON array of saves');
        run.samples = samples;
        if (!process.argv.some((a) => a === '--iterations' || a === '-n' || a.startsWith('--iterations='))) run.iterations = samples.length;
      } catch (err) { console.error(`Could not read --samples ${opts.samples}: ${err.message}`); return 2; }
    }
    const result = fuzzMigrations(run);
    if (opts.out) {
      try { fs.writeFileSync(path.resolve(opts.out), JSON.stringify(result.failures.map((f) => f.minimal), null, 2) + '\n'); }
      catch (err) { console.error(`Could not write --out ${opts.out}: ${err.message}`); return 2; }
    }
    report(result, opts, `fuzz ${target}`);
    return result.ok ? 0 : 1;
  }

  console.error(`Unknown command "${cmd}"\n\n${HELP}`);
  return 2;
}

main().then((code) => { process.exitCode = code; },
  (err) => { console.error(err); process.exitCode = 2; });
