/** What every company vault route reads, made once per router and handed to each group of routes. */
import type { SignatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import express from 'express';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import { bare, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type AuthorityRead, readContractAuthority } from 'vaults-core/midnight/ledger.js';
import { accountCircuitsIn, circuitsRefusal } from 'vaults-core/midnight/vault-circuits.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';

import type { CompanyWritesAt } from '../db/company-at.js';
import type { CompanyVaultDeps } from './company-vaults.js';
import { companyScopeOf } from './request-scope.js';
import { superAdminOrMember } from './super-admin-guard.js';

/** The vaults a company's account lists on the chain, or why they could not be read. */
export type VaultsListed =
  { readonly of: 'read'; readonly addresses: readonly string[] } | { readonly of: 'unread'; readonly why: string };

export { bare as fold };

/** A proven transaction on this wire: base64, and never more than the product's proven limit. */
export const VAULT_TX_LIMIT = 1_000_000;

/** Whether the chain answered for a contract's state: `absent` when it holds nothing there, `unreachable` when it could not be asked. */
type ContractAnswer =
  { readonly state: 'answered' } | { readonly state: 'absent' | 'unreachable'; readonly why: string };

/** The address the ledger pays a public coin's change to, by its owner's key. */
const ownersAddress = async (): Promise<(owner: SignatureVerifyingKey) => string> =>
  (await import('@midnightntwrk/ledger-v9')).addressFromKey;

/** What the company vault routes read, for one router. */
export function companyVaultReads(deps: CompanyVaultDeps) {
  const now = deps.now ?? (() => new Date());
  const guard = [deps.signedIn, express.json({ limit: '4mb' }), deps.member];

  /** The company the request's check admitted it to, read under that check's scope. */
  const companyOf = (res: express.Response): CompanyWritesAt => deps.store.at(companyScopeOf(res));

  const accountOf = async (res: express.Response): Promise<SealedAccount> => {
    const a = await companyOf(res).read((rows) => rows.getAccount());
    if (!a) throw new Error('account not found');
    return a;
  };

  const HELD_BY_A_KEY_NOT_KNOWN =
    "this company's account is held by a key that is not known to be your super admins': this service did not read the " +
    'account at its creation as held by its founding signer, and that one key alone can change its rules.';
  const NO_COMPANY = 'this company has no contract on the chain this service can read, so it has no vaults yet.';
  const ABSENT = 'the chain answered and holds no contract state at this address yet.';

  const authorityOf = (vault: Hex): Promise<AuthorityRead> =>
    readContractAuthority((a) => deps.chain.contractState(a as Hex), vault);

  /*
   * Whether this service recorded the account's creation, in which case the account was held by its founding signer
   * from the start. The chain is not read for this.
   */
  const accountBornHeld = async (at: CompanyWritesAt, address: string): Promise<boolean> => {
    const d = await at.read((rows) => rows.getAccountDeploy());
    return d !== null && bare(d.address) === bare(address);
  };

  /* The committee holding the account on the chain now; this service never makes or keeps one. Null, with the reason,
   * when the chain is silent, one unnamed key holds it, or the rules for installing one forbid it. */
  const accountCommittee = async (at: CompanyWritesAt, account: SealedAccount) => {
    const company = await deps.company(account.id);
    if (company === null) return { company: null, committee: null, why: NO_COMPANY };
    const read = await authorityOf(company.address);
    if (read.state !== 'read') {
      return {
        company,
        committee: null,
        why: `the chain could not be asked who holds this company's account (${read.why}).`
      };
    }
    const held: Committee = {
      committee: read.authority.committee.map((k) => ({ tag: k.tag, value: k.value })),
      threshold: read.authority.threshold
    };
    /*
     * The account was not recorded here as made on its founding signer's device, and one key holds it. This service
     * cannot know whose key that is.
     */
    if (held.committee.length === 1 && !(await accountBornHeld(at, company.address))) {
      return { company, committee: null, why: HELD_BY_A_KEY_NOT_KNOWN };
    }
    const notInstallable = whyNotInstallable(held);
    if (notInstallable !== null) {
      return {
        company,
        committee: null,
        why: `what holds this company's account on the chain is not a committee a vault is held by: ${notInstallable}`
      };
    }
    return { company, committee: held, why: null };
  };

  /*
   * Every vault the company's account lists on the chain, which is the only thing that makes a vault the company's
   * here. If the list could not be read, the answer says so and never says there are none.
   */
  const listedVaults = async (companyAddress: Hex): Promise<VaultsListed> => {
    if (deps.chain.accountVaults === undefined) return { of: 'unread', why: 'it is not read here' };
    try {
      const vaults = (await deps.chain.accountVaults(companyAddress)).map(bare);
      return {
        of: 'read',
        addresses: [...new Set(vaults)].filter((v) => HEX64.test(v) && v !== bare(companyAddress))
      };
    } catch (e) {
      return { of: 'unread', why: messageOf(e) };
    }
  };

  /* Which of this company's contracts an address is, read from the chain: the account, or a vault the account lists. */
  const contractOf = async (
    companyAddress: string,
    address: string
  ): Promise<{ contract: 'account' | 'vault'; label: string } | string> => {
    if (bare(address) === bare(companyAddress)) return { contract: 'account', label: "the company's account" };
    const listed = await listedVaults(companyAddress as Hex);
    if (listed.of === 'unread')
      return `the chain could not be asked which vaults the company has (${listed.why}). Try again in a minute.`;
    return listed.addresses.includes(bare(address))
      ? { contract: 'vault', label: `vault ${address}` }
      : "this company has no contract at that address: the company's account does not list a vault there on the chain.";
  };

  /* A member, or a super admin whose signed request names a key on the committee holding the account, or joining it. */
  const superAdminOrMemberHere = superAdminOrMember({
    member: deps.member,
    store: deps.store,
    companyAddress: async (id) => (await deps.company(id))?.address ?? null,
    authorityOf
  });

  /*
   * The account's state and circuits, read afresh once per request: whether it runs this build's circuits, and whether
   * its creation was recorded here.
   */
  const accountFactsOf = async (
    at: CompanyWritesAt,
    companyAddress: Hex
  ): Promise<{ read: ContractAnswer; circuits: string | null; bornHeld: boolean }> => {
    let state: unknown;
    try {
      state = await deps.chain.contractState(companyAddress);
    } catch (e) {
      return {
        read: {
          state: 'unreachable',
          why: `the chain could not be asked: ${messageOf(e)}`
        },
        circuits: null,
        bornHeld: await accountBornHeld(at, companyAddress)
      };
    }
    if (state === null || state === undefined) {
      return {
        read: { state: 'absent', why: ABSENT },
        circuits: null,
        bornHeld: await accountBornHeld(at, companyAddress)
      };
    }
    const circuits = accountCircuitsIn(state, deps.account.circuits);
    const keys = await deps.account.verifierKeys(circuits);
    return {
      read: { state: 'answered' },
      circuits: circuitsRefusal(
        state,
        keys,
        "no vault is made, because this company's account is not the one this service's build compiled",
        circuits,
        "the account's"
      ),
      bornHeld: await accountBornHeld(at, companyAddress)
    };
  };

  return {
    deps,
    listedVaults,
    contractOf,
    superAdminOrMemberHere,
    ownersAddress,
    now,
    guard,
    companyOf,
    accountOf,
    NO_COMPANY,
    accountCommittee,
    authorityOf,
    accountFactsOf
  };
}

export type CompanyVaultReads = ReturnType<typeof companyVaultReads>;

export { HEX64 };
