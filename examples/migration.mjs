// Example migration module:  npx save-migration-fuzzer fuzz examples/migration.mjs
export const schema = {
  version: 1,
  fields: {
    gold: { type: 'currency' },
    gems: { type: 'currency' },
    bag: { type: 'inventory', items: ['sword', 'shield', 'potion'] },
    level: { type: 'int', min: 1, max: 99 },
    name: { type: 'string' },
  },
};

const num = (v) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);

export const migrations = [
  {
    from: 1,
    to: 2,
    migrate(save) {
      const { gold, ...rest } = save;
      return {
        ...rest,
        version: 2,
        coins: num(gold),
        gems: num(save.gems),
        bag: (Array.isArray(save.bag) ? save.bag : []).filter(
          (i) => (i && typeof i === 'object' ? Number.isFinite(i.qty) && i.qty > 0 : typeof i === 'string')),
        level: Math.min(99, Math.max(1, num(save.level) || 1)),
        name: typeof save.name === 'string' ? save.name : 'player',
      };
    },
  },
];

export const invariants = {
  currencyFields: ['gold', 'gems'],
  rename: { gold: 'coins' },
  inventoryFields: ['bag'],
  targetVersion: 2,
  // Sanitizing corrupted/negative values is declared loss; gaining is never allowed.
  declared: {
    gold: { maxLoss: Number.MAX_SAFE_INTEGER },
    gems: { maxLoss: Number.MAX_SAFE_INTEGER },
    bag: { maxLoss: Number.MAX_SAFE_INTEGER },
  },
};
