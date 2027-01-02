/**
 * Runs an action that is given only a short, named list of what it may use, and never the wallet's identity or its
 * secret.
 */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type Kind, type RecordsOfOne, walletIdOf } from 'midnight-identity/store';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { displayNameOf } from '../accounts/subwallets.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import type { AskName, WalletAsks } from '../chain/wallet-asks.js';
import type { Asked, Asker, WalletWorker } from '../chain/wallet-worker-client.js';
import { NETWORK } from '../config.js';
import type { ActionDefinition, StepContext, StepEnd, Words } from './definition.js';

/** What this wallet lets such an action use. Whoever registers the action provides it. */
export interface DoorsGiven<K extends AskName> {
  /** The worker that holds the wallet's keys, and the one thing the action may ask of it. */
  readonly worker: (identity: Identity) => Pick<WalletWorker, 'ask'>;
  readonly asks: K;
  /** The wallet's records, and the one kind of them that the action may read and write. */
  readonly records: (walletId: string) => RecordsOfOne;
  readonly keeps: Kind;
}

/** Everything a step of such an action is handed. */
export interface NamedContext<K extends AskName> extends Pick<
  StepContext,
  'asker' | 'signal' | 'tell' | 'show' | 'sendStraight'
> {
  /** Milliseconds the action has left to run. */
  readonly timeLeft: () => number;
  /** Asks the person about what is about to be sent, with its fee in SPECKs, and is true only on their yes. */
  readonly confirmFee: (lines: readonly Words[], fee: bigint) => Promise<boolean>;
  /** The account the person picked, or null. */
  readonly account: number | null;
  /** What the person calls an account. */
  readonly nameOf: (account: number) => string;
  /** Where an account of this wallet is paid. */
  readonly addressOf: (side: 'private' | 'public', account: number) => string;
  /** The one thing the action may have the wallet's worker do. */
  readonly ask: (what: WalletAsks[K]['ask'], asker?: Asker<K>) => Asked<K>;
  /**
   * Refuses every kind of record but the one the action was given. It also refuses records held in memory and the
   * wallet's cache.
   */
  readonly records: RecordsOfOne;
}

export interface NamedStep<K extends AskName> {
  readonly title: Words;
  readonly run: (context: NamedContext<K>) => Promise<StepEnd | void>;
}

/** An action written for named doors. */
export interface NamedAction<K extends AskName> extends Omit<ActionDefinition, 'check' | 'steps'> {
  /** What is checked after the passkey: `null` when it holds, else what did not. */
  check(intent: ActIntent): Promise<Words | null>;
  steps(intent: ActIntent): readonly NamedStep<K>[];
}

const outOfReach = (what: string): Error => new Error(`this action may not reach this wallet's ${what}`);
const no = (): Promise<never> => Promise.reject(outOfReach('cache'));

function oneKind(all: RecordsOfOne, { name: only }: Kind): RecordsOfOne {
  const refuseOthers = (names: readonly { readonly kind: Kind }[]): void => {
    const other = names.find(({ kind }) => kind.name !== only);
    if (other !== undefined) throw outOfReach(other.kind.name);
  };
  return {
    id: all.id,
    cache: { step: no, saveState: no, savedState: no, changeState: no, dropState: no },
    drawn: () => {
      throw outOfReach('memory');
    },
    read: async (names) => {
      refuseOthers(names);
      return all.read(names);
    },
    change: async (names, decide, worth) => {
      refuseOthers(names);
      return all.change(names, decide, worth);
    }
  };
}

/** Builds the step's context with only the listed members, so that nothing else reaches the action at run time. */
function namedContext<K extends AskName>(given: DoorsGiven<K>, ctx: StepContext): NamedContext<K> {
  const { held } = ctx;
  const walletId = walletIdOf(held.secret);
  const names = accountNamesOf(walletId);
  return Object.freeze({
    asker: ctx.asker,
    signal: ctx.signal,
    tell: ctx.tell,
    show: ctx.show,
    sendStraight: ctx.sendStraight,
    timeLeft: () => ctx.timeLeft?.() ?? Infinity,
    confirmFee: async (lines: readonly Words[], fee: bigint) => (await ctx.confirmFee?.(lines, fee)) ?? false,
    account: held.account ?? null,
    nameOf: (account: number) => displayNameOf(account, names),
    addressOf: (side: 'private' | 'public', account: number) => {
      const owned = ownedAddressFor(held.identity, account, names, NETWORK);
      return side === 'private' ? owned.address.bech32 : owned.unshieldedBech32;
    },
    ask: (what: WalletAsks[K]['ask'], asker?: Asker<K>) => given.worker(held.identity).ask(given.asks, what, asker),
    records: oneKind(given.records(walletId), given.keeps)
  });
}

/**
 * Turns an action written for named doors into one the wallet can run. The limit covers only the action's steps on the
 * screen's side: its one ask in the worker is carried out with the wallet's keys.
 */
export function withNamedDoors<K extends AskName>(action: NamedAction<K>, given: DoorsGiven<K>): ActionDefinition {
  return {
    ...action,
    steps: (intent: ActIntent) =>
      action.steps(intent).map(({ title, run }) => ({
        title,
        run: (ctx: StepContext) => run(namedContext(given, ctx))
      }))
  };
}
