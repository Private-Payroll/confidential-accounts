/** The write rules of a company's rows: an overwrite names the version it read; added rows go a statement per table. */
import postgres, { type JSONValue, type ParameterOrJSON, type TransactionSql } from 'postgres';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { RowTaken } from './row-taken.js';

const VERSION = Symbol('the version this row was read at');

/** Marks a row read from the store with the version it was read at. */
export const stamped = <T extends object>(row: T, version: unknown): T =>
  Object.defineProperty(row, VERSION, { value: z.number().int().positive().parse(version), enumerable: false });

/**
 * The version a row was read at, which the caller hands to the write that builds on it.
 * @throws when the row was not read from the store.
 */
export const versionOf = (row: object): number => {
  const v: unknown = (row as { [VERSION]?: unknown })[VERSION];
  if (typeof v !== 'number') {
    throw new Error(
      'this row was not read from the store, so the version it builds on is not known. Read it, then write naming that version.'
    );
  }
  return v;
};

/** A write refused because the row moved past the version it built on; carries the newest version, or null when there is no row. */
export class VersionMoved extends Error {
  constructor(
    readonly table: string,
    readonly builtOn: number,
    readonly newest: number | null
  ) {
    super(
      newest === null
        ? `this ${table} row is not kept, so a write building on version ${builtOn} of it was refused. Nothing was written.`
        : `this ${table} row is at version ${newest}, not ${builtOn}, so a write building on version ${builtOn} was refused. Read it again and write on what is there now. Nothing was written.`
    );
    this.name = 'VersionMoved';
  }
}

/** A value as jsonb keeps it: the store's bodies are plain JSON. */
export const asJson = (body: object): JSONValue => z.json().parse(JSON.parse(JSON.stringify(body)));

/** The most parameters postgres.js binds in one statement: it refuses 65,534. */
const MOST_PARAMETERS = 65_533;

/**
 * Adds rows to one table in one statement, or in chunks of the one size its columns allow; nothing is sent for none.
 * @param held 'skip' leaves a row the table already holds as it is; 'refuse' throws for it.
 */
export const insertRows = async <C extends string>(
  s: CompanyWrite,
  table: string,
  columns: readonly C[],
  rows: readonly Readonly<Record<C, ParameterOrJSON<never>>>[],
  held: 'refuse' | 'skip'
): Promise<void> => {
  const size = Math.floor(MOST_PARAMETERS / columns.length);
  const named: string[] = [...columns];
  const conflict = held === 'skip' ? s.sql`ON CONFLICT DO NOTHING` : s.sql``;
  for (let at = 0; at < rows.length; at += size) {
    const chunk: Readonly<Record<string, ParameterOrJSON<never>>>[] = rows.slice(at, at + size);
    await s.sql`INSERT INTO ${s.sql(table)} ${s.sql(chunk, named)} ${conflict}`;
  }
};

/**
 * A body read back from jsonb, checked against the fields every kept body of its type carries.
 * @param shape those fields.
 */
export const bodyOf = <T>(what: string, shape: z.ZodType): z.ZodType<T> =>
  z.custom<T>((v) => shape.safeParse(v).success, { message: `a kept ${what} is not in the shape the service writes` });

/** A row as read: its version and its body. */
export interface Held<T> {
  readonly version: number;
  readonly body: T;
}

const heldOf = <T>(body: z.ZodType<T>) => z.object({ version: z.number().int().positive(), body });

type Keys = Readonly<Record<string, string | number>>;
type Columns = Readonly<Record<string, string | number | boolean | null | readonly string[]>>;

/** Where a company's versioned row sits: its table, its key columns after `company`, the columns beside its body. */
export interface RowAt {
  readonly table: string;
  readonly keys: Keys;
  readonly columns?: Columns;
  readonly born?: boolean;
}

const whereOf = (sql: TransactionSql, keys: Keys) =>
  Object.entries(keys).reduce((acc, [c, v]) => sql`${acc} AND ${sql(c)} = ${v}`, sql`TRUE`);

const sameRow = z.array(z.object({ version: z.number().int().positive(), same: z.boolean() }));

/** `e` as the `RowTaken` of `table` when a unique rule refused the row, otherwise `e` itself. */
const named = (table: string, e: unknown): unknown =>
  e instanceof postgres.PostgresError && e.code === '23505' && typeof e.constraint_name === 'string'
    ? new RowTaken(table, e.constraint_name)
    : e;

const heldBy = z.array(z.object({ company: z.string() }));

/** Claims a lookup's key for this write's company: true when the key is this company's, false when another's. */
export const claimFor = async (
  s: CompanyWrite,
  table: string,
  key: Readonly<Record<string, string>>,
  set: Readonly<Record<string, string>> = {}
): Promise<boolean> => {
  const entries = Object.entries(key);
  const [entry] = entries;
  if (entry === undefined || entries.length !== 1)
    throw new Error('a claim names exactly one key, so nothing was written.');
  const [column, value] = entry;
  await s.sql`
    INSERT INTO ${s.sql(table)} ${s.sql({ ...key, ...set, company: s.company })} ON CONFLICT (${s.sql(column)}) DO NOTHING`;
  const [held] = heldBy.parse(await s.sql`SELECT company FROM ${s.sql(table)} WHERE ${s.sql(column)} = ${value}`);
  return held?.company === s.company;
};

/**
 * Inserts a row at version 1 and answers whether this insert made it; a row already kept under its keys is left as it is.
 * @throws RowTaken when another unique rule holds the place.
 */
export const insertRow = async (
  sql: TransactionSql,
  table: string,
  keys: Keys,
  set: Columns,
  body: object
): Promise<boolean> => {
  const row = { ...keys, ...set, version: 1, body: sql.json(asJson(body)) };
  try {
    const done = await sql`
      INSERT INTO ${sql(table)} ${sql(row)} ON CONFLICT (${sql(Object.keys(keys))}) DO NOTHING RETURNING version`;
    return done.count === 1;
  } catch (e) {
    throw named(table, e);
  }
};

/**
 * Writes a row on the version read (0 for a row that does not exist yet) and returns the version written.
 * A retry of the same body on the same version returns the first answer.
 * @throws VersionMoved when the row moved or holds another body; RowTaken when another unique rule holds the place.
 */
export const writeRow = async (
  sql: TransactionSql,
  table: string,
  keys: Keys,
  set: Columns,
  made: Columns,
  body: object,
  builtOn: number
): Promise<number> => {
  const json = sql.json(asJson(body));
  if (builtOn === 0 && (await insertRow(sql, table, keys, { ...set, ...made }, body))) return 1;
  try {
    if (builtOn !== 0) {
      const done = await sql`
        UPDATE ${sql(table)} SET ${sql({ ...set, body: json })}, version = version + 1
        WHERE ${whereOf(sql, keys)} AND version = ${builtOn} RETURNING version`;
      if (done.count === 1) return builtOn + 1;
    }
  } catch (e) {
    throw named(table, e);
  }
  const [now] = sameRow.parse(
    await sql`
    SELECT version, sha256(convert_to(body::text, 'UTF8')) = sha256(convert_to(${json}::jsonb::text, 'UTF8')) AS same
    FROM ${sql(table)} WHERE ${whereOf(sql, keys)}`
  );
  if (now !== undefined && now.version === builtOn + 1 && now.same) return now.version;
  throw new VersionMoved(table, builtOn, now?.version ?? null);
};

/** `writeRow` for a company's row: keyed by its company first, stamped with the write's position. */
export const writeVersioned = (s: CompanyWrite, at: RowAt, body: object, builtOn: number): Promise<number> =>
  writeRow(
    s.sql,
    at.table,
    { company: s.company, ...at.keys },
    { ...at.columns, position: s.position },
    at.born === true ? { born: s.position } : {},
    body,
    builtOn
  );

/** Reads one row's version and body, or null. */
export const readHeld = async <T>(
  sql: TransactionSql,
  table: string,
  keys: Keys,
  body: z.ZodType<T>
): Promise<Held<T> | null> => {
  const [row] = await sql`SELECT version, body FROM ${sql(table)} WHERE ${whereOf(sql, keys)}`;
  return row === undefined ? null : heldOf(body).parse(row);
};

/** Reads one company row's body, stamped with its version, or null. */
export const readVersioned = async <T extends object>(
  s: CompanyScope,
  table: string,
  keys: Keys,
  body: z.ZodType<T>
): Promise<T | null> => {
  const held = await readHeld(s.sql, table, { company: s.company, ...keys }, body);
  return held === null ? null : stamped(held.body, held.version);
};

/** Reads the company's rows of a table, each stamped, in the order given; `kept` narrows them. */
export const readAll = async <T extends object>(
  s: CompanyScope,
  table: string,
  order: readonly string[],
  body: z.ZodType<T>,
  kept = s.sql`TRUE`
): Promise<T[]> =>
  z
    .array(heldOf(body))
    .parse(
      await s.sql`SELECT version, body FROM ${s.sql(table)} WHERE company = ${s.company} AND ${kept} ORDER BY ${s.sql(order)}`
    )
    .map((r) => stamped(r.body, r.version));
