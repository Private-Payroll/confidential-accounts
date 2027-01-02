/**
 * The kinds of transaction the fee route pays for. Each is checked against what the chain says before any payer is
 * asked.
 */
import type * as LedgerV9 from '@midnightntwrk/ledger-v9';
import type { MaintenanceUpdate } from '@midnightntwrk/ledger-v9';
import {
  operationsFromContractState,
  type ReleasedKeysAnswer,
  releasedVersionOf
} from 'midnight-identity/profile/contract-keys';
import type { ReleasedContract } from 'midnight-identity/wallet/released-versions';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { nameOf, type SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { signaturesThatCount } from 'vaults-core/midnight/company-authority.js';
import { readVaultDeploy, refusalForCommitteeChange } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { refusalForDeposit, refusalForPublicDeposit } from 'vaults-core/wiring/deposit-submission.js';
import type { FeeKind } from 'vaults-core/wiring/paid-for-kinds.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from 'vaults-core/wiring/proven-submission.js';
import { isListedRegistry, registryPutRefusal } from 'vaults-core/wiring/registry-call-checks.js';
import { seatCallRefusal } from 'vaults-core/wiring/seat-call-checks.js';
import { type VaultCallKind, vaultCallRefusal } from 'vaults-core/wiring/vault-call-checks.js';

import type { CompanyWritesAt } from '../db/company-at.js';
import { creationChecks } from './account-creation-checks.js';
import { type CompanyVaultReads, fold, HEX64 } from './company-vault-reads-and-sends.js';

/**
 * Why no fee is paid for a transaction. Status 503 means the chain could not be asked, and says nothing about the
 * transaction itself.
 */
export interface NotPaidFor {
  readonly status: 409 | 422 | 503;
  readonly error: string;
}

type Company = NonNullable<Awaited<ReturnType<CompanyVaultReads['deps']['company']>>>;

/** What a kind is judged with: the company as the chain holds it, and its rows for the kinds that read one. */
export interface Asked {
  readonly tx: SubmittedTransaction;
  /**
   * The company's account as the chain holds it. Null until the account is on the chain, and until then only the
   * company's creation is paid for.
   */
  readonly company: Company | null;
  /** The company's rows; absent for a person who is no member yet. */
  readonly rows: CompanyWritesAt | null;
  readonly account: SealedAccount | null;
}

/** What every kind but a creation is judged with: the account is on the chain. */
type OnChain = Asked & { readonly company: Company };

const refused = (error: string): NotPaidFor => ({ status: 422, error });
const unread = (what: string, e: unknown): NotPaidFor => ({
  status: 503,
  error: `the chain could not be asked ${what} (${messageOf(e)}). Nothing was sent; try again.`
});
const orRefused = (why: string | null): NotPaidFor | null => (why === null ? null : refused(why));

const actionsOf = (tx: SubmittedTransaction) => [...(tx.intents?.values() ?? [])].flatMap((intent) => intent.actions);

/** The one vault a transaction acts on: the only contract it calls beside the company's account, or null. */
const theVaultIn = (tx: SubmittedTransaction, account: string): string | null => {
  const called = new Set(actionsOf(tx).map((action) => fold(String(action.address))));
  called.delete(fold(account));
  const [vault, ...more] = called;
  return vault !== undefined && more.length === 0 && HEX64.test(vault) ? vault : null;
};

/** The one update a committee change carries: the contract it changes and the committee it installs, or null. */
const theChangeIn = (tx: SubmittedTransaction) => {
  const [action, ...more] = actionsOf(tx);
  if (action === undefined || more.length > 0 || !('updates' in action)) return null;
  const [change] = action.updates;
  if (change === undefined || !('authority' in change)) return null;
  const { committee, threshold } = change.authority;
  return { action, address: fold(String(action.address)), to: { committee, threshold } };
};

/** How many of the committee holding a contract signed a change, by the ledger's own check of each signature. */
const signedBy = (
  L: Pick<typeof LedgerV9, 'verifySignature'>,
  update: MaintenanceUpdate,
  holders: Parameters<typeof signaturesThatCount>[2]
): number =>
  signaturesThatCount(
    L,
    update.dataToSign,
    holders,
    update.signatures.map(([index, signature]) => ({ index: Number(index), signature }))
  ).length;

/** Which published version of a contract a state runs, by every key of every circuit. */
const releasedKeysOf = (state: unknown, contract: ReleasedContract): ReleasedKeysAnswer =>
  releasedVersionOf(operationsFromContractState(state, contract), contract);

/** What each kind is held to, over one router's reads of the chain and of its rows. */
export function feeKinds(reads: CompanyVaultReads) {
  const { deps, accountCommittee, accountFactsOf, authorityOf, listedVaults, NO_COMPANY } = reads;

  /*
   * Without this check a company could run circuits of its own on its account or a vault and have every call to them
   * paid for here.
   */
  const keysRefusal = async (address: Hex, contract: 'account' | 'vault'): Promise<NotPaidFor | null> => {
    const what = contract === 'account' ? "this company's account" : 'this vault';
    let state: unknown;
    try {
      state = await deps.chain.contractState(address);
    } catch (e) {
      return unread(`which circuits ${what} runs`, e);
    }
    if (state === null || state === undefined)
      return unread(`which circuits ${what} runs`, 'it holds nothing there yet');
    const keys = (deps.releasedKeys ?? releasedKeysOf)(state, contract);
    return keys.released
      ? null
      : refused(`${what} does not run circuits this product has published, so its calls are not paid for: ${keys.why}`);
  };

  const accountCall = async ({ tx, company }: OnChain): Promise<NotPaidFor | null> => {
    const [only] = actionsOf(tx);
    const circuit = only !== undefined && 'entryPoint' in only ? nameOf(only.entryPoint) : '';
    const why = refusalForProven(tx, company.address) ?? refusalUnlessOnlyACallTo(tx, circuit);
    return orRefused(why) ?? keysRefusal(company.address, 'account');
  };

  /*
   * The vaults the company's account lists on the chain, never taken from this service's rows. A list that could not be
   * read is refused, never treated as empty.
   */
  const vaultsListed = async (company: Company): Promise<readonly string[] | NotPaidFor> => {
    const listed = await listedVaults(company.address);
    return listed.of === 'read' ? listed.addresses : unread('which vaults the company has', listed.why);
  };

  /*
   * The vault a call or a deposit names. The company's account must list it, and a vault that takes money in must not
   * be retired.
   */
  const listedVault = async (
    { tx, company }: OnChain,
    takesMoney: boolean
  ): Promise<{ readonly vault: string } | NotPaidFor> => {
    const vault = theVaultIn(tx, company.address);
    if (vault === null) return refused('this transaction does not act on exactly one vault. Nothing was sent.');
    const listed = await vaultsListed(company);
    if ('status' in listed) return listed;
    if (!listed.includes(vault))
      return refused("the company's account does not list a vault at that address on the chain. Nothing was sent.");
    if (takesMoney && company.retiredVaults.some((v) => fold(v) === vault))
      return refused('this vault is retired, so no money goes into it. Nothing was sent.');
    return { vault };
  };

  const vaultCall = async (kind: VaultCallKind, asked: OnChain): Promise<NotPaidFor | null> => {
    const at = await listedVault(asked, false);
    if ('status' in at) return at;
    const why = vaultCallRefusal(kind, asked.tx, { vault: at.vault, account: asked.company.address });
    return orRefused(why) ?? keysRefusal(at.vault as Hex, 'vault');
  };

  const deposit = async (kind: 'deposit' | 'public-deposit', asked: OnChain): Promise<NotPaidFor | null> => {
    const at = await listedVault(asked, true);
    if ('status' in at) return at;
    const why =
      kind === 'deposit'
        ? refusalForDeposit(asked.tx, { vault: at.vault, account: asked.company.address })
        : refusalForPublicDeposit(asked.tx, { vault: at.vault, addressOf: await reads.ownersAddress() });
    return orRefused(why) ?? keysRefusal(at.vault as Hex, 'vault');
  };

  const vaultDeploy = async ({ tx, account, rows }: OnChain): Promise<NotPaidFor | null> => {
    if (account === null || rows === null) return refused(NO_COMPANY);
    const { company, committee, why } = await accountCommittee(rows, account);
    if (company === null || committee === null) return { status: 409, error: `${why} Nothing was sent.` };
    const now = await accountFactsOf(rows, company.address);
    if (now.read.state !== 'answered') return unread("what the company's account runs", now.read.why);
    if (now.circuits !== null || !now.bornHeld) {
      return {
        status: 409,
        error: "this company's account is not finished being created, so no vault is made for it. Nothing was sent."
      };
    }
    const verdict = readVaultDeploy(tx, {
      account: company.address,
      holders: committee,
      verifierKeys: await deps.verifierKeys(),
      startingLedgerOf: deps.chain.startingLedgerOf
    });
    return 'refusal' in verdict ? refused(verdict.refusal) : null;
  };

  /* A company's creation is read against what was recorded before anything of it was sent. */
  const creation = async (
    kind: 'account-deploy' | 'creation-step',
    { tx, rows }: Asked
  ): Promise<NotPaidFor | null> => {
    const [opening, recorded] = await Promise.all([
      rows?.read((r) => r.getAccountOpening()) ?? null,
      rows?.read((r) => r.getAccountDeploy()) ?? null
    ]);
    if (opening === null || recorded === null || deps.creation === undefined)
      return { status: 409, error: 'no creation of this company is recorded, so none is paid for. Nothing was sent.' };
    const checks = creationChecks({ expected: deps.creation, readers: deps.readers });
    if (kind === 'account-deploy') {
      const why = await checks.deployCheck(opening)(tx);
      if (why !== null) return refused(why);
      const [made] = actionsOf(tx);
      return fold(String(made?.address)) === fold(recorded.address)
        ? null
        : refused('this deploy makes another account than the one recorded for this company. Nothing was sent.');
    }
    let owed: number | null;
    try {
      owed = await checks.owedStepIn(await deps.chain.contractState(recorded.address));
    } catch (e) {
      return unread("how far the company's creation has got", e);
    }
    if (owed === null)
      return refused("every step of this company's creation is on the chain already. Nothing was sent.");
    /*
     * Each step is signed for the account's counter at that point, so once the account has been changed in any other
     * way the step can never land.
     */
    const held = await authorityOf(recorded.address as Hex);
    if (held.state !== 'read') return unread("who holds the company's account", held.why);
    if (held.authority.counter !== BigInt(owed - 1)) {
      return refused(
        "the company's account was changed before its creation was finished, so this step can never land and the " +
          'account cannot be finished. Create the company again. Nothing was sent.'
      );
    }
    return orRefused(await checks.insertCheck(opening, recorded.address, owed)(tx));
  };

  const committeeChange = async ({ tx, company }: OnChain): Promise<NotPaidFor | null> => {
    const change = theChangeIn(tx);
    if (change === null) return refused('this is not one change of who holds a contract. Nothing was sent.');
    const ofAccount = change.address === fold(company.address);
    const listed = ofAccount ? [] : await vaultsListed(company);
    if ('status' in listed) return listed;
    if (!ofAccount && !listed.includes(change.address))
      return refused('this company has no contract at that address on the chain. Nothing was sent.');
    const label = ofAccount ? "the company's account" : `vault ${change.address}`;
    const read = await authorityOf(change.address as Hex);
    if (read.state !== 'read') return unread(`who holds ${label}`, read.why);
    const why = refusalForCommitteeChange(tx, {
      address: change.address,
      to: change.to,
      onChain: read.authority,
      contract: ofAccount ? 'account' : 'vault'
    });
    if (why !== null) return refused(why);
    const L = await import('@midnightntwrk/ledger-v9');
    const signed = signedBy(L, change.action, read.authority.committee);
    return signed >= read.authority.threshold && signed === change.action.signatures.length
      ? null
      : refused(
          `${signed} of its ${change.action.signatures.length} signatures verify for the committee holding ${label}, ` +
            `which needs ${read.authority.threshold}, and the chain refuses anything else. Nothing was sent.`
        );
  };

  const seat = async ({ tx, company }: OnChain): Promise<NotPaidFor | null> =>
    orRefused(seatCallRefusal(tx, company)) ?? keysRefusal(company.address, 'account');

  const registryPut = ({ tx }: Asked): NotPaidFor | null => {
    const [only] = actionsOf(tx);
    const contract = fold(String(only?.address ?? ''));
    return isListedRegistry(deps.registries, contract)
      ? orRefused(registryPutRefusal(tx, contract))
      : refused('this call is not to a registry this network lists, so it is not paid for. Nothing was sent.');
  };

  const onTheAccount = async (
    kind: Exclude<FeeKind, 'account-deploy' | 'creation-step'>,
    asked: OnChain
  ): Promise<NotPaidFor | null> => {
    switch (kind) {
      case 'account-call':
        return accountCall(asked);
      case 'registry-put':
        return registryPut(asked);
      case 'deposit':
      case 'public-deposit':
        return deposit(kind, asked);
      case 'vault-deploy':
        return vaultDeploy(asked);
      case 'committee-change':
        return committeeChange(asked);
      case 'seat':
        return seat(asked);
      default:
        return vaultCall(kind, asked);
    }
  };

  /** Why a transaction asked for as this kind is not paid for, or null when it is. */
  return async (kind: FeeKind, asked: Asked): Promise<NotPaidFor | null> => {
    if (kind === 'account-deploy' || kind === 'creation-step') return creation(kind, asked);
    const { company } = asked;
    if (company === null) return { status: 409, error: `${NO_COMPANY} Nothing was sent.` };
    return onTheAccount(kind, { ...asked, company });
  };
}
