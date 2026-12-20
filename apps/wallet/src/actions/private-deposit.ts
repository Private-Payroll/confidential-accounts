import type { Identity } from 'midnight-identity/keys/derivation';
import { readVaultAddress, type VaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';

import { DepositLineNotEnded } from '../../../../packages/web-shared/src/deposit-line-ended.js';
import { VaultSecretBeingChanged } from '../../../../packages/web-shared/src/deposit-on-device.js';
import { readsJoinedIn } from '../../../../packages/web-shared/src/http-sealed-pool-store.js';
import {
  browserDepositsInFlight,
  browserInFlightRecords
} from '../../../../packages/web-shared/src/in-flight-in-this-browser.js';
import type { InFlightOpener } from '../../../../packages/web-shared/src/in-flight-on-this-device.js';
import {
  type CoinsKeptHere,
  coinsKeptOnThisDevice
} from '../../../../packages/web-shared/src/vault-coins-kept-here.js';
import { deviceRecordsFor, deviceSignerFrom, readersIn } from '../../../../packages/web-shared/src/vault-page-doors.js';
import {
  type DepositDoors,
  depositIntoCompanyVault,
  DepositLandedNotYetRecorded,
  DepositNotYetSeen,
  type DepositsInFlight
} from '../../../../packages/web-shared/src/vault-private-deposit.js';
import { type VaultService } from '../../../../packages/web-shared/src/vault-service.js';
import { vaultServiceThrough } from '../../../../packages/web-shared/src/vault-service-through-the-view.js';
import { timeShown } from '../../../../packages/web-shared/src/vault-step-reads.js';
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import { bare, fromHex, type Hex } from '../../../../src/core/crypto.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { recordsKeypairFrom } from '../../../../src/midnight/company-nonce-secret.js';
import type { DepositMoney } from '../../../../src/midnight/deposits-on-the-chain.js';
import { payForThePage, readWhatThePageAsks } from '../chain/balance-for-page.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import {
  type DepositBalanceDoors,
  depositSentFor,
  type DepositWallet,
  depositWalletFor
} from './deposit-sent-by-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/*
 * A PRIVATE DEPOSIT, MADE WHOLE IN THE WALLET: the page names company, vault, token and amount, and the wallet reads
 * the chain itself, proves the deposit, hands one transaction to the page to send, and files the pool once it lands.
 */

/** What a private deposit reaches beyond the action: the chain and the builder the wallet reads and proves with, its clock, and how it pays. */
export interface PrivateDepositReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The wallet's own balancing for the person's account `account`: the coins it pays the deposit from. */
  readonly balance: (identity: Identity, account: number) => DepositBalanceDoors;
  /** Where the wallet keeps a deposit on its way and the coins it made, for the seat `opener`: its own storage, never the page's. */
  readonly kept?: (opener: InFlightOpener) => { readonly inFlight: DepositsInFlight; readonly coins?: CoinsKeptHere };
  /** The company and this seat as the wallet reads them; `companyReachFor` unless a test stands it in. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.private-deposit.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** Where the deposit got to, as the action's outcome tells the page. */
const STATE = {
  recorded: 'recorded',
  notYetSpendable: 'not-yet-spendable',
  notYetSeen: 'not-yet-seen',
  landedNotRecorded: 'landed-not-recorded'
} as const;

const HEX64 = /^[0-9a-f]{64}$/u;

/** The wallet's own storage for a deposit on its way and the coins it made: this origin's, which no page can reach. */
const keptInTheWallet = (opener: InFlightOpener) => ({
  inFlight: browserDepositsInFlight(opener),
  coins: coinsKeptOnThisDevice(browserInFlightRecords(), opener)
});

/** The money the action names: the private token and the amount, as the ask's fields carry them. */
export const moneyOf = (intent: ActIntent): DepositMoney | null => {
  const token = intent.fields['token'];
  const amount = intent.fields['amount'];
  if (token === undefined || !HEX64.test(token) || amount === undefined || !/^[1-9][0-9]*$/u.test(amount)) return null;
  return { token: token as Hex, value: BigInt(amount) };
};

/**
 * **WHAT THE SHARED DEPOSIT STEP IS GIVEN IN THE WALLET**: the wallet's own chain reads, builder, records and storage,
 * a payment kept open until the service answers, and a send whose failure is never read as "nothing was sent".
 */
export function depositDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: PrivateDepositReach,
  vault: VaultAddress,
  money: DepositMoney,
  /* Opened only by `pay`, which refuses first when no account was chosen. */
  wallet: DepositWallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account ?? 0, reach.now)
): DepositDoors {
  if (ctx.person === null) throw new StepRefused(why('no-person'));
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const opener = { signerId: me.signerId, wrappingSecret: me.wrappingSecret };
  const kept = (reach.kept ?? keptInTheWallet)(opener);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const base = vaultServiceThrough(r.stepView);
  const service: VaultService = {
    ...base,
    deposit: depositSentFor(ctx, r, wallet, reach.now)
  };
  const account = ctx.held.account;
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    clock: reach.now,
    service,
    company: r.label,
    account: r.account,
    builder: r.builder,
    onChain: async () => ({ holders: await r.holders() }),
    indexer: async () => r.chain.indexer,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
    inFlight: kept.inFlight,
    ...(kept.coins === undefined ? {} : { kept: kept.coins }),
    pay: async (ask) => {
      if (ask.company !== r.label || ask.account !== r.account || ask.vault.toLowerCase() !== vault) {
        throw new StepRefused(why('not-as-built'));
      }
      if (account === undefined) throw new StepRefused(why('no-account'));
      wallet.paying();
      const doors = wallet.doors();
      const read = readWhatThePageAsks(await doors.ledger(), ask.transaction, vault, r.account);
      const leaf = read.leaves[0];
      /* Paid only for the one coin this wallet built: of the amount and the token the window showed, into this vault. */
      if (
        read.pays !== 'private' ||
        read.leaves.length !== 1 ||
        leaf === undefined ||
        leaf.kind !== 'shielded' ||
        bare(leaf.token) !== bare(money.token) ||
        BigInt(leaf.amount) !== money.value
      ) {
        throw new StepRefused(why('not-as-built'));
      }
      const finished = await payForThePage(
        doors,
        read.tx,
        { pays: 'private', leaves: read.leaves },
        { stillWanted: () => !ctx.signal.aborted }
      );
      return { transaction: finished, leaves: read.leaves };
    }
  };
}

/**
 * A stop whose line in the deposit journal could not be marked as never sent: the stop's own words and code with the
 * line said after them; a stop of the action itself (`ActionStopped`) is thrown as it is.
 */
const lineNotEnded = (stop: Words, code: string | undefined): StepRefused =>
  new StepRefused(
    why('line-not-ended', { ...(stop.values ?? {}), stop: stop.key }),
    code ?? stop.key.slice(stop.key.lastIndexOf('.') + 1)
  );

/**
 * The deposit step's stop, as the person and the page read it: a wrapped stop is sorted as the stop it wraps, and a
 * refused deposit says when this device takes a new one into the vault.
 */
function depositStopped(ctx: StepContext, thrown: unknown, wallet: DepositWallet): never {
  const notEnded = thrown instanceof DepositLineNotEnded ? thrown : null;
  const e = notEnded === null ? thrown : notEnded.stopped;
  if (e instanceof ActionStopped) throw e;
  if (e instanceof StepRefused) throw notEnded === null ? e : lineNotEnded(e.words, e.code);
  if (e instanceof DepositNotYetSeen) {
    ctx.tell({ state: STATE.notYetSeen });
    const unsent = wallet.unsent();
    if (unsent === null) throw new StepRefused(why('not-yet-seen'));
    throw new StepRefused(
      why(`held.${unsent.why}`, { until: timeShown(wallet.freesAt()), says: unsent.says }),
      unsent.why
    );
  }
  if (e instanceof VaultSecretBeingChanged) {
    throw notEnded === null
      ? new StepRefused(why('secret-being-changed'))
      : lineNotEnded(why('secret-being-changed'), undefined);
  }
  if (e instanceof DepositLandedNotYetRecorded) {
    ctx.tell({ state: STATE.landedNotRecorded });
    throw new StepRefused(why('landed-not-recorded'));
  }
  /* A wallet that could not balance says which token it was short of and by how much, so the words name it. */
  const tokenType = fieldOf(thrown, 'tokenType');
  const amount = fieldOf(thrown, 'amount');
  const ofWhat =
    tokenType !== undefined
      ? ` (short of token ${String(tokenType)}${amount === undefined ? '' : `, ${String(amount)} of its smallest unit needed`})`
      : '';
  throw new StepRefused(why('not-made', { says: `${messageOf(thrown)}${ofWhat}` }));
}

/** The one private deposit an act asks for, run whole in the wallet. */
export function privateDepositAction(reach: PrivateDepositReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.private-deposit.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      {
        key: 'act.private-deposit.shown.amount',
        values: { amount: intent.fields['amount'] ?? '', token: intent.fields['token'] ?? '' },
        from: 'page' as const
      },
      { key: 'act.private-deposit.shown.pays', from: 'action' as const },
      { key: 'act.private-deposit.shown.own-fee', from: 'action' as const },
      {
        key: 'act.private-deposit.shown.vault',
        values: { vault: intent.fields['vault'] ?? '' },
        from: 'page' as const
      },
      { key: 'act.private-deposit.shown.vault-check', from: 'action' as const },
      { key: 'act.private-deposit.shown.records', from: 'action' as const },
      { key: 'act.private-deposit.shown.journal', from: 'action' as const },
      { key: 'act.private-deposit.shown.pool', from: 'action' as const },
      { key: 'act.private-deposit.shown.earlier', from: 'action' as const },
      { key: 'act.private-deposit.shown.secret-again', from: 'action' as const },
      { key: 'act.private-deposit.shown.manifest', from: 'action' as const },
      ...upkeepShown({ ownEntry: true }),
      { key: 'act.private-deposit.shown.nothing-else', from: 'action' as const }
    ],
    checks: [
      { key: 'act.private-deposit.check.seat' },
      { key: 'act.private-deposit.check.vault' },
      { key: 'act.private-deposit.check.secret' },
      { key: 'act.private-deposit.check.built' },
      { key: 'act.private-deposit.check.one-on-its-way' },
      UPKEEP_CHECK
    ],
    check: async (intent, held) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      if (readVaultAddress(intent.fields['vault']) === null) return why('not-a-vault');
      if (moneyOf(intent) === null) return why('nothing');
      if (held.account === undefined) return why('no-account');
      return null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.private-deposit.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps(
        { reach: read.at, renew: read.renew },
        { coins: (opener) => (reach.kept ?? keptInTheWallet)(opener).coins },
        { ownEntry: true }
      );
      const deposit: ActionStep = {
        title: { key: 'act.private-deposit.step.deposit' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const vault =
            readVaultAddress(intent.fields['vault']) ??
            (() => {
              throw new StepRefused(why('not-a-vault'));
            })();
          const money =
            moneyOf(intent) ??
            (() => {
              throw new StepRefused(why('nothing'));
            })();
          ctx.tell({ vault });
          const wallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account ?? 0, reach.now);
          try {
            const done = await depositIntoCompanyVault(
              depositDoorsFor(ctx, r, reach, vault, money, wallet),
              vault,
              money
            );
            const created =
              typeof done.note.createdIn === 'string' && HEX64.test(bare(done.note.createdIn))
                ? bare(done.note.createdIn)
                : null;
            ctx.tell({
              state: done.notYetSpendable === undefined ? STATE.recorded : STATE.notYetSpendable,
              ...(created === null ? {} : { created })
            });
          } catch (thrown) {
            depositStopped(ctx, thrown, wallet);
          } finally {
            await wallet.stop();
          }
        }
      };
      return [seat, upkeep.first, deposit, upkeep.last];
    }
  } satisfies ActionDefinition);
}
