/** The wallet reads a company's label, and who holds its account and vaults, off the chain over its own indexer
 * connection, so a label and address a page names together are checked; a read that fails is never an answer. */
import { ContractState } from '@midnightntwrk/ledger-v9';
import { countIn } from 'midnight-identity/profile/account-count';
import {
  governanceInAccountState,
  holdersInAccountState,
  seatsInAccountState,
  vaultsInAccountState
} from 'midnight-identity/profile/account-state';
import type { ChainRead, ContractOnTheChain } from 'midnight-identity/profile/committee-sign';
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';
import {
  COMPANY_LABEL_ENTRY,
  companyLabelOf,
  readAccountAddress,
  readVaultAddress
} from 'midnight-identity/profile/company-label';
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { authorityIn } from 'midnight-identity/profile/contract-authority';
import type {
  AccountGovernance,
  AccountHolders,
  AccountPaymentFacts,
  AccountRoleEntry,
  AccountSeats,
  VaultHolders
} from 'midnight-identity/profile/records-key';
import type { Ledger } from 'vaults-contracts/account';
import type { Ledger as VaultLedger } from 'vaults-contracts/vault';
import { foundingSealIn } from 'vaults-core/midnight/founding-seal.js';
import { wrapsSealedTo } from 'vaults-core/midnight/pay-key-wraps.js';
import { assertVaultLedgerIsThisBuilds } from 'vaults-core/midnight/vault-ledger-shape.js';

export { holdersInAccountState, seatsInAccountState };

/* The compiled account contract's own `ledger()` over a state's bytes, once the runtime and the contract have loaded. */
async function accountDecoder(): Promise<(serialized: Uint8Array) => Ledger> {
  const [runtime, account] = await Promise.all([
    import('@midnight-ntwrk/compact-runtime'),
    import('vaults-contracts/account')
  ]);
  return (serialized) => account.ledger(runtime.ContractState.deserialize(serialized).data);
}

/** An account's fields as the compiled account contract's own `ledger()` decodes them from its state's bytes. */
export async function accountFieldsIn(serialized: Uint8Array): Promise<Ledger> {
  return (await accountDecoder())(serialized);
}

const NOT_A_VAULT = "that contract's state is not laid out as a company's vault.";

/** A vault's fields as the compiled vault contract's own `ledger()` decodes them, once its state has this build's shape.
 * @throws Error when the bytes are not a vault's state as this build lays it out */
export async function vaultFieldsIn(serialized: Uint8Array): Promise<VaultLedger> {
  const [runtime, vault] = await Promise.all([
    import('@midnight-ntwrk/compact-runtime'),
    import('vaults-contracts/vault')
  ]);
  const state = runtime.ContractState.deserialize(serialized);
  try {
    await assertVaultLedgerIsThisBuilds(state);
  } catch (cause) {
    throw new Error(NOT_A_VAULT, { cause });
  }
  return vault.ledger(state.data);
}

/** Who holds the account as this wallet read it, in the same answer as the label: the one copy no service handed over. */
export type SeatsOnChain = AccountSeats;

export type LabelOnAccount =
  /** The account carries this label. In the same answer: who holds it, and what it asks for, null where that did not read. */
  | {
      readonly of: 'carries';
      readonly label: CompanyLabel;
      readonly seats?: SeatsOnChain;
      readonly governance?: AccountGovernance | null;
    }
  /** The indexer knows no contract at that address. */
  | { readonly of: 'no-account' }
  /** A contract is there and carries no label: not a company's account as this product deploys one. */
  | { readonly of: 'no-label' }
  /** The read did not come back, or came back as something that is not a contract's state. */
  | { readonly of: 'unreadable'; readonly why: string };

const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
const ENTRY = bytesOf(COMPANY_LABEL_ENTRY);
const hexOf32 = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The label an account's fields carry, or null when they carry none. */
export function labelInAccountState(fields: Pick<Ledger, 'signerRoles'>): CompanyLabel | null {
  if (!fields.signerRoles.member(ENTRY)) return null;
  const value = fields.signerRoles.lookup(ENTRY);
  return value.every((b) => b === 0) ? null : companyLabelOf(value);
}

/** What an account's fields record about payments: the `asked` entries it and `before` hold, every epoch with its link,
 * the wraps sealed to `leaf`, every proposal open, and how many entries its record of payments holds. */
export function paymentsInAccountState(
  fields: Pick<Ledger, 'movements' | 'payKeyEpochs' | 'proposals' | 'seatWraps'>,
  asked: readonly string[],
  before: Pick<Ledger, 'movements'> | null = null,
  leaf: string | null = null
): AccountPaymentFacts {
  const epochs = Array.from({ length: countIn(fields.payKeyEpochs.size()) }, (_, e) =>
    fields.payKeyEpochs.lookup(BigInt(e))
  );
  return Object.freeze({
    payKeyCommitments: Object.freeze(epochs.map((e) => hexOf32(e.commitment))),
    payKeyLinks: Object.freeze(epochs.map((e) => hexOf32(e.earlier))),
    payKeyWraps: Object.freeze(leaf === null ? [] : wrapsSealedTo(fields, bytesOf(leaf))),
    held: Object.freeze(asked.filter((e) => fields.movements.member(bytesOf(e)))),
    heldBefore: Object.freeze(before === null ? [] : asked.filter((e) => before.movements.member(bytesOf(e)))),
    openRounds: Object.freeze([...fields.proposals].map(([id]) => hexOf32(id)).sort()),
    entries: countIn(fields.movements.size())
  });
}

export async function predecessorFieldsOf(
  fields: Pick<Ledger, 'predecessor'>,
  read: ContractStateHex
): Promise<Ledger | null> {
  if (fields.predecessor.every((b) => b === 0)) return null;
  const hex = await read(hexOf32(fields.predecessor));
  if (hex === null)
    throw new Error('the account this one replaces is not on the chain, so no payment it made can be checked.');
  return accountFieldsIn(bytesOf(hex));
}

export function rolesInAccountState(
  fields: Pick<Ledger, 'signerRoles'>,
  asked: readonly string[]
): readonly AccountRoleEntry[] {
  return Object.freeze(
    asked.map((key) => {
      const entry = bytesOf(key);
      const value = fields.signerRoles.member(entry) ? hexOf32(fields.signerRoles.lookup(entry)) : null;
      return Object.freeze({ key, value });
    })
  );
}

/** Who holds a vault and the account its constructor pinned it to, from its serialised state.
 * @throws Error when the bytes are not a vault's state, or `authorityIn` refuses its authority */
export async function vaultInState(vault: VaultAddress, serialized: Uint8Array): Promise<VaultHolders> {
  const { account, authority } = vaultPartsIn(serialized, await vaultFieldsIn(serialized));
  return Object.freeze({
    vault: String(vault),
    account,
    committee: authority.committee,
    threshold: authority.threshold
  });
}

/** The account a vault's state is pinned to and its authority, each read once; throws as `vaultInState` says. */
function vaultPartsIn(
  serialized: Uint8Array,
  fields: Pick<VaultLedger, 'account'>
): { readonly account: string; readonly authority: ContractAuthority } {
  const account = fields.account.bytes;
  if (account.every((b) => b === 0)) throw new Error(NOT_A_VAULT);
  const authority = authorityIn(ContractState.deserialize(serialized));
  if ('why' in authority) throw new Error(NOT_A_VAULT.slice(0, -1) + ': ' + authority.why);
  return { account: hexOf32(account), authority };
}

/** One contract a committee ask names, judged as the account only at `account`'s address and as a vault anywhere else,
 * never by what a page calls it. @throws Error when the bytes are not laid out as that contract is */
export function contractInState(
  address: string,
  account: AccountAddress,
  serialized: Uint8Array,
  fields: Pick<Ledger, 'vaults' | 'retiredAt'> | Pick<VaultLedger, 'account'>
): ContractOnTheChain {
  if (address === account) {
    if (!('vaults' in fields)) throw new Error("the company's account was read without its fields.");
    const authority = authorityIn(ContractState.deserialize(serialized));
    if ('why' in authority)
      throw new Error("that contract's state is not laid out as a company's account: " + authority.why);
    return Object.freeze({
      of: 'read',
      committee: authority.committee,
      threshold: authority.threshold,
      counter: authority.counter,
      pinnedTo: null,
      vaults: vaultsInAccountState(fields)
    });
  }
  if ('vaults' in fields) throw new Error(NOT_A_VAULT);
  const { account: pinnedTo, authority } = vaultPartsIn(serialized, fields);
  return Object.freeze({
    of: 'read',
    committee: authority.committee,
    threshold: authority.threshold,
    counter: authority.counter,
    pinnedTo
  });
}

/** Reads every contract at `addresses` for a committee ask about `account`. Never throws: a read that fails is
 * `unreadable`, and nothing is signed for it. */
export async function contractsOnChain(
  account: AccountAddress,
  addresses: readonly string[],
  read: ContractStateHex
): Promise<ChainRead> {
  const out = new Map<string, ContractOnTheChain>();
  await Promise.all(
    addresses.map(async (raw) => {
      const address = raw.toLowerCase();
      try {
        const hex = await read(address);
        if (hex === null) {
          out.set(address, { of: 'unreadable', why: 'the indexer holds no contract at that address.' });
          return;
        }
        const bytes = bytesOf(hex);
        const fields = address === account ? await accountFieldsIn(bytes) : await vaultFieldsIn(bytes);
        out.set(address, contractInState(address, account, bytes, fields));
      } catch (e) {
        out.set(address, { of: 'unreadable', why: e instanceof Error ? e.message : 'the read did not come back.' });
      }
    })
  );
  return out;
}

export type VaultOnChain =
  /** The vault exists; who holds it and the account it is pinned to, as read. */
  | { readonly of: 'read'; readonly holders: VaultHolders }
  /** The indexer knows no contract at that address. */
  | { readonly of: 'no-vault' }
  /** The read did not come back, or came back as something that is not a vault's state. */
  | { readonly of: 'unreadable'; readonly why: string };

/** Reads who holds the vault at `vault`. Never throws: a failed read is `unreadable`. */
export async function vaultOnChain(vault: VaultAddress, read: ContractStateHex): Promise<VaultOnChain> {
  if (readVaultAddress(vault) === null) return { of: 'unreadable', why: "that is not a vault's address." };
  let hex: string | null;
  try {
    hex = await read(vault);
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the read did not come back.' };
  }
  if (hex === null) return { of: 'no-vault' };
  try {
    return { of: 'read', holders: await vaultInState(vault, bytesOf(hex)) };
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the state did not read.' };
  }
}

/** What the read goes through: the indexer's own answer for one contract, as hex, or null. */
export type ContractStateHex = (address: string) => Promise<string | null>;

const QUERY = 'query ($address: HexEncoded!) { contract(address: $address) { state } }';

/** The read through one indexer: the screens pass the one this wallet reads its own balance from. */
export const fromIndexerAt =
  (indexerUri: string): ContractStateHex =>
  async (account) => {
    const response = await fetch(indexerUri, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { address: account } })
    });
    if (!response.ok) throw new Error(`the indexer answered ${response.status}.`);
    const body: unknown = await response.json();
    if (!isRecord(body) || body.errors !== undefined) throw new Error('the indexer refused the read.');
    const contract = isRecord(body.data) ? body.data.contract : undefined;
    const state = isRecord(contract) ? contract.state : undefined;
    /* An action that left no state is not a contract this read can say anything about: no contract, not unreadable. */
    if (state === undefined || state === null || state === '') return null;
    if (typeof state !== 'string' || !/^([0-9a-fA-F]{2})+$/u.test(state))
      throw new Error('the indexer answered with something that is not a state.');
    return state;
  };

/** What the read of a deploy goes through: the state the contract's deploy left, as hex, or null when the indexer has none. */
export type DeployStateHex = (account: AccountAddress) => Promise<string | null>;

const DEPLOY_QUERY =
  'query ($address: HexEncoded!) { contract(address: $address) { actions(type: DEPLOY, limit: 1) { state } } }';

/** The read of a contract's deploy through one indexer: a contract is deployed once, so its one deploy action is it. */
export const deployFromIndexerAt =
  (indexerUri: string): DeployStateHex =>
  async (account) => {
    const response = await fetch(indexerUri, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: DEPLOY_QUERY, variables: { address: account } })
    });
    if (!response.ok) throw new Error(`the indexer answered ${response.status}.`);
    const body: unknown = await response.json();
    if (!isRecord(body) || body.errors !== undefined) throw new Error('the indexer refused the read.');
    const contract = isRecord(body.data) ? body.data.contract : undefined;
    if (contract === undefined || contract === null) return null;
    const actions = isRecord(contract) ? contract.actions : undefined;
    if (!Array.isArray(actions) || actions.length !== 1)
      throw new Error("the indexer did not answer with the account's one deploy.");
    const only: unknown = actions[0];
    const state = isRecord(only) ? only.state : undefined;
    if (typeof state !== 'string' || !/^([0-9a-fA-F]{2})+$/u.test(state))
      throw new Error('the indexer answered with something that is not a state.');
    return state;
  };

/** The one seat an account's deploy seated and the committee that held it, which stay the founding signer's whoever
 * comes after. @throws Error for another label, not exactly one seat, or no committee */
export function foundingInDeployState(
  serialized: Uint8Array,
  fields: Pick<Ledger, 'signerRoles' | 'signerLeaves'>,
  label: CompanyLabel
): {
  readonly seat: string;
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
} {
  if (labelInAccountState(fields) !== label)
    throw new Error("the account's deploy does not carry this company's label.");
  const { seats, committee } = seatsInAccountState(serialized, fields);
  if (seats.length !== 1) throw new Error("the account's deploy did not seat exactly one signer.");
  if (committee.length === 0) throw new Error("the account's deploy was held by no committee.");
  return { seat: seats[0]!, committee };
}

/** A reader of the label an account's state carries, made once the compiled account contract has loaded. */
export async function labelReader(): Promise<(serialized: Uint8Array) => CompanyLabel | null> {
  const fieldsOf = await accountDecoder();
  return (serialized) => labelInAccountState(fieldsOf(serialized));
}

/** The key the account keeps a policy change's approvals under, as the account's own `policyBarKey` makes it. */
export type PolicyBarKeyRead = () => Promise<string>;

/** The account's own `policyBarKey`, run in this wallet from the compiled contract it already loads. */
export const barKeyOfTheContract: PolicyBarKeyRead = async () => {
  const account = await import('vaults-contracts/account');
  return hexOf32(account.pureCircuits.policyBarKey());
};

/** What the account asks for, or null: a number that does not read holds back neither the label nor who holds it. */
async function governanceIn(
  fields: Pick<Ledger, 'threshold' | 'thresholds'>,
  barKey: PolicyBarKeyRead
): Promise<AccountGovernance | null> {
  try {
    return governanceInAccountState(fields, await barKey());
  } catch {
    // Not known is an answer here: a deposit says it could not be read.
    return null;
  }
}

/** Reads the label the account at `account` carries. Never throws: a failed read is `unreadable`. */
export async function labelOnAccount(
  account: AccountAddress,
  read: ContractStateHex,
  barKey: PolicyBarKeyRead = barKeyOfTheContract
): Promise<LabelOnAccount> {
  if (readAccountAddress(account) === null) return { of: 'unreadable', why: "that is not an account's address." };
  let hex: string | null;
  try {
    hex = await read(account);
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the read did not come back.' };
  }
  if (hex === null) return { of: 'no-account' };
  try {
    const bytes = bytesOf(hex);
    const fields = await accountFieldsIn(bytes);
    const label = labelInAccountState(fields);
    if (label === null) return { of: 'no-label' };
    const seats = seatsInAccountState(bytes, fields);
    return { of: 'carries', label, seats, governance: await governanceIn(fields, barKey) };
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the state did not read.' };
  }
}

/** Whether what was read lets a screen give or sign anything for `label` on that account. */
export const accountCarries = (read: LabelOnAccount, label: CompanyLabel): boolean =>
  read.of === 'carries' && read.label === label;

export type HoldersOnChain =
  /** The account carries this label; who holds it, with the payments and roles asked about, read in one answer. */
  | {
      readonly of: 'read';
      readonly holders: AccountHolders;
      /** Whether the founding seat's sealing key and its wrap of the pay key are both on the account. */
      readonly foundingSealed: boolean;
      /** The account's record of payments, read with the holders, answering any entries asked of it. */
      readonly payments?: (asked: readonly string[], leaf?: string) => AccountPaymentFacts;
      /** What the account holds under the entries of its map of roles asked about, when any were. */
      readonly roles?: readonly AccountRoleEntry[];
    }
  | { readonly of: 'no-account' }
  /** A contract is there and does not carry this label: not this company's account. */
  | { readonly of: 'other-label' }
  | { readonly of: 'unreadable'; readonly why: string };

/** Reads who holds the account at `account`, which must carry `label`, with the seat its deploy seated. Never throws. */
export async function holdersOnChain(
  account: AccountAddress,
  label: CompanyLabel,
  read: ContractStateHex,
  readDeploy: DeployStateHex,
  /** Whether to read the account's record of payments in the same answer. */
  payments = false,
  /** Entries of the account's map of roles to say what it holds under, read in the same answer. */
  roles?: readonly string[],
  barKey: PolicyBarKeyRead = barKeyOfTheContract
): Promise<HoldersOnChain> {
  if (readAccountAddress(account) === null) return { of: 'unreadable', why: "that is not an account's address." };
  let hex: string | null;
  let deployHex: string | null;
  let key: string;
  try {
    [hex, deployHex, key] = await Promise.all([read(account), readDeploy(account), barKey()]);
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the read did not come back.' };
  }
  if (hex === null) return { of: 'no-account' };
  try {
    const bytes = bytesOf(hex);
    const fields = await accountFieldsIn(bytes);
    if (labelInAccountState(fields) !== label) return { of: 'other-label' };
    /* An account the indexer holds a state for and no deploy is not one this wallet can say who founded. */
    if (deployHex === null) return { of: 'unreadable', why: 'the indexer holds no deploy for that account.' };
    const deployBytes = bytesOf(deployHex);
    const founding = foundingInDeployState(deployBytes, await accountFieldsIn(deployBytes), label);
    const holders = {
      ...holdersInAccountState(bytes, fields, key),
      founding: founding.seat,
      foundingCommittee: founding.committee
    };
    const { pureCircuits } = await import('vaults-contracts/account');
    const before = payments ? await predecessorFieldsOf(fields, read) : null;
    return {
      of: 'read',
      holders,
      foundingSealed: foundingSealIn(fields, bytesOf(founding.seat), pureCircuits.retiredSeatKeyOf).sealed,
      ...(payments
        ? { payments: (asked: readonly string[], leaf?: string) => paymentsInAccountState(fields, asked, before, leaf) }
        : {}),
      ...(roles === undefined ? {} : { roles: rolesInAccountState(fields, roles) })
    };
  } catch (e) {
    return { of: 'unreadable', why: e instanceof Error ? e.message : 'the state did not read.' };
  }
}
