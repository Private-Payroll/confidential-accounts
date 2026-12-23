/** A company's vaults, its account's deploy and opening, and the vault keys its signers are offered. */
import type { TransactionSql } from 'postgres';
import { accountDeployDigest } from 'vaults-core/core/stored-keys.js';
import type { AccountDeploy, AccountOpeningRecord, CompanyVault } from 'vaults-core/core/types.js';
import type { CompanyVaultKeyIndex, VaultKeysOffer } from 'vaults-core/core/vault-keys.js';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { bodyOf, claimFor, readAll, readHeld, readVersioned, VersionMoved, writeVersioned } from './versioned.js';

const vault = bodyOf<CompanyVault>(
  'vault',
  z.object({ accountId: z.string(), vault: z.string(), deployedAt: z.string(), intended: z.object({}) })
);
const deploy = bodyOf<AccountDeploy>(
  'account deploy',
  z.object({
    accountId: z.string(),
    address: z.string(),
    foundingKey: z.object({ tag: z.string(), value: z.string() })
  })
);
const opening = bodyOf<AccountOpeningRecord>(
  'account opening',
  z.object({
    accountId: z.string(),
    foundingLeaf: z.string(),
    companyLabel: z.string(),
    payKeyCommitment: z.string()
  })
);
const keyIndex = bodyOf<CompanyVaultKeyIndex>(
  'vault key index',
  z.object({
    accountId: z.string(),
    signerCount: z.number(),
    readers: z.array(z.string()),
    filers: z.array(z.string())
  })
);
const offer = bodyOf<VaultKeysOffer>(
  'vault keys offer',
  z.object({ person: z.string(), seat: z.string(), sealed: z.object({}) })
);

const claimAddress = (s: CompanyWrite, address: string, kind: 'account' | 'vault'): Promise<boolean> =>
  claimFor(s, 'company_addresses', { address: address.toLowerCase() }, { kind });

/**
 * Writes a vault on the version read (0 for a new one) and keeps its address as the company's.
 * @throws VersionMoved when the vault moved; an Error when the address is another company's.
 */
export const putCompanyVault = async (s: CompanyWrite, v: CompanyVault, builtOn: number): Promise<number> => {
  const written = await writeVersioned(
    s,
    { table: 'company_vaults', keys: { vault: v.vault.toLowerCase() }, columns: { deployed_at: v.deployedAt } },
    v,
    builtOn
  );
  if (!(await claimAddress(s, v.vault, 'vault')))
    throw new Error(`vault ${v.vault} is another company's, so it was not written.`);
  return written;
};

/** One vault of the company, or null. */
export const getCompanyVault = (s: CompanyScope, address: string): Promise<CompanyVault | null> =>
  readVersioned(s, 'company_vaults', { vault: address.toLowerCase() }, vault);

/** The company's vaults, oldest deploy first. */
export const listCompanyVaults = (s: CompanyScope): Promise<CompanyVault[]> =>
  readAll(s, 'company_vaults', ['deployed_at', 'vault'], vault);

/** The company an account or vault address belongs to, or null. */
const owners = z.array(z.object({ company: z.string(), kind: z.enum(['account', 'vault']) }));

/** The company an account or vault address is kept for, and which of the two it is. */
export const ownerOfAddress = async (
  sql: TransactionSql,
  address: string
): Promise<{ readonly company: string; readonly kind: 'account' | 'vault' } | null> =>
  owners.parse(await sql`SELECT company, kind FROM company_addresses WHERE address = ${address}`)[0] ?? null;

const writeDeploy = (s: CompanyWrite, d: AccountDeploy, builtOn: number): Promise<number> =>
  writeVersioned(s, { table: 'account_deploys', keys: {}, columns: { address: d.address.toLowerCase() } }, d, builtOn);

const heldDeploy = (s: CompanyScope) => readHeld(s.sql, 'account_deploys', { company: s.company }, deploy);

/** Records the account's deploy once; false when it is recorded already or its address is another company's. */
export const recordAccountDeploy = async (s: CompanyWrite, d: AccountDeploy): Promise<boolean> => {
  if ((await heldDeploy(s)) !== null) return false;
  if (!(await claimAddress(s, d.address, 'account'))) return false;
  await writeDeploy(s, d, 0);
  return true;
};

/** The account's recorded deploy, or null. */
export const getAccountDeploy = (s: CompanyScope): Promise<AccountDeploy | null> =>
  readVersioned(s, 'account_deploys', {}, deploy);

/**
 * Keeps only the digests of the deploy's transactions, on the version read; false when no deploy is recorded.
 * @throws VersionMoved when the deploy moved since it was read.
 */
export const keepOnlyAccountDeployDigests = async (s: CompanyWrite, builtOn: number): Promise<boolean> => {
  const was = await heldDeploy(s);
  if (was === null) return false;
  if (was.body.deployDigest !== undefined && was.body.insertDigests !== undefined) return true;
  const kept: AccountDeploy = {
    ...was.body,
    deploy: '',
    inserts: [],
    deployDigest: accountDeployDigest(was.body.deploy),
    insertDigests: was.body.inserts.map((i) => accountDeployDigest(i))
  };
  await writeDeploy(s, kept, builtOn);
  return true;
};

/**
 * Replaces the recorded deploy, on the version read, with one of the same address and founding key; false otherwise.
 * @throws VersionMoved when the deploy moved since it was read.
 */
export const replaceAccountDeploy = async (s: CompanyWrite, d: AccountDeploy, builtOn: number): Promise<boolean> => {
  const was = await heldDeploy(s);
  if (
    was === null ||
    was.body.address.toLowerCase() !== d.address.toLowerCase() ||
    was.body.foundingKey.tag !== d.foundingKey.tag ||
    was.body.foundingKey.value.toLowerCase() !== d.foundingKey.value.toLowerCase()
  )
    return false;
  await writeDeploy(s, d, builtOn);
  return true;
};

/** Records the account's opening once; false when one is recorded already. */
export const recordAccountOpening = async (s: CompanyWrite, o: AccountOpeningRecord): Promise<boolean> => {
  if ((await readHeld(s.sql, 'account_openings', { company: s.company }, opening)) !== null) return false;
  await writeVersioned(s, { table: 'account_openings', keys: {} }, o, 0);
  return true;
};

/** The account's recorded opening, or null. */
export const getAccountOpening = (s: CompanyScope): Promise<AccountOpeningRecord | null> =>
  readVersioned(s, 'account_openings', {}, opening);

/**
 * Writes the vault key index on the version read (0 for a new one).
 * @throws VersionMoved when it moved.
 */
export const putVaultKeyIndex = (s: CompanyWrite, k: CompanyVaultKeyIndex, builtOn: number): Promise<number> =>
  writeVersioned(s, { table: 'vault_key_index', keys: {} }, k, builtOn);

/** The company's vault key index, or null. */
export const getVaultKeyIndex = (s: CompanyScope): Promise<CompanyVaultKeyIndex | null> =>
  readVersioned(s, 'vault_key_index', {}, keyIndex);

const offerKeyOf = (o: Pick<VaultKeysOffer, 'seat' | 'person'>): string => `${o.seat.toLowerCase()} ${o.person}`;

/**
 * Keeps a seat's offer of the vault keys to a person on the version read of the pair's offer (0 for a first one).
 * @throws VersionMoved when the pair's offer moved.
 */
export const putVaultKeysOffer = (s: CompanyWrite, o: VaultKeysOffer, builtOn: number): Promise<number> =>
  writeVersioned(s, { table: 'vault_keys_offers', keys: { offer: offerKeyOf(o) }, born: true }, o, builtOn);

/** The offers the company keeps, in the order they were first made. */
export const vaultKeysOffersOf = (s: CompanyScope): Promise<VaultKeysOffer[]> =>
  readAll(s, 'vault_keys_offers', ['born', 'offer'], offer);

/** An offer to drop, named with the version of it that was read. */
export type OfferRead = Pick<VaultKeysOffer, 'seat' | 'person'> & { readonly builtOn: number };

/**
 * Drops each offer named, only if it is still at the version read; one already gone is left gone.
 * @throws VersionMoved when an offer moved, and then none is dropped.
 */
export const dropVaultKeysOffers = async (s: CompanyWrite, offers: readonly OfferRead[]): Promise<void> => {
  for (const o of offers) {
    const gone = await s.sql`
      DELETE FROM vault_keys_offers WHERE company = ${s.company} AND offer = ${offerKeyOf(o)} AND version = ${o.builtOn}`;
    if (gone.count === 1) continue;
    const now = await readHeld(s.sql, 'vault_keys_offers', { company: s.company, offer: offerKeyOf(o) }, offer);
    if (now !== null) throw new VersionMoved('vault_keys_offers', o.builtOn, now.version);
  }
};
