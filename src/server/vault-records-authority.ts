/**
 * Who may read and file a vault's sealed records: the signers of the company whose account the vault's ledger pins on
 * the chain. Every other answer is no, and a chain that cannot be read is thrown, never answered as a no.
 */
import type { ContractState } from '@midnight-ntwrk/compact-runtime';
import type { PublicDataProvider } from '@midnight-ntwrk/midnight-js-types';
import express from 'express';

import type { Hex } from '../core/crypto.js';
import { contractStateAt } from '../midnight/contract-state-at.js';
import type { WireRecord } from '../midnight/sealed-record-wire.js';
import {
  type MayTouchVaultRecords,
  VAULT_RECORD_BODY_LIMIT,
  type VaultRecordsKept,
  vaultRecordsRoutes
} from './vault-records-route.js';

/** The account a vault's ledger is pinned to, read from the chain; `null` when the chain has no such vault. */
export type VaultAccountReader = (vault: Hex) => Promise<Hex | null>;

/** What this product's store says about a company, as this decision needs it. */
export interface CompanyRoster {
  readonly id: string;
  readonly contractAddress?: string | null;
  /** The people who are active signers of the company. */
  readonly memberUserIds: readonly string[];
}

/** A contract state the chain holds and the vault's ledger cannot read: not a vault. */
export class NotAVaultsState extends Error {}

const HEX64 = /^[0-9a-f]{64}$/u;
const fold = (h: string): string => h.trim().toLowerCase().replace(/^0x/u, '');

/** Whether the seat directory of `companyId` holds a seat of `person` whose filing key is `filer`, held now. */
export type MayFileUnder = (companyId: string, person: string, filer: Hex) => boolean | Promise<boolean>;

/**
 * Who may touch which vault's records, from the chain's pin, the rosters and the seat directory: the pin is read once per
 * answer, since a member of the vault's company may read every record of it.
 */
export const signersOfTheVaultsCompany =
  (deps: {
    readonly accountOf: VaultAccountReader;
    readonly companies: () => readonly CompanyRoster[] | Promise<readonly CompanyRoster[]>;
    /** The key the filing was signed with: a person files only under the key their own seat's entry names. */
    readonly mayFileUnder: MayFileUnder;
  }): MayTouchVaultRecords =>
  async (person: string, vault: string, _records: readonly WireRecord[], act, filer?: Hex, ofCompany?: string) => {
    if (typeof person !== 'string' || person.length === 0) return false;
    if (!HEX64.test(vault)) return false;
    if (act === 'file' && (typeof filer !== 'string' || !HEX64.test(filer))) return false;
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
    const matches = (await deps.companies()).filter(
      (c) => typeof c.contractAddress === 'string' && fold(c.contractAddress) === fold(pinned)
    );
    /* Two companies claiming one account is this store disagreeing with itself; nobody is let in on it. */
    if (matches.length !== 1) return false;
    const company = matches[0]!;
    if (ofCompany !== undefined && company.id !== ofCompany) return false;
    if (!company.memberUserIds.includes(person)) return false;
    if (act !== 'file') return true;
    return deps.mayFileUnder(company.id, person, fold(filer!) as Hex);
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
 * Mounts a vault's sealed records behind the sign-in. Mounted before the general body parser: a journal grows by a line
 * per attempt, and parsing its body only after the sign-in keeps a stranger from making this server read a large one.
 */
export const mountVaultRecords = (
  app: express.Express,
  deps: {
    /** The sign-in: sets the person, or answers the request itself. */
    readonly signedIn: express.RequestHandler;
    readonly records: VaultRecordsKept;
    readonly accountOf: VaultAccountReader;
    readonly companies: () => readonly CompanyRoster[] | Promise<readonly CompanyRoster[]>;
    /** Every filing is bound to the key the filer's own seat entry names. */
    readonly mayFileUnder: MayFileUnder;
  }
): void => {
  app.use('/api/vaults', deps.signedIn, express.json({ limit: VAULT_RECORD_BODY_LIMIT }));
  app.use('/api/accounts/:id/vault-records', deps.signedIn);
  app.use(
    vaultRecordsRoutes({
      records: deps.records,
      mayTouch: signersOfTheVaultsCompany({
        accountOf: deps.accountOf,
        companies: deps.companies,
        mayFileUnder: deps.mayFileUnder
      })
    })
  );
};
