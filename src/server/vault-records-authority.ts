// Who may read and file a vault's records: a member of the checked company that keeps the vault and whose account it pins.
// Every other answer is no, and a chain that cannot be read is thrown, never answered as a no.
import type { ContractState } from '@midnight-ntwrk/compact-runtime';
import type { PublicDataProvider } from '@midnight-ntwrk/midnight-js-types';
import express from 'express';

import type { Hex } from '../core/crypto.js';
import type { CompanyVault } from '../core/types.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyScopeOf, CompanyWriteScopeOf } from '../db/scopes.js';
import { contractStateAt } from '../midnight/contract-state-at.js';
import type { WireRecord } from '../midnight/sealed-record-wire.js';
import { type DirectoryOf, filerSeatNow } from './seat-directory-route.js';
import {
  type MayTouchVaultRecords,
  VAULT_RECORD_BODY_LIMIT,
  type VaultRecordsKept,
  vaultRecordsRoutes
} from './vault-records-route.js';

/** The account a vault's ledger is pinned to, read from the chain; `null` when the chain has no such vault. */
export type VaultAccountReader = (vault: Hex) => Promise<Hex | null>;

/** What the company of `scope` holds of a vault: the vault as it keeps it, and the account address it was deployed at. */
export interface CompanysVault {
  readonly kept: CompanyVault | null;
  readonly address: string | null;
}

/** What the company of `scope` holds of `vault`, read in its scope in one transaction. */
export type CompanyVaultReader = (scope: CompanyWriteScopeOf, vault: Hex) => Promise<CompanysVault>;

/** The company's vault and its account address from its deploy part, in the scope the company check made. */
export const companyVaultAt =
  (store: Pick<PostgresStore, 'at'>): CompanyVaultReader =>
  (scope, vault) =>
    store.at(scope).read(async (r) => ({
      kept: await r.getCompanyVault(vault),
      address: (await r.deployOf())?.contractAddress ?? null
    }));

/** A contract state the chain holds and the vault's ledger cannot read: not a vault. */
export class NotAVaultsState extends Error {}

const HEX64 = /^[0-9a-f]{64}$/u;
const fold = (h: string): string => h.trim().toLowerCase().replace(/^0x/u, '');

/** Whether the directory of the company `scope` admits to holds a seat of `person` filing under the key `filer`, now. */
export type MayFileUnder = (scope: CompanyScopeOf, person: string, filer: Hex) => boolean | Promise<boolean>;

/** A person files only under the key their own seat's entry names in the company's directory as `directoryNow` reads it. */
export const mayFileUnderTheirSeat =
  (directoryNow: DirectoryOf): MayFileUnder =>
  async (scope, person, filer) =>
    typeof filerSeatNow(await directoryNow(scope), person, filer) !== 'string';

/** Who may touch a vault's records under the checked company: the vault's pin read once, against the company's address. */
export const signersOfTheVaultsCompany =
  (deps: {
    readonly accountOf: VaultAccountReader;
    /** The records are kept under the company that keeps the vault, so only that company's members reach them. */
    readonly vaultOf: CompanyVaultReader;
    /** The key the filing was signed with: a person files only under the key their own seat's entry names. */
    readonly mayFileUnder: MayFileUnder;
  }): MayTouchVaultRecords =>
  async (scope, person, vault, _records: readonly WireRecord[], act, filer?: Hex) => {
    if (!HEX64.test(vault)) return false;
    if (act === 'file' && (typeof filer !== 'string' || !HEX64.test(filer))) return false;
    const { kept, address } = await deps.vaultOf(scope, vault as Hex);
    if (kept === null) return false;
    let pinned: string | null;
    try {
      pinned = await deps.accountOf(vault);
    } catch (e) {
      /* A contract that is not a vault belongs to no company: a refusal, not a question left undecided. */
      if (e instanceof NotAVaultsState) return false;
      throw e;
    }
    if (pinned === null) return false;
    if (typeof pinned !== 'string' || !HEX64.test(fold(pinned))) {
      throw new Error('the chain answered for this vault\x27s account with something that is not an address');
    }
    if (address === null || fold(address) !== fold(pinned)) return false;
    if (act !== 'file') return true;
    return deps.mayFileUnder(scope, person, fold(filer!) as Hex);
  };

/** The vault's pinned account from the indexer, read through the vault's own compiled ledger; `null` for a state not held. */
export const vaultAccountFromTheIndexer =
  (
    query: Pick<PublicDataProvider, 'queryContractState'>,
    readLedger?: (data: ContractState['data']) => { account: { bytes: Uint8Array } }
  ): VaultAccountReader =>
  async (vault) => {
    const state = await contractStateAt(query, vault);
    if (state === null) return null;
    const read = readLedger ?? (await import('../../contracts/managed-vault/contract/index.js')).ledger;
    let bytes: Uint8Array;
    try {
      bytes = read(state.data).account.bytes;
    } catch (cause) {
      throw new NotAVaultsState(
        'this contract\x27s state could not be read as a vault\x27s, so which company it belongs to is not known',
        { cause }
      );
    }
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
      throw new NotAVaultsState('this vault\x27s pinned account is not thirty-two bytes');
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  };

/**
 * Mounts a company's vault records behind the sign-in and the company check, before the general body parser.
 * A journal grows a line per attempt, so its large body is parsed only for a member of the company.
 */
export const mountVaultRecords = (
  app: express.Express,
  deps: {
    /** The sign-in: sets the person, or answers the request itself. */
    readonly signedIn: express.RequestHandler;
    /** The company check: the company the path names has the signed-in person as a member. */
    readonly member: express.RequestHandler;
    readonly records: VaultRecordsKept;
    readonly accountOf: VaultAccountReader;
    readonly vaultOf: CompanyVaultReader;
    /** Every filing is bound to the key the filer's own seat entry names. */
    readonly mayFileUnder: MayFileUnder;
  }
): void => {
  app.use(
    '/api/accounts/:id/vaults/:vault/records',
    deps.signedIn,
    deps.member,
    express.json({ limit: VAULT_RECORD_BODY_LIMIT })
  );
  app.use('/api/accounts/:id/vault-records', deps.signedIn, deps.member);
  app.use(
    vaultRecordsRoutes({
      records: deps.records,
      mayTouch: signersOfTheVaultsCompany({
        accountOf: deps.accountOf,
        vaultOf: deps.vaultOf,
        mayFileUnder: deps.mayFileUnder
      })
    })
  );
};
