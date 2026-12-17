import core from './core.cjs';
export default core;
export const {
  createRng,
  hashString,
  generateSave,
  applyDeclarative,
  normalizeMigrations,
  runMigrations,
  checkInvariants,
  minimizeFailingCase,
  fuzzMigrations,
  stableStringify,
  checksum,
  inventoryTotal,
  TRANSFORMS
} = core;
