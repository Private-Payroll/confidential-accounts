/** Builds the wallet a payer runs on with a DUST wallet that keeps its state between runs, never quotes a fee of zero, and is
 * read against the network's newest block before a fee is paid from it. */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { EnvironmentConfiguration, FluentWalletBuilder, MidnightWalletProvider } from '@midnightntwrk/testkit-js';
import type { DefaultConfiguration } from '@midnightntwrk/wallet-sdk';
import { dustViewCovers, dustViewHeight } from 'vaults-core/midnight/fee-payer-view.js';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { chainShowsDustSpent, projectionsDustWallet } from 'vaults-core/midnight/projections-dust-wallet.js';

import {
  appliedOverhead,
  arrivedOverhead,
  feeFloorFrom,
  type FeeFloorReading,
  type FeeFloorReason,
  feeFloorVerdict
} from './dust-fee-floor.js';
import { readLastFee } from './last-fee-given.js';
import { field, toBig } from './shielded-wallet.js';

/** A fee of zero selects no DUST coin, and the node refuses the transaction as malformed; this is a floor, not a tip. */
const REQUESTED_FEE_FLOOR = feeFloorFrom(process.env.MIDNIGHT_DUST_FEE_FLOOR, 1_000_000n);

/** Specks added to every fee, so that it can never be zero. */
export const DUST_FEE_FLOOR = REQUESTED_FEE_FLOOR.value;

/** Why the floor is what it is, when the override could not be used. */
export const DUST_FEE_FLOOR_PROBLEM = REQUESTED_FEE_FLOOR.problem;

/** Where the DUST wallet's state is cached. The name says the sync that wrote it: a snapshot written by replaying events
 * would restore as a wallet that replays them, so it is never read. */
export const dustCachePath = (root: string, network: string, masterSeed: string) =>
  join(root, '.wallet-state', `dust-projections-${network}-${masterSeed.slice(0, 16)}.state`);

/**
 * Moves the saved DUST aside, so the next wallet reads its DUST from the chain; the two other parts stay.
 *
 * @returns the line that says where it went, without the part of the seed its name carries, or that there was none
 */
export function setSavedDustAside(root: string, network: string, masterSeed: string): string {
  const file = dustCachePath(root, network, masterSeed);
  if (!existsSync(file)) return 'no saved DUST was there to set aside';
  const aside = `${file}.set-aside-${new Date().toISOString().replace(/[:.]/gu, '-')}`;
  renameSync(file, aside);
  return `the saved DUST was set aside as ${aside.replace(masterSeed.slice(0, 16), '…')}`;
}

/** What a DUST wallet says of itself to whoever pays with it. */
export interface PayerDust {
  /** Aborted when it finds a spend late and loses the change: its DUST is to be read again from the chain. */
  readonly foundLate: AbortSignal;
  /** Until when the last fee given from these keys can land, whatever run gave it; null when none was. */
  readonly lastFeeEnds: number | null;
  /** The same, when this wallet's DUST was not saved after that fee, so it does not know which coins are out. */
  readonly noFeeBefore: number | null;
  /** Asks the indexer once whether the chain shows one coin spent. */
  chainShowsSpent(coin: bigint): Promise<boolean>;
}

/**
 * The time before which a DUST wallet must not be saved. A wallet that lost a coin is never saved. One that does not
 * know which coins are out is not saved until those fees can no longer land.
 */
const notSavedBefore = new WeakMap<object, number>();

/** A sub-wallet whose state can be watched; anything less is reported as unknown progress. */
interface Watched {
  readonly state?: {
    subscribe?(observer: { next(state: unknown): void }): { unsubscribe?(): void } | undefined;
  };
}

/** Prints a sub-wallet's progress every `everyMs` until it is synced, then once that it is, and calls `onSynced`.
 * @returns what stops it early; the timer never keeps the process alive */
export function reportSync(
  subWallet: Watched | null | undefined,
  label: string,
  note: (line: string) => void,
  everyMs = 10_000,
  onSynced: () => unknown = () => undefined
): () => void {
  let latest: unknown = null;
  const started = Date.now();
  const subscription = subWallet?.state?.subscribe?.({
    next: (s) => {
      latest = field(s, 'progress') ?? null;
    }
  });
  const timer = setInterval(() => {
    const seconds = String(Math.round((Date.now() - started) / 1000)).padStart(3);
    let synced = false;
    try {
      const complete = field(latest, 'isStrictlyComplete');
      synced = typeof complete === 'function' && Boolean(Reflect.apply(complete, latest, []));
    } catch {
      /* unreadable reads as not synced */
    }
    if (synced) {
      note(`  ${seconds}s  ${label} synced`);
      stop();
      try {
        void Promise.resolve(onSynced()).catch(() => undefined);
      } catch {
        /* a failed save costs the cache, not the run */
      }
      return;
    }
    const applied = field(latest, 'appliedIndex') ?? '?';
    const highest = field(latest, 'highestRelevantWalletIndex') ?? '?';
    /* The DUST wallet reports nothing until its whole first read has ended, however well the indexer answers. */
    note(
      String(highest) === '0' || highest === '?'
        ? `  ${seconds}s  ${label} reading; it says how far only once it has finished`
        : `  ${seconds}s  ${label} syncing: ${String(applied)} of ${String(highest)}`
    );
  }, everyMs);
  timer.unref();
  function stop(): void {
    clearInterval(timer);
    try {
      subscription?.unsubscribe?.();
    } catch {
      /* already closed */
    }
  }
  return stop;
}

export type DustInstall = {
  /**
   * `restored`: the saved state was used, which saved the long sync. `fresh`: it was not. `refused`: the wallet was
   * built, but its fee floor could not be confirmed, and `reason` decides whether a caller stops.
   */
  how: 'restored' | 'fresh' | 'refused';
  detail: string;
  /** What was asked for, what the wallet carries, and what its arithmetic adds. */
  feeFloor?: FeeFloorReading;
  /** Which check failed. A caller switches on this and never works it out from `feeFloor`, which does not say. */
  reason?: FeeFloorReason;
};

/** The shielded wallet replays every event, and each step rehashes its tree and publishes a new state, so it takes a hundred
 * at a time where the library takes ten. */
export const SHIELDED_READ = { batchUpdates: { size: 100 } } as const;

/** What a wallet was built with and how its DUST wallet came to be. */
export interface WalletWithDust {
  /** The testkit's wallet provider, around a facade built with our DUST wallet. */
  readonly wallet: MidnightWalletProvider;
  readonly installed: DustInstall;
  /** The protocol version ledger 9 begins at on this network, as the wallet was configured. */
  readonly forkV9: bigint;
  readonly payerDust: PayerDust;
}

/** Whether a saved DUST snapshot records the projections sync. One that does not was written before the wallet finished its
 * first pass, and would restore as a wallet that replays events. */
export const recordsProjections = (serialized: string): boolean => {
  try {
    const saved: unknown = JSON.parse(serialized);
    return field(saved, 'syncKind') === 'projections';
  } catch {
    return false;
  }
};

/** Reads the fee floor back off the DUST wallet a built wallet carries, and judges it. */
async function feeFloorOf(
  wallet: MidnightWalletProvider | undefined,
  networkId: string,
  how: 'restored' | 'fresh',
  detail: string
): Promise<DustInstall> {
  const measureWith = await Promise.all([
    import('@midnightntwrk/wallet-sdk/dust/v1'),
    import('@midnightntwrk/ledger-v9')
  ]).catch(() => null /* the reading is skipped; the wallet is not */);
  const dust = wallet?.wallet?.dust;
  const arrived = arrivedOverhead(dust);
  let applied: { value: bigint | null; problem?: string } = { value: null };
  const installedParams = field(field(field(dust, 'constructor'), 'configuration'), 'costParameters');
  if (measureWith && installedParams) {
    const [dustV1, ledgerV9] = measureWith;
    applied = appliedOverhead(installedParams, {
      makeTransacting: (config, context) => dustV1.Transacting.makeDefaultTransactingCapability(config, context),
      newTransaction: () => ledgerV9.Transaction.fromParts(networkId),
      params: () => ledgerV9.LedgerParameters.initialParameters()
    });
  }
  const problem = DUST_FEE_FLOOR_PROBLEM ?? arrived.problem;
  const reading: FeeFloorReading = {
    passed: DUST_FEE_FLOOR,
    arrived: arrived.value,
    applied: applied.value,
    ...(problem ? { problem } : {})
  };
  const verdict = feeFloorVerdict(reading);
  return {
    how: verdict.ok ? how : 'refused',
    detail: detail ? `${verdict.line}, ${detail}` : verdict.line,
    feeFloor: reading,
    reason: verdict.reason
  };
}

/** Where the shielded or unshielded wallet's state is cached, beside the DUST wallet's. */
export const walletCachePath = (
  root: string,
  network: string,
  masterSeed: string,
  surface: 'shielded' | 'unshielded'
) => join(root, '.wallet-state', `${surface}-${network}-${masterSeed.slice(0, 16)}.state`);

/** Starts a wallet from its cache when the library accepts it, at any age, otherwise afresh: whoever pays with it first waits
 * for the newest block. A refused cache is named: the file is what is wrong, and this run's save replaces it. */
async function fromCache<Wallet extends object>(
  what: string,
  cache: string,
  restore: (saved: string) => Wallet | null,
  start: () => Promise<Wallet>
): Promise<{ wallet: Wallet; how: 'restored' | 'fresh'; detail: string }> {
  let why = '';
  if (existsSync(cache)) {
    const ageMs = Date.now() - statSync(cache).mtimeMs;
    const saved = readFileSync(cache, 'utf8');
    try {
      const restored = saved.trim() ? restore(saved) : null;
      if (restored)
        return {
          wallet: restored,
          how: 'restored',
          detail: `resumed from a state ${(ageMs / 60_000).toFixed(0)} min old`
        };
    } catch (e) {
      why =
        `the cached ${what} state in ${cache} was refused by the wallet library (${String(field(e, 'message') ?? e).slice(0, 120)}); ` +
        'the file is what is wrong, not the wallet or the fee floor. It was not used, this run resyncs, and ' +
        'its save replaces the file; to keep it, move it aside before then';
    }
  }
  const wallet = await start();
  if (!wallet) throw new Error(`the wallet library returned no ${what} wallet`);
  return { wallet, how: 'fresh', detail: why || 'no cache yet' };
}

/** The configuration the testkit's builder holds, which it keeps private and offers no reader of. */
type WalletConfiguration = DefaultConfiguration &
  Required<Pick<DefaultConfiguration, 'forks'>> & { readonly dustParameters?: never };
const heldBy = (builder: FluentWalletBuilder): { config: WalletConfiguration | undefined; networkId: string } => {
  const [config, networkId] = [field(builder, 'config'), field(builder, 'networkId')];
  const isConfiguration = (value: unknown): value is WalletConfiguration => Boolean(value);
  return { config: isConfiguration(config) ? config : undefined, networkId: String(networkId) };
};

/**
 * Builds the wallet the way the testkit does, with our DUST wallet in it from the start: the facade writes every transaction
 * for the lowest version of the wallets it is built with, so one swapped in afterwards is never read.
 *
 * @param options `note` is told each wallet's start and, every ten seconds until it is synced, its progress
 * @throws when the history store cannot be found or the DUST wallet cannot be built, as such a wallet has no fee floor
 */
export async function buildWalletWithDust(
  logger: Parameters<typeof MidnightWalletProvider.withWallet>[0],
  cfg: EnvironmentConfiguration,
  masterSeed: string,
  network: string,
  root: string,
  options: { note?: (line: string) => void } = {}
): Promise<WalletWithDust> {
  const note = options.note ?? ((line: string) => console.log(line));
  const tk = await import('@midnightntwrk/testkit-js');
  const sdk = await import('@midnightntwrk/wallet-sdk');
  const { LedgerParameters } = await import('@midnightntwrk/midnight-js-protocol/v9');
  const { config: baseConfig, networkId } = heldBy(tk.FluentWalletBuilder.forEnvironment(cfg));
  if (!baseConfig) throw new Error("could not read the wallet configuration off the testkit's builder");
  if (!baseConfig.txHistoryStorage) {
    throw new Error(
      'the wallet configuration carries no history store, so no wallet was built. A DUST wallet given a fresh,\n' +
        "  empty store would never show its own payments in the wallet's history, and as a fee payer it would refuse\n" +
        "  every fee after its first. Nothing has been submitted. This is a change in the testkit's shape, not a\n" +
        '  chain or funding problem, and starting again will not clear it.'
    );
  }
  const seeds = tk.WalletSeeds.fromMasterSeed(masterSeed);
  const keystore = sdk.createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, networkId);
  const shieldedConfig = { ...baseConfig, ...SHIELDED_READ };
  const shieldedFile = walletCachePath(root, network, masterSeed, 'shielded');
  const shieldedStart = await fromCache(
    'shielded',
    shieldedFile,
    (saved) => sdk.ShieldedWallet(shieldedConfig).restore(saved),
    () => tk.WalletFactory.createShieldedWallet(shieldedConfig, seeds.shielded)
  );
  const shielded = shieldedStart.wallet;
  note(`shielded wallet ${shieldedStart.how} — ${shieldedStart.detail}`);
  const unshieldedStart = await fromCache(
    'unshielded',
    walletCachePath(root, network, masterSeed, 'unshielded'),
    (saved) =>
      sdk
        .UnshieldedWallet({
          ...baseConfig,
          txHistoryStorage: new sdk.InMemoryTransactionHistoryStorage(sdk.WalletEntrySchema, sdk.mergeWalletEntries)
        })
        .restore(saved),
    () => tk.WalletFactory.createUnshieldedWallet(baseConfig, keystore)
  );
  const unshielded = unshieldedStart.wallet;
  note(`unshielded wallet ${unshieldedStart.how} — ${unshieldedStart.detail}`);
  // Mirrors WalletFactory.createDustWallet, with the fee floor set.
  const dustConfig = {
    ...baseConfig,
    costParameters: {
      ledgerParams: tk.DEFAULT_DUST_OPTIONS.ledgerParams,
      additionalFeeOverhead: DUST_FEE_FLOOR,
      feeBlocksMargin: tk.DEFAULT_DUST_OPTIONS.feeBlocksMargin
    }
  };
  const late = new AbortController();
  const Dust = await projectionsDustWallet(dustConfig, { foundLate: () => late.abort() });
  const dustFile = dustCachePath(root, network, masterSeed);
  const lastFee = readLastFee(root, network, masterSeed);
  const knowsThatFee =
    lastFee === null || (statSync(dustFile, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= lastFee.writtenAt;
  const dustStart = await fromCache(
    'DUST',
    dustFile,
    (saved) => Dust.restore(saved),
    () => Dust.startWithSeed(seeds.dust, LedgerParameters.initialParameters().dust)
  );
  late.signal.addEventListener('abort', () => notSavedBefore.set(dustStart.wallet, Infinity), { once: true });
  const lands = lastFee === null ? 0 : mayLandUntil(lastFee.until);
  const noFeeBefore = lands > Date.now() && !(knowsThatFee && dustStart.how === 'restored') ? lands : null;
  if (noFeeBefore !== null) {
    notSavedBefore.set(dustStart.wallet, noFeeBefore);
    note(
      `a fee given before this start can land until ${new Date(noFeeBefore).toLocaleTimeString()}, and the saved DUST does not know its coins: no fee is given before then`
    );
  }
  const started = { dust: dustStart.wallet, how: dustStart.how, detail: dustStart.detail };
  const facade = await tk.WalletFactory.createWalletFacade(baseConfig, shielded, unshielded, started.dust);
  const wallet = await tk.MidnightWalletProvider.withWallet(logger, cfg, facade, seeds, keystore);
  reportSync(started.dust, 'dust wallet', note);
  // Saved the moment it is synced, so a run stopped after the replay keeps it.
  reportSync(shielded, 'shielded wallet', note, 10_000, () => saveState(shieldedFile, shielded));
  const how =
    started.how === 'fresh'
      ? `${started.detail}, syncing by projections (this wallet's own DUST, read from the indexer)`
      : started.detail;
  return {
    wallet,
    installed: await feeFloorOf(wallet, String(dustConfig.networkId ?? ''), started.how, how),
    forkV9: BigInt(baseConfig.forks?.v9 ?? 0),
    payerDust: {
      foundLate: late.signal,
      lastFeeEnds: lastFee?.until ?? null,
      noFeeBefore,
      chainShowsSpent: (coin) => chainShowsDustSpent(dustConfig, coin)
    }
  };
}

/** The protocol version a facade writes for, which its types keep private. */
const versionOf = (facade: object): bigint => {
  const read = field(facade, 'currentVersion');
  if (typeof read !== 'function') throw new TypeError('the wallet facade gives no protocol version');
  return toBig(Reflect.apply(read, facade, []));
};

/** Waits until the facade writes for ledger 9: it writes for the lowest version its three wallets have reached, and the node
 * refuses what is written for ledger 8. Every `printMs` it notes the version it is at. */
export async function facadeAtLedger9(
  facade: object,
  forkV9: bigint,
  note: (line: string) => void,
  o: { pollMs?: number; printMs?: number; now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}
): Promise<void> {
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = o.now ?? (() => Date.now());
  const started = now();
  let printed = started;
  while (versionOf(facade) < forkV9) {
    if (now() - printed >= (o.printMs ?? 10_000)) {
      printed = now();
      note(
        `  ${String(Math.round((printed - started) / 1000)).padStart(3)}s  the wallet writes for protocol version ` +
          `${versionOf(facade)}, not yet ledger 9 (${forkV9}); the shielded wallet is still replaying ledger 8`
      );
    }
    await sleep(o.pollMs ?? 1_000);
  }
}

/** A wallet of the facade that can be waited for until it is synced. */
interface Synced<State> {
  waitForSyncedState(): Promise<State>;
}

/** Waits for what a NIGHT registration needs: the facade writing for ledger 9, then the unshielded and DUST sides synced. It
 * reads nothing of the shielded side, whose own sync is not waited for. */
export async function registrationSidesSynced<Unshielded, Dust>(
  facade: { unshielded: Synced<Unshielded>; dust: Synced<Dust> },
  forkV9: bigint,
  note: (line: string) => void,
  o: { pollMs?: number; printMs?: number; now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}
): Promise<{ unshielded: Unshielded; dust: Dust }> {
  await facadeAtLedger9(facade, forkV9, note, o);
  const [unshielded, dust] = await Promise.all([
    facade.unshielded.waitForSyncedState(),
    facade.dust.waitForSyncedState()
  ]);
  return { unshielded, dust };
}

/** A wallet whose state can be written down. */
interface Serialized {
  serializeState?(): Promise<unknown>;
}

/** Writes one wallet's serialized state to `file` when it is `fit`; answers its size, or null when none was. Never throws. */
async function saveState(
  file: string,
  subWallet: Serialized | null | undefined,
  fit: (serialized: string) => boolean = () => true
): Promise<number | null> {
  try {
    const serialized = await subWallet?.serializeState?.();
    if (typeof serialized !== 'string' || !serialized || !fit(serialized)) return null;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, serialized);
    return serialized.length;
  } catch {
    return null;
  }
}

/** The three wallets inside a provider, as a save reads them. */
interface Provider {
  readonly wallet?: { readonly dust?: Serialized; readonly shielded?: Serialized; readonly unshielded?: Serialized };
}

/**
 * Writes the DUST, shielded and unshielded wallets' state for the next run, each to its own file, the DUST state only when
 * its snapshot records the projections sync and knows its coins. Never throws; call it as soon as the wallet is usable.
 *
 * @returns the bytes written in all, or null when nothing was
 */
export async function saveWalletState(
  wallet: Provider | null | undefined,
  masterSeed: string,
  network: string,
  root: string
): Promise<number | null> {
  const dust = wallet?.wallet?.dust;
  /* Judged once it is read: a wallet is marked before it applies the pass that loses the coin. */
  const whole = (serialized: string) =>
    recordsProjections(serialized) && (dust ? (notSavedBefore.get(dust) ?? 0) : 0) <= Date.now();
  const sizes = await Promise.all([
    saveState(dustCachePath(root, network, masterSeed), dust, whole),
    saveState(walletCachePath(root, network, masterSeed, 'shielded'), wallet?.wallet?.shielded),
    saveState(walletCachePath(root, network, masterSeed, 'unshielded'), wallet?.wallet?.unshielded)
  ]);
  const written = sizes.filter((n): n is number => n !== null);
  return written.length ? written.reduce((a, b) => a + b, 0) : null;
}

/** Whether the wallet says how far behind it is. A highest index of 0 means unknown, not zero blocks, so a comparison with it
 * would always read as caught up. */
export const dustProgressKnown = (p: unknown): boolean => {
  if (!p) return false;
  if (['isCompleteWithin', 'isStrictlyComplete'].some((name) => typeof field(p, name) === 'function')) return true;
  const h = field(p, 'highestRelevantIndex') ?? field(p, 'highestIndex') ?? field(p, 'highestTransactionId');
  return h !== null && h !== undefined && toBig(h) > 0n;
};

/** Whether a DUST view has caught up since a wait began at block `movedFrom`: a complete reading of a later block. A pass
 * reports progress before its state lands, so a complete reading at the same block may be from before it. */
export const dustCaughtUp = (p: unknown, movedFrom: bigint): boolean =>
  dustViewCovers(dustViewHeight(p), movedFrom + 1n);

/** A wallet state's DUST progress, wherever the facade hangs it. */
export const dustProgressOf = (s: unknown): unknown => {
  const dust = field(s, 'dust');
  return field(field(dust, 'state'), 'progress') ?? field(dust, 'progress');
};

/** The block height a DUST view's last pass recorded, finished or not, read now: where a catch-up wait begins. */
export const dustMovedFrom = (s: unknown): bigint => {
  try {
    return toBig(field(dustProgressOf(s), 'highestIndex') ?? 0n);
  } catch {
    return 0n;
  }
};

/** How a view stands against the network, for an operator: `dust view at block C of N`. */
export const describeDustView = (covered: bigint | null, tip: bigint | null): string =>
  `dust view at block ${covered ?? '?'} of ${tip ?? '?'}`;

/** The indexer address an installed DUST wallet syncs from, or null when it names none. */
export const dustIndexerHttpOf = (dust: unknown): string | null => {
  const configuration = field(field(dust, 'constructor'), 'configuration');
  const url = field(field(configuration, 'indexerClientConnection'), 'indexerHttpUrl');
  return typeof url === 'string' && url !== '' ? url : null;
};

/** Where the view stood when a strict wait ended. */
export type AtTipOutcome =
  { readonly ok: true; readonly applied: bigint; readonly tip: bigint } | { readonly ok: false; readonly why: string };

export interface AtTipOptions {
  /** How long the view's block may stand still before the view counts as stalled. */
  readonly stallMs?: number;
  /** The most the whole wait may take. */
  readonly totalMs?: number;
  readonly pollMs?: number;
  readonly printMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Waits until the view covers the newest block the indexer held when the wait began, with no tolerance: a spend proof is
 * checked against the network's DUST trees, so a view one block short can be refused.
 *
 * @returns not ok when the view stood still for a minute, after twenty in all, or when the indexer names no block
 */
export async function waitForDustAtTip(
  live: { state: () => unknown },
  tipNow: () => Promise<bigint>,
  note: (s: string) => void,
  o: AtTipOptions = {}
): Promise<AtTipOutcome> {
  const stallMs = o.stallMs ?? 3 * 60_000;
  const totalMs = o.totalMs ?? 20 * 60_000;
  const pollMs = o.pollMs ?? 1_000;
  const printMs = o.printMs ?? 10_000;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const appliedNow = () => dustViewHeight(dustProgressOf(live.state()));

  const started = now();
  let tip: bigint;
  try {
    tip = await tipNow();
  } catch (e) {
    return {
      ok: false,
      why: `the indexer could not say how far the network's DUST has got: ${e instanceof Error ? e.message : String(e)}`
    };
  }
  let last = appliedNow();
  let movedAt = started;
  let printed = started;
  for (;;) {
    const applied = appliedNow();
    if (applied !== null && dustViewCovers(applied, tip)) return { ok: true, applied, tip };
    const t = now();
    if (applied !== last) {
      last = applied;
      movedAt = t;
    }
    if (t - movedAt >= stallMs) {
      return {
        ok: false,
        why: `the wallet's view of the network's DUST has not moved for ${Math.round(stallMs / 1000)} s (${describeDustView(applied, tip)})`
      };
    }
    if (t - started >= totalMs) {
      return {
        ok: false,
        why: `the wallet's view of the network's DUST did not reach the network's within ${Math.round(totalMs / 60_000)} minutes (${describeDustView(applied, tip)})`
      };
    }
    if (t - printed >= printMs) {
      printed = t;
      note(`  ${String(Math.round((t - started) / 1000)).padStart(3)}s  ${describeDustView(applied, tip)}`);
    }
    await sleep(pollMs);
  }
}

/** The numbers that explain a fee that could not be paid: how far the view has got, the coins free, booked and unbooked, and
 * the balance. Each reads `?` when it cannot be read; nothing here throws. */
export function dustNumbers(state: unknown, tip: bigint | null): string {
  const dust = field(state, 'dust');
  const count = (read: () => unknown): string => {
    try {
      const v = read();
      return Array.isArray(v) ? String(v.length) : '?';
    } catch {
      return '?';
    }
  };
  let balance = '?';
  try {
    const read = field(dust, 'balance');
    if (typeof read === 'function') balance = String(Reflect.apply(read, dust, [new Date()]));
  } catch {
    /* stays ? */
  }
  return (
    `${describeDustView(dustViewHeight(dustProgressOf(state)), tip)}; ` +
    `${count(() => field(dust, 'availableCoins'))} coins free to spend, ` +
    `${count(() => field(field(dust, 'state'), 'pendingDust'))} booked by the wallet, ` +
    `${count(() => field(field(field(dust, 'state'), 'state'), 'utxos'))} unbooked in the ledger state; balance ${balance}`
  );
}

/** The bounded wait the probes and the deploy use, for a view that has caught up since the wait began. A DUST balance shows
 * long before the view is complete, and a spend proof built from a stale view is refused (error 170). */
export async function waitForDustCatchUp(
  live: { state: () => unknown },
  note: (s: string) => void,
  describe: (s: unknown) => string,
  timeoutMs = 5 * 60_000,
  o: { sleep?: (ms: number) => Promise<unknown>; now?: () => number } = {}
): Promise<boolean> {
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = o.now ?? (() => Date.now());
  const movedFrom = dustMovedFrom(live.state());
  const caughtUp = () => dustCaughtUp(dustProgressOf(live.state()), movedFrom);
  if (caughtUp()) return true;

  note('the dust wallet has a balance but has not finished catching up');
  note('waiting for it, because a spend proof built from a stale view is rejected (error 170)');
  const started = now();
  let printed = 0;
  while (!caughtUp()) {
    const elapsed = now() - started;
    if (elapsed > timeoutMs) {
      note('\x1b[33mstill not caught up — going ahead, but if this fails with error 170');
      note('that is why, and the fix is to delete .wallet-state and let it resync\x1b[0m');
      return false;
    }
    if (elapsed - printed >= 10_000) {
      printed = elapsed;
      note(`  ${String(Math.round(elapsed / 1000)).padStart(3)}s  ${describe(live.state())}`);
    }
    await sleep(1000);
  }
  return true;
}
