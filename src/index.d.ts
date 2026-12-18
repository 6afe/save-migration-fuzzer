export type Save = Record<string, any>;
export type Rng = () => number;

export type FieldSpec =
  | { type: 'currency' | 'int' | 'integer'; min?: number; max?: number; required?: boolean }
  | { type: 'number' | 'float'; max?: number; required?: boolean }
  | { type: 'string' | 'text'; example?: string; required?: boolean }
  | { type: 'bool' | 'boolean'; required?: boolean }
  | { type: 'enum'; values: unknown[]; required?: boolean }
  | { type: 'inventory' | 'items'; items?: string[]; stacked?: boolean; maxItems?: number; required?: boolean }
  | { type: 'array'; of?: FieldSpec; maxItems?: number; required?: boolean }
  | { type: 'object'; fields?: Record<string, FieldSpec>; required?: boolean };

export interface Schema { version?: number; fields: Record<string, FieldSpec> }

export interface GenerateOptions {
  edgeProbability?: number; corruptProbability?: number; missingProbability?: number;
  extraFieldProbability?: number; hugeProbability?: number; hugeSize?: number;
}

export type TransformName = 'clampNonNegative' | 'toInt' | 'toNumber' | 'toString' | 'toBool'
  | 'uppercase' | 'lowercase' | 'ensureArray' | 'dedupe';

export interface DeclarativeMapping {
  toVersion?: number;
  rename?: Record<string, string>;
  move?: Record<string, string>;
  drop?: string[];
  defaults?: Record<string, unknown>;
  transforms?: Record<string, TransformName | ((value: any) => any)>;
}

export type MigrationFn = (save: any) => any;
export interface MigrationStep { from?: number | null; to?: number | null; migrate?: MigrationFn; mapping?: DeclarativeMapping }
export type Migrations = MigrationFn | DeclarativeMapping | Array<MigrationStep | MigrationFn>
  | Record<number | string, MigrationFn | DeclarativeMapping>;

export interface Declared { maxLoss?: number; maxGain?: number; allowDuplicates?: boolean }

export type ViolationKind = 'not-an-object' | 'version' | 'currency-not-finite' | 'negative-currency'
  | 'currency-loss' | 'currency-gain' | 'inventory-not-array' | 'item-loss' | 'item-gain'
  | 'item-duplication' | 'custom';
export interface Violation { kind: ViolationKind; field?: string; message: string; [extra: string]: unknown }

/** Return nothing/true to pass; a string, {message}, or an array of them to fail. */
export type CustomCheck = (before: any, after: any) =>
  void | boolean | null | undefined | string | { message: string; [k: string]: unknown } | Array<string | { message: string }>;

export interface Invariants {
  currencyFields?: string[];
  inventoryFields?: string[];
  rename?: Record<string, string>;
  declared?: Record<string, Declared>;
  targetVersion?: number;
  allowNegative?: boolean;
  custom?: CustomCheck | CustomCheck[];
}

export interface FuzzConfig extends GenerateOptions {
  schema?: Schema;
  /** Fuzz saves from several old versions in rotation. */
  schemas?: Schema[];
  samples?: Save[];
  generate?: (rng: Rng, iteration: number) => any;
  migrations: Migrations;
  invariants?: Invariants;
  check?: CustomCheck;
  iterations?: number;
  seed?: number | string;
  maxFailures?: number;
  minimize?: boolean;
  checkIdempotence?: boolean;
}

export interface Failure {
  iteration: number;
  kind: 'crash' | 'invariant' | 'not-idempotent';
  message: string;
  violations?: Violation[];
  input: any;
  output?: any;
  minimal: any;
}

export interface FuzzResult {
  ok: boolean;
  seed: number | string;
  iterations: number;
  failures: Failure[];
  minimalFailingCase: any | null;
  stats: { crashes: number; invariantViolations: number; notIdempotent: number; customViolations: number; durationMs: number };
}

export function createRng(seed?: number | string): Rng;
export function hashString(str: string): number;
export function generateSave(schema: Schema, rng?: Rng, opts?: GenerateOptions): Save;
export function applyDeclarative(save: any, mapping?: DeclarativeMapping): any;
export function normalizeMigrations(migrations: Migrations): Array<{ from: number | null; to: number | null; migrate: MigrationFn }>;
export function runMigrations(save: any, migrations: Migrations): any;
export function checkInvariants(before: any, after: any, opts?: Invariants): Violation[];
export function minimizeFailingCase<T = any>(input: T, stillFails: (candidate: T) => boolean): T;
export function fuzzMigrations(config: FuzzConfig): FuzzResult;
export function stableStringify(value: unknown): string;
export function checksum(save: unknown): string;
export function inventoryTotal(value: unknown): number | null;
export const TRANSFORMS: Record<TransformName, (value: any) => any>;
export const EDGE_NUMBERS: number[];
export const EDGE_STRINGS: string[];

declare const lib: {
  createRng: typeof createRng; hashString: typeof hashString; generateSave: typeof generateSave;
  applyDeclarative: typeof applyDeclarative; normalizeMigrations: typeof normalizeMigrations;
  runMigrations: typeof runMigrations; checkInvariants: typeof checkInvariants;
  minimizeFailingCase: typeof minimizeFailingCase; fuzzMigrations: typeof fuzzMigrations;
  stableStringify: typeof stableStringify; checksum: typeof checksum; inventoryTotal: typeof inventoryTotal;
  TRANSFORMS: typeof TRANSFORMS; EDGE_NUMBERS: typeof EDGE_NUMBERS; EDGE_STRINGS: typeof EDGE_STRINGS;
};
export default lib;
