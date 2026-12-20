/** What this wallet keeps of each role change it started: kept when the seat's removal is raised, and taken out once the
 * invitation that follows it is raised. */
import { z } from 'zod';

import type { SignerRole } from '../../../src/core/roles.js';
import type { Keyring } from './keyring-blob.js';
import { signerRole } from './keyring-entry-readers.js';

/** The company, the seat, the coin key the person is invited again at, the new role and the link's token, as confirmed. */
export const roleChangeKept = z.object({
  accountId: z.string(),
  leaf: z.string(),
  coinPublicKey: z.string(),
  role: signerRole,
  token: z.string()
});

/** One role change this wallet started; public values only. */
export type RoleChangeKept = z.infer<typeof roleChangeKept>;

/** Where a role change of `leaf` on `accountId` is kept in the saved keys. */
export const roleChangeKeyOf = (accountId: string, leaf: string): string => `${accountId}|${leaf.toLowerCase()}`;

/** The saved keys keeping the role change of `leaf` confirmed when the seat's removal was raised; raising it again
 * replaces what was kept, so a seat has one entry at most. */
export const withRoleChangeKept = (
  k: Keyring,
  accountId: string,
  leaf: string,
  coinPublicKey: string,
  role: SignerRole,
  token: string
): Keyring => ({
  ...k,
  roleChangesKept: {
    ...(k.roleChangesKept ?? {}),
    [roleChangeKeyOf(accountId, leaf)]: {
      accountId,
      leaf: leaf.toLowerCase(),
      coinPublicKey: coinPublicKey.toLowerCase(),
      role,
      token: token.toLowerCase()
    }
  }
});

/** The saved keys with the role change of `leaf` on `accountId` taken out once the invitation that follows the removal
 * is raised; keys keeping no such change are returned as they are. */
export const withRoleChangeDone = (k: Keyring, accountId: string, leaf: string): Keyring => {
  const key = roleChangeKeyOf(accountId, leaf);
  if (k.roleChangesKept?.[key] === undefined) return k;
  const { [key]: _done, ...rest } = k.roleChangesKept;
  return { ...k, roleChangesKept: rest };
};
