'use strict';
/**
 * save-migration-fuzzer — fuzz game save migrations before your players do.
 * Zero dependencies. Core is plain CommonJS; the ESM entry re-exports it.
 */

const EDGE_NUMBERS = [0, -0, 1, -1, 2, 99, 100, 999999, 2147483647, -2147483648,
  Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, 0.5, -0.5, 1e15, NaN, Infinity, -Infinity];
const EDGE_STRINGS = ['', ' ', '0', '-1', 'null', 'undefined', 'NaN', 'true',
  'a'.repeat(256), '🎮⚔️', 'ünïcödé', '__proto__', 'constructor', '\n\t', '1e999'];
const CORRUPT = [null, true, false, [], {}, 'corrupted', 3.14, -999];

/** Deterministic PRNG (mulberry32). Same seed => same saves, everywhere. */
function createRng(seed = 1) {
  let a = (typeof seed === 'string' ? hashString(seed) : seed >>> 0) || 1;
  return function rng() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < String(str).length; i++) { h ^= String(str).charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, (k, val) =>
  typeof val === 'number' && !Number.isFinite(val) ? { __nonFinite: String(val) } : val),
  (k, val) => (val && val.__nonFinite ? Number(val.__nonFinite) : val)));

/** JSON stringify with recursively sorted keys — stable across key order. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return JSON.stringify(String(value));
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}
/** FNV-1a checksum of the canonical form. Detects silent mutation/duplication. */
function checksum(save) {
  const s = stableStringify(save);
  let h1 = 2166136261, h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 16777619);
    h2 = (Math.imul(h2, 33) ^ s.charCodeAt(i)) | 0;
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function genValue(spec, rng, opts) {
  const edgeP = opts.edgeProbability ?? 0.35;
  const corruptP = opts.corruptProbability ?? 0.12;
  if (rng() < corruptP) return clone(pick(rng, CORRUPT));
  const type = spec.type || 'int';
  switch (type) {
    case 'currency': case 'int': case 'integer': {
      if (rng() < edgeP) return pick(rng, EDGE_NUMBERS.filter(Number.isInteger));
      const min = spec.min ?? 0, max = spec.max ?? 100000;
      return Math.floor(min + rng() * (max - min + 1));
    }
    case 'number': case 'float':
      return rng() < edgeP ? pick(rng, EDGE_NUMBERS) : Math.round(rng() * (spec.max ?? 1000) * 100) / 100;
    case 'string': case 'text':
      return rng() < edgeP ? pick(rng, EDGE_STRINGS) : (spec.example || 'player') + '_' + Math.floor(rng() * 1e6);
    case 'bool': case 'boolean': return rng() < 0.5;
    case 'enum': {
      const values = spec.values || [];
      return rng() < edgeP ? pick(rng, [...values, '', null, '__unknown__', 0]) : pick(rng, values);
    }
    case 'inventory': case 'items': {
      const pool = spec.items || ['sword', 'shield', 'potion', 'gem', 'key'];
      const huge = rng() < (opts.hugeProbability ?? 0.03);
      const n = huge ? (opts.hugeSize ?? 1000) : Math.floor(rng() * (spec.maxItems ?? 12));
      const out = [];
      for (let i = 0; i < n; i++) {
        const id = pick(rng, pool); // duplicates happen on purpose
        out.push(spec.stacked || rng() < 0.5
          ? { id, qty: rng() < edgeP ? pick(rng, [0, -1, 1, 999, 2147483647]) : 1 + Math.floor(rng() * 20) }
          : id);
      }
      return out;
    }
    case 'array': {
      const n = Math.floor(rng() * (spec.maxItems ?? 8));
      return Array.from({ length: n }, () => genValue(spec.of || { type: 'int' }, rng, opts));
    }
    case 'object': return generateSave({ fields: spec.fields || {} }, rng, opts);
    default: return null;
  }
}

/**
 * Generate one old save from a schema:
 *   { version: 1, fields: { coins: {type:'currency'}, name:{type:'string'},
 *     bag: {type:'inventory', items:['sword','potion']},
 *     level: {type:'int', min:1, max:99}, guild: {type:'string', required:false} } }
 * Fields are randomly omitted (missing-field corruption), given edge values,
 * or given values of the wrong type entirely.
 */
function generateSave(schema, rng = createRng(1), opts = {}) {
  const save = {};
  if (schema.version !== undefined) save.version = schema.version;
  for (const [name, spec] of Object.entries(schema.fields || {})) {
    const missingP = spec.required === false ? 0.4 : (opts.missingProbability ?? 0.08);
    if (rng() < missingP) continue;
    save[name] = genValue(spec || {}, rng, opts);
  }
  if (rng() < (opts.extraFieldProbability ?? 0.1)) save.__legacy_junk = pick(rng, CORRUPT);
  return save;
}

const TRANSFORMS = {
  clampNonNegative: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0),
  toInt: (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0),
  toNumber: (v) => (Number.isFinite(Number(v)) ? Number(v) : 0),
  toString: (v) => (v == null ? '' : String(v)),
  toBool: (v) => Boolean(v),
  uppercase: (v) => String(v ?? '').toUpperCase(),
  lowercase: (v) => String(v ?? '').toLowerCase(),
  ensureArray: (v) => (Array.isArray(v) ? v : v == null ? [] : [v]),
  dedupe: (v) => (Array.isArray(v) ? [...new Map(v.map((x) => [stableStringify(x), x])).values()] : v),
};
function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setPath(obj, path, val) {
  const parts = path.split('.'); let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { if (typeof o[parts[i]] !== 'object' || o[parts[i]] == null) o[parts[i]] = {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = val;
}
function deletePath(obj, path) {
  const parts = path.split('.'); let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { if (o == null) return; o = o[parts[i]]; }
  if (o) delete o[parts[parts.length - 1]];
}

/**
 * Apply a declarative migration (no code needed):
 *   { toVersion: 2, rename: {gold:'coins'}, move: {'stats.hp':'health'},
 *     drop: ['tempFlag'], defaults: {gems: 0},
 *     transforms: { coins: 'clampNonNegative' } }  // or a function
 */
function applyDeclarative(save, mapping = {}) {
  const out = clone(save) || {};
  for (const [from, to] of Object.entries({ ...(mapping.rename || {}), ...(mapping.move || {}) })) {
    const v = getPath(out, from);
    if (v !== undefined) { setPath(out, to, v); deletePath(out, from); }
  }
  for (const path of mapping.drop || []) deletePath(out, path);
  for (const [path, val] of Object.entries(mapping.defaults || {})) {
    if (getPath(out, path) === undefined) setPath(out, path, clone(val));
  }
  for (const [path, t] of Object.entries(mapping.transforms || {})) {
    const fn = typeof t === 'function' ? t : TRANSFORMS[t];
    if (!fn) throw new Error(`Unknown transform "${t}". Known: ${Object.keys(TRANSFORMS).join(', ')}`);
    if (getPath(out, path) !== undefined) setPath(out, path, fn(getPath(out, path)));
  }
  if (mapping.toVersion !== undefined) out.version = mapping.toVersion;
  return out;
}

/** Normalize migrations: function | declarative object | array of {from,to,migrate|mapping} | {1: fn, 2: fn}. */
function normalizeMigrations(migrations) {
  if (typeof migrations === 'function') return [{ from: null, to: null, migrate: migrations }];
  if (Array.isArray(migrations)) return migrations.map((m) => typeof m === 'function'
    ? { from: null, to: null, migrate: m }
    : { from: m.from ?? null, to: m.to ?? m.mapping?.toVersion ?? null,
        migrate: m.migrate || ((s) => applyDeclarative(s, m.mapping || m)) });
  if (migrations && typeof migrations === 'object') {
    if (migrations.rename || migrations.defaults || migrations.transforms || migrations.drop || migrations.move) {
      return [{ from: null, to: migrations.toVersion ?? null, migrate: (s) => applyDeclarative(s, migrations) }];
    }
    return Object.entries(migrations).sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([from, m]) => ({ from: Number(from), to: Number(from) + 1,
        migrate: typeof m === 'function' ? m : (s) => applyDeclarative(s, m) }));
  }
  throw new TypeError('migrations must be a function, declarative mapping, array, or version map');
}

/** Run the chain that applies to save.version, in order. Pure: input is cloned. */
function runMigrations(save, migrations) {
  const steps = normalizeMigrations(migrations);
  let current = clone(save);
  for (const step of steps) {
    if (step.from !== null && current && current.version !== undefined && current.version !== step.from) continue;
    const next = step.migrate(clone(current));
    if (next === undefined) throw new Error('Migration returned undefined — return the migrated save');
    current = next;
    if (step.to !== null && current && typeof current === 'object' && current.version === undefined) current.version = step.to;
  }
  return current;
}

function inventoryTotal(value) {
  if (!Array.isArray(value)) return null;
  // A negative/corrupt stack counts as 0 items, not negative items.
  return value.reduce((sum, item) => sum + (item && typeof item === 'object'
    ? Math.max(0, Number.isFinite(item.qty) ? item.qty : Number.isFinite(item.count) ? item.count : 1) : 1), 0);
}
function inventoryIds(value) {
  if (!Array.isArray(value)) return [];
  return value.map((i) => (i && typeof i === 'object' ? i.id : i)).filter((x) => x !== undefined);
}

/**
 * Verify invariants between a save before and after migration.
 * opts: { currencyFields:['coins'], inventoryFields:['bag'],
 *         rename:{gold:'coins'},                 // where a field went
 *         declared:{ coins:{maxLoss:0,maxGain:0}, bag:{maxLoss:0,maxGain:0} },
 *         targetVersion: 2, allowNegative:false }
 * Default stance: no currency/item loss or gain at all unless declared.
 */
function checkInvariants(before, after, opts = {}) {
  const violations = [];
  const rename = opts.rename || {};
  const declared = opts.declared || {};
  if (!after || typeof after !== 'object' || Array.isArray(after)) {
    return [{ kind: 'not-an-object', message: 'Migrated save is not a plain object' }];
  }
  if (opts.targetVersion !== undefined && after.version !== opts.targetVersion) {
    violations.push({ kind: 'version', message: `Expected version ${opts.targetVersion}, got ${after.version}` });
  }
  for (const field of opts.currencyFields || []) {
    const b = getPath(before, field), a = getPath(after, rename[field] || field);
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      violations.push({ kind: 'currency-not-finite', field, message: `${field} is ${String(a)} after migration` });
      continue;
    }
    if (!opts.allowNegative && a < 0) violations.push({ kind: 'negative-currency', field, message: `${field} = ${a} after migration` });
    if (typeof b === 'number' && Number.isFinite(b)) {
      const d = declared[field] || {};
      // Sanitizing a negative/corrupt balance up to 0 is not a gain.
      const effectiveBefore = opts.allowNegative ? b : Math.max(0, b);
      if (effectiveBefore - a > (d.maxLoss ?? 0)) violations.push({ kind: 'currency-loss', field, message: `${field}: ${b} -> ${a} (lost ${effectiveBefore - a}, declared maxLoss ${d.maxLoss ?? 0})` });
      if (a - effectiveBefore > (d.maxGain ?? 0)) violations.push({ kind: 'currency-gain', field, message: `${field}: ${b} -> ${a} (gained ${a - effectiveBefore}, declared maxGain ${d.maxGain ?? 0}) — duplication bug?` });
    }
  }
  for (const field of opts.inventoryFields || []) {
    const b = getPath(before, field), a = getPath(after, rename[field] || field);
    if (a !== undefined && !Array.isArray(a)) {
      violations.push({ kind: 'inventory-not-array', field, message: `${field} is ${typeof a} after migration` });
      continue;
    }
    const bt = inventoryTotal(b), at = inventoryTotal(a);
    if (bt !== null && at !== null) {
      const d = declared[field] || {};
      if (bt - at > (d.maxLoss ?? 0)) violations.push({ kind: 'item-loss', field, message: `${field}: ${bt} items -> ${at} (lost ${bt - at})` });
      if (at - bt > (d.maxGain ?? 0)) violations.push({ kind: 'item-gain', field, message: `${field}: ${bt} items -> ${at} (gained ${at - bt}) — duplication bug?` });
    }
    // Unique-id duplication: an id that appeared once must not appear twice.
    const count = (ids) => ids.reduce((m, id) => m.set(id, (m.get(id) || 0) + 1), new Map());
    const bc = count(inventoryIds(b)), ac = count(inventoryIds(a));
    for (const [id, n] of ac) {
      if (n > 1 && (bc.get(id) || 0) <= 1 && !(declared[field] || {}).allowDuplicates) {
        violations.push({ kind: 'item-duplication', field, message: `${field}: item "${id}" duplicated (${bc.get(id) || 0} -> ${n} entries)` });
      }
    }
  }
  return violations;
}

/** Greedily shrink a failing save while `stillFails(candidate)` stays true. */
function minimizeFailingCase(input, stillFails) {
  let current = clone(input);
  const tryCandidate = (cand) => {
    try { if (stillFails(clone(cand))) { current = cand; return true; } } catch { /* predicate error = not same failure */ }
    return false;
  };
  const shrinkValue = (v) => {
    if (typeof v === 'number' && v !== 0) return [0, 1, -1, Math.trunc(v / 2)];
    if (typeof v === 'string' && v.length) return ['', v.slice(0, Math.ceil(v.length / 2))];
    if (Array.isArray(v) && v.length) return [[], v.slice(0, Math.ceil(v.length / 2)), v.slice(1)];
    if (v && typeof v === 'object') return [{}];
    return [];
  };
  let changed = true, guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    if (!current || typeof current !== 'object') break;
    for (const key of Object.keys(current)) {
      if (key === 'version') continue;
      const without = { ...current }; delete without[key];
      if (tryCandidate(without)) { changed = true; continue; }
      for (const smaller of shrinkValue(current[key])) {
        if (tryCandidate({ ...current, [key]: smaller })) { changed = true; break; }
      }
    }
  }
  return current;
}

/** Custom check results: falsy/true = pass; string, {message}, or an array of those = violations. */
function normalizeCustom(result) {
  if (!result || result === true) return [];
  return [].concat(result).filter((r) => r && r !== true).map((r) => (typeof r === 'string'
    ? { kind: 'custom', message: r }
    : { kind: 'custom', ...r, message: String(r.message ?? 'custom check failed') }));
}

/**
 * The main entry point.
 *   fuzzMigrations({ schema, migrations, invariants, iterations, seed, ... })
 * schema may be omitted if you pass `generate(rng)` or fixed `samples: [...]`.
 * `schemas: [v1, v2, ...]` fuzzes saves from every old version in rotation.
 * `check(before, after)` (or `invariants.custom`, fn or array) adds game-specific
 * assertions: return a message string / {message} / array of them to fail.
 * Returns { ok, seed, iterations, failures, minimalFailingCase, stats }.
 * Each failure: { iteration, kind: 'crash'|'invariant'|'not-idempotent', message, input, output?, minimal }.
 */
function fuzzMigrations(config = {}) {
  const iterations = config.iterations ?? 1000;
  const seed = config.seed ?? 1;
  const rng = createRng(seed);
  const maxFailures = config.maxFailures ?? 10;
  const failures = [];
  const started = Date.now();
  let crashes = 0, invariantViolations = 0, notIdempotent = 0, customViolations = 0;
  const customChecks = [config.check, config.invariants && config.invariants.custom]
    .flat().filter((f) => typeof f === 'function');

  const evaluate = (input) => {
    let output;
    try { output = runMigrations(input, config.migrations); }
    catch (err) { return { kind: 'crash', message: String(err && err.message || err) }; }
    const violations = checkInvariants(input, output, config.invariants || {});
    for (const fn of customChecks) {
      try { violations.push(...normalizeCustom(fn(clone(input), clone(output)))); }
      catch (err) { violations.push({ kind: 'custom', message: `custom check threw: ${err && err.message || err}` }); }
    }
    if (violations.length) return { kind: 'invariant', message: violations.map((v) => v.message).join('; '), violations, output };
    if (config.checkIdempotence !== false) {
      try {
        const again = runMigrations(output, config.migrations);
        if (checksum(again) !== checksum(output)) {
          return { kind: 'not-idempotent', message: 'Running the migration on its own output changed the save', output };
        }
      } catch (err) {
        return { kind: 'not-idempotent', message: `Second run crashed: ${err && err.message || err}`, output };
      }
    }
    return null;
  };

  for (let i = 0; i < iterations && failures.length < maxFailures; i++) {
    const input = config.samples ? clone(config.samples[i % config.samples.length])
      : config.generate ? config.generate(rng, i)
      : generateSave(Array.isArray(config.schemas) && config.schemas.length
        ? config.schemas[i % config.schemas.length] : config.schema || { fields: {} }, rng, config);
    const failure = evaluate(input);
    if (!failure) continue;
    if (failure.kind === 'crash') crashes++;
    else if (failure.kind === 'invariant') {
      invariantViolations++;
      if (failure.violations.some((v) => v.kind === 'custom')) customViolations++;
    }
    else notIdempotent++;
    const minimal = config.minimize === false ? input
      : minimizeFailingCase(input, (cand) => { const f = evaluate(cand); return f && f.kind === failure.kind; });
    failures.push({ iteration: i, ...failure, input, minimal });
  }
  return {
    ok: failures.length === 0, seed, iterations,
    failures, minimalFailingCase: failures[0]?.minimal ?? null,
    stats: { crashes, invariantViolations, notIdempotent, customViolations, durationMs: Date.now() - started },
  };
}

module.exports = {
  createRng, hashString, generateSave, applyDeclarative, normalizeMigrations,
  runMigrations, checkInvariants, minimizeFailingCase, fuzzMigrations,
  stableStringify, checksum, inventoryTotal, TRANSFORMS, EDGE_NUMBERS, EDGE_STRINGS,
};
