/** A person's own row: their sealed key bundle, which belongs to no company. */
import type { TransactionSql } from 'postgres';
import type { User } from 'vaults-core/core/types.js';
import { z } from 'zod';

import type { PersonScope } from '../company-store.js';
import { bodyOf, insertRow, readHeld, stamped, writeRow } from './versioned.js';

const user = bodyOf<User>('user', z.object({ id: z.string(), name: z.string(), createdAt: z.string() }));

/**
 * Writes a person's row on the version read (0 for a new person) and returns the version written.
 * @throws VersionMoved when the row moved since it was read; RowTaken when the wallet key is another person's.
 */
export const putUser = async (s: PersonScope, u: User, builtOn: number): Promise<number> => {
  if (u.id !== s.person)
    throw new Error(`user ${u.id} is written only in their own scope, not ${s.person}'s. Nothing was written.`);
  return writeRow(s.sql, 'users', { id: u.id }, { wallet_key: u.walletKey || null }, {}, u, builtOn);
};

/**
 * Inserts a new person's row and answers whether this insert made it; a person already kept is left as they are.
 * @throws RowTaken when the wallet key is another person's.
 */
export const insertUser = async (s: PersonScope, u: User): Promise<boolean> => {
  if (u.id !== s.person)
    throw new Error(`user ${u.id} is written only in their own scope, not ${s.person}'s. Nothing was written.`);
  return insertRow(s.sql, 'users', { id: u.id }, { wallet_key: u.walletKey || null }, u);
};

/** A person's row, stamped with its version, or null. */
export const getUser = async (s: PersonScope): Promise<User | null> => {
  const held = await readHeld(s.sql, 'users', { id: s.person }, user);
  return held === null ? null : stamped(held.body, held.version);
};

/** The person whose wallet key is the one given, or null. */
export const getUserByWalletKey = async (sql: TransactionSql, walletKey: string): Promise<User | null> => {
  const wanted = walletKey;
  if (wanted === '') return null;
  const [row] = z
    .array(z.object({ version: z.number().int().positive(), body: user }))
    .parse(await sql`SELECT version, body FROM users WHERE wallet_key = ${wanted}`);
  return row === undefined ? null : stamped(row.body, row.version);
};
