/** What every company vault route reads and the one way it sends, made once per router and handed to each group of routes. */
import express from 'express';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import { z } from 'zod';

import { VAULT } from '../../packages/web-shared/src/vault-standing.js';
import { type Hex, HEX64 } from '../core/crypto.js';
import { saysNothingWasSent } from '../core/jobs.js';
import type { VaultTxArrival } from '../core/ledger.js';
import type { CompanyVault, SealedAccount } from '../core/types.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { CompanyWritesAt } from '../db/company-at.js';
import type { SubmittedTransaction } from '../midnight/account-deploy.js';
import { type AuthorityRead, readContractAuthority } from '../midnight/ledger.js';
import { feeAnswerCodeOf } from '../midnight/sponsor.js';
import { accountCircuitsIn, circuitsRefusal } from '../midnight/vault-circuits.js';
import type { Committee } from '../midnight/vault-committee.js';
import { type ContractAnswer, type FundingFacts, refusalToPutMoneyIn } from '../wiring/vault-funding-gate.js';
import type { CompanyVaultDeps } from './company-vaults.js';
import { companyScopeOf } from './request-scope.js';

export const fold = (h: string): string => h.trim().toLowerCase().replace(/^0x/u, '');

/** A proven transaction on this wire: base64, and never more than the product's proven limit. */
export const VAULT_TX_LIMIT = 1_000_000;

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/**
 * One word for where a vault stands, from what the chain said and why money may not go in: `held-by-committee` is a
 * vault money may go into and out of, whoever holds its rules, since the gate reads no committee.
 */
export type AccountNotReady = 'not-handed-over' | 'not-vouched' | 'unknown';

export function vaultState(
  read: ContractAnswer | AuthorityRead,
  refused: { heldByOthers: boolean; accountNotReady?: AccountNotReady; notStarted?: true } | null
): string {
  if (refused === null) return VAULT.held;
  /* The company's in every other way, and not yet adopted with its first secret: creating it again finishes it. */
  if (refused.notStarted === true) return VAULT.startOwed;
  /* An account still exactly as deployed is a step somebody has not taken yet; any other refusal about the
   * account - other keys, more than one change, circuits this build did not compile - is an alarm. */
  if (refused.accountNotReady === 'not-handed-over') return VAULT.accountNotHandedOver;
  if (refused.accountNotReady === 'not-vouched') return VAULT.accountNotFundable;
  if (refused.accountNotReady === 'unknown') return VAULT.unknown;
  /* A vault the chain could not be asked about is one nothing was decided about, whatever else the refusal carries. */
  if (read.state !== 'answered' && read.state !== 'read')
    return read.state === 'absent' ? VAULT.notOnChain : VAULT.unknown;
  if (!refused.heldByOthers) return VAULT.notFundable;
  return VAULT.heldByOtherKeys;
}

/** What the company vault routes read and how they send, for one router. */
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

  const NO_COMPANY = 'this company has no contract on the chain this service can read, so it has no vaults yet.';
  const ABSENT = 'the chain answered and holds no contract state at this address yet.';

  const authorityOf = (vault: Hex): Promise<AuthorityRead> =>
    readContractAuthority((a) => deps.chain.contractState(a as Hex), vault);

  /*
   * The committee holding the company's account on the chain now, never one this service makes or keeps: null, with why,
   * when the chain does not answer, the account is still held by the temporary key, or no install rule allows it.
   */
  const accountCommittee = async (account: SealedAccount) => {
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
    const service = deps.account.temporaryKey;
    if (
      service !== undefined &&
      held.committee.some((k) => fold(k.tag) === fold(service.tag) && fold(k.value) === fold(service.value))
    ) {
      return {
        company,
        committee: null,
        why: "this company's account is still held by the temporary key this service created it with, so no committee holds it yet."
      };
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

  const theVault = async (req: express.Request, res: express.Response): Promise<CompanyVault | null> => {
    const vault = fold(String(req.params.vault));
    const record = HEX64.test(vault) ? await companyOf(res).read((rows) => rows.getCompanyVault(vault)) : null;
    if (!record || record.accountId !== String(req.params.id)) {
      res.status(404).json({ nothingWasSent: true, error: 'this company has no vault at that address.' });
      return null;
    }
    return record;
  };

  /* Whether this service's record of a contract's creation holds it as born held; never read from the chain. */
  const accountBornHeld = async (at: CompanyWritesAt, address: string): Promise<boolean> => {
    const d = await at.read((rows) => rows.getAccountDeploy());
    return d !== null && fold(d.address) === fold(address);
  };

  /* The account's state and circuits read afresh, once per request: it is the same account for every vault it answers for. */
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
        "no money goes in, because this company's account is not the one this service's build compiled",
        circuits,
        "the account's"
      ),
      bornHeld: await accountBornHeld(at, companyAddress)
    };
  };

  /* Whether money may go into this vault: the facts are read here, and `refusalToPutMoneyIn` decides without a committee. */
  const whyNotFunded = async (
    at: CompanyWritesAt,
    vault: Hex,
    companyAddress: string,
    state?: unknown,
    accountFacts?: { read: ContractAnswer; circuits: string | null; bornHeld: boolean },
    what = 'no money goes into this vault',
    /* The narrower question a vault's start waits on: the vault alone, never a door carrying money. */
    asFar: typeof refusalToPutMoneyIn = refusalToPutMoneyIn
  ): Promise<{
    why: string;
    heldByOthers: boolean;
    accountNotReady?: AccountNotReady;
    notStarted?: true;
    vaultRead: ContractAnswer;
  } | null> => {
    let stateNow = state;
    let vaultRead: ContractAnswer = { state: 'answered' };
    if (stateNow === undefined) {
      try {
        stateNow = await deps.chain.contractState(vault);
      } catch (e) {
        /* An unanswered read goes to the gate as a chain that could not be asked: a screen shows a question, not an alarm. */
        vaultRead = {
          state: 'unreachable',
          why: `the chain could not be asked: ${messageOf(e)}`
        };
        stateNow = null;
      }
    }
    if (vaultRead.state === 'answered' && (stateNow === null || stateNow === undefined))
      vaultRead = { state: 'absent', why: ABSENT };
    let pinned: string | null;
    let started = false;
    try {
      const start = deps.chain.startingLedgerOf(stateNow);
      pinned = start.account;
      started = start.started;
    } catch {
      pinned = null;
    }
    const record = await at.read((rows) => rows.getCompanyVault(vault));
    const acc = accountFacts ?? (await accountFactsOf(at, companyAddress as Hex));
    const vaultKeys = await deps.verifierKeys();
    const facts: FundingFacts = {
      label: vault,
      what,
      vault: vaultRead,
      vaultCircuits: circuitsRefusal(stateNow, vaultKeys, 'this vault is not funded'),
      pinnedAccount: pinned,
      started,
      companyAccount: companyAddress,
      account: acc.read,
      accountCircuits: acc.circuits,
      bornHeld: { vault: record?.bornHeld === true, account: acc.bornHeld }
    };
    const refused = asFar(facts);
    return refused === null ? null : { ...refused, vaultRead };
  };

  /* The gate before money goes into or out of a vault: the account and company, or the 409 refusal sent and null. */
  const fundable = async (res: express.Response, record: CompanyVault, what?: string) => {
    const account = await accountOf(res);
    const company = await deps.company(account.id);
    if (company === null) {
      res.status(409).json({ nothingWasSent: true, error: `${NO_COMPANY} Nothing was sent.` });
      return null;
    }
    /* READ FROM THE CHAIN, NOW, AND NEVER FROM THE RECORD. */
    const refused = await whyNotFunded(companyOf(res), record.vault, company.address, undefined, undefined, what);
    if (refused !== null) {
      res.status(409).json({ nothingWasSent: true, error: refused.why });
      return null;
    }
    return { account, company };
  };

  const txFrom = (req: express.Request, res: express.Response): Uint8Array | null => {
    const body = z.object({ tx: z.string().min(1).max(VAULT_TX_LIMIT) }).safeParse(req.body);
    if (!body.success) {
      res
        .status(400)
        .json({ nothingWasSent: true, error: 'this request carries no transaction to send. Nothing was sent.' });
      return null;
    }
    return new Uint8Array(Buffer.from(body.data.tx, 'base64'));
  };

  const send = async (
    res: express.Response,
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    outcome: {
      readonly mayHaveLanded?: () => Promise<void>;
      readonly nothingSent?: () => Promise<void>;
      readonly started?: () => Promise<void>;
    } = {}
  ) => {
    if (typeof deps.ledger.sendVault !== 'function') {
      await outcome.nothingSent?.();
      res
        .status(503)
        .json({ nothingWasSent: true, error: 'this deployment does not send transactions, so nothing was sent.' });
      return null;
    }
    try {
      return await deps.ledger.sendVault(
        accountId,
        what,
        arrival,
        bytes,
        check,
        arrival === 'finished-by-the-depositor' ? deps.readers.finished : deps.readers.proven,
        { started: outcome.started }
      );
    } catch (e: unknown) {
      const nothing = saysNothingWasSent(e);
      /* A code rides only on a nothing-sent answer: a 502 may have landed, and no page may say otherwise. */
      const code = nothing ? feeAnswerCodeOf(e) : null;
      /* What a send that may have landed leaves behind is written before the answer, so a read after the answer sees it. */
      if (nothing) await outcome.nothingSent?.();
      else {
        try {
          await outcome.mayHaveLanded?.();
        } catch (unrecorded: unknown) {
          res.status(502).json({
            nothingWasSent: false,
            error:
              `${messageOf(e)} What was sent may have landed, and this service could not record it ` +
              `(${messageOf(unrecorded)}): look on the chain before sending it again.`
          });
          return null;
        }
      }
      res.status(nothing ? 422 : 502).json({
        nothingWasSent: nothing,
        error: messageOf(e),
        ...(code ? { code } : {})
      });
      return null;
    }
  };

  /* How long a transaction sent from here could still land: its time to live. */
  const HANDOVER_LIFETIME_MS = 30 * 60_000;

  return {
    deps,
    now,
    guard,
    companyOf,
    accountOf,
    NO_COMPANY,
    accountCommittee,
    theVault,
    authorityOf,
    accountFactsOf,
    whyNotFunded,
    fundable,
    txFrom,
    send,
    HANDOVER_LIFETIME_MS
  };
}

export type CompanyVaultReads = ReturnType<typeof companyVaultReads>;

export { HEX64 };
