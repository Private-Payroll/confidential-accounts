/** Brings a test wallet or a fee payer's wallet up: built, started, its NIGHT making DUST, and read up to the chain. */
import type { MidnightWalletProvider } from '@midnightntwrk/testkit-js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { registerNightForDust } from 'vaults-core/midnight/dust-registration.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { sleep } from 'vaults-core/midnight/retry.js';

import { withTimeout } from './deploy-report.js';
import { floorKnownAbsent } from './dust-fee-floor.js';
import {
  type AtTipOptions,
  type AtTipOutcome,
  buildWalletWithDust,
  describeDustView,
  dustIndexerHttpOf,
  facadeAtLedger9,
  type PayerDust,
  registrationSidesSynced,
  setSavedDustAside,
  waitForDustAtTip,
  type WalletWithDust
} from './dust-wallet.js';
import { networkHeightAt } from './indexer-answers.js';
import { loggerWithoutSecret } from './logger-without-secret.js';
import { type ShieldedWaitOutcome, waitForShieldedScan } from './shielded-wallet.js';

type WalletLogger = Parameters<typeof buildWalletWithDust>[0];
type WalletSettings = Parameters<typeof buildWalletWithDust>[1];

/** The testkit asks for its own logger's whole class and calls only its lines, so any object with those is taken as one. */
const isLogger = (logger: unknown): logger is WalletLogger => typeof logger === 'object' && logger !== null;
/** The testkit's own configuration of a network, built by each caller; the wallet's build refuses one that lacks what it needs. */
const isSettings = (cfg: unknown): cfg is WalletSettings => typeof cfg === 'object' && cfg !== null;

export interface LiveWallet {
  /** The testkit's wallet provider, once started. A getter, because a retry without the saved state replaces it. */
  readonly wallet: MidnightWalletProvider;
  /** What its DUST wallet says of a spend found late and of fees given before this start. A getter, as the wallet is. */
  readonly payerDust: PayerDust;
  /** The most recent state from the subscription. Null until the first arrives. */
  state(): WalletState | null;
  /** DUST available now. A method, not a field: dust accrues over time. */
  dust(): bigint;
  /** NIGHT held, read from the balances map by token id. */
  night(): bigint;
  /** Every sub-wallet within ten blocks of the tip. */
  synced(): boolean;
  /** What the wait for the shielded scan came to, or null when none was asked for: not caught up is not the same as empty. */
  shieldedScan(): ShieldedWaitOutcome | null;
  stop(): void;
}

type WalletState = Awaited<ReturnType<MidnightWalletProvider['wallet']['waitForSyncedState']>>;

/** Whether a side's progress is within ten blocks of the newest: a live chain keeps producing them. */
const complete = (side: { readonly progress: { isCompleteWithin(gap: bigint): boolean } }): boolean =>
  side.progress.isCompleteWithin(10n);

export interface BringUpOptions {
  /** Install the cached dust sub-wallet. Skip for a wallet that has no funds. */
  withDust?: boolean;
  /** How long to wait when the dust state came from cache. Default 8 minutes. */
  cachedTimeoutMs?: number;
  /** How long to wait when syncing from genesis. Default 30 minutes: a wallet's first read grows with every fee it ever paid. */
  coldTimeoutMs?: number;
  /** Throw when DUST never arrives, for a wallet that will pay; off for one expected to be empty. */
  requireDust?: boolean;
  /** Wait for the shielded scan too: only a caller that spends or reads a shielded coin needs it, and it can take long. */
  withShielded?: boolean;
  /** Overrides the shielded deadline. See `SHIELDED_SCAN_TIMEOUT_MS` — it is not a measurement. */
  shieldedTimeoutMs?: number;
  /** Overrides how long the DUST view may stand still, and wait in all, before it counts as behind. */
  atTip?: AtTipOptions;
  onNote?: (message: string) => void;
}

/** Waits until the DUST view has every event the indexer holds now, and answers where it stood; the caller decides what a view that is behind may do. */
export async function dustViewAtTip(
  live: Pick<LiveWallet, 'wallet' | 'state'>,
  note: (s: string) => void,
  options: AtTipOptions = {}
): Promise<AtTipOutcome> {
  const http = dustIndexerHttpOf(live.wallet?.wallet?.dust);
  if (http === null)
    return { ok: false, why: "the installed DUST wallet names no indexer to read the network's newest block from" };
  return waitForDustAtTip(live, () => networkHeightAt(http), note, options);
}

/**
 * Builds the wallet with our DUST wallet and its fee floor in it, and stops the run when the floor is known not to be
 * in force.
 */
async function walletWithOurDust(
  logger: WalletLogger,
  cfg: WalletSettings,
  seed: string,
  network: NetworkName,
  root: string,
  note: (s: string) => void
): Promise<WalletWithDust> {
  const built = await buildWalletWithDust(loggerWithoutSecret(logger, seed), cfg, seed, network, root, { note });
  const installed = built.installed;
  note(`dust wallet ${installed.how} — ${installed.detail}`);
  /* Only a floor known to be missing stops the run: one that merely cannot be read back costs nothing if it is missing, since the node then refuses with no fee taken. */
  if (installed.how === 'refused' && floorKnownAbsent(installed.reason ?? 'unreadable')) {
    try {
      await built.wallet.stop();
    } catch {
      /* nothing useful to do */
    }
    throw new Error(
      `the dust wallet set-up did not complete with a fee floor in force: ${installed.detail}\n` +
        '  A fee that can come out at nothing selects no dust coin, and a transaction carrying\n' +
        '  no dust spend is refused by the node as malformed.\n' +
        '  Nothing has been submitted and nothing is at risk. This is a defect in the wallet\n' +
        '  set-up rather than a chain or funding problem, and re-running will not clear it.'
    );
  }
  if (installed.how === 'refused') {
    note('\x1b[33mthe fee floor could not be read back off the wallet, so nothing here can say');
    note('whether it is in force. Going on: if this fails at submission, that is why.\x1b[0m');
  }
  return built;
}

/** How long a wallet's first DUST read may take: from its kept state, and from the chain's first block. */
export const FIRST_READ_WITHIN_MS = { kept: 8 * 60_000, fromTheChain: 30 * 60_000 } as const;

/** Registers the NIGHT of a wallet that holds no DUST, waiting only when the wallet says that NIGHT has not yet made the registration's fee. */
async function registerOwnNightWhenNoDust(
  provider: MidnightWalletProvider,
  forkV9: bigint,
  read: { readonly bound: number; readonly usedCache: boolean },
  note: (s: string) => void
): Promise<'read' | 'not in time'> {
  const sides = registrationSidesSynced(provider.wallet, forkV9, note);
  /* A kept state that cannot read on would stop every later run the same way, so its caller reads afresh instead. */
  const late = Symbol('late');
  const synced = await withTimeout(
    'the wallet syncing before its NIGHT is registered for DUST',
    read.bound,
    sides
  ).catch((e: unknown) => {
    if (!read.usedCache) throw e;
    note(`  the kept DUST state could not be read on from: ${messageOf(e)}`);
    return late;
  });
  if (typeof synced === 'symbol') return 'not in time';
  if (synced.dust.balance(new Date()) > 0n) return 'read';
  const done = await registerNightForDust(
    provider.wallet,
    {
      verifyingKey: provider.unshieldedKeystore.getPublicKey(),
      sign: (payload) => provider.unshieldedKeystore.signDataAsync(payload)
    },
    {
      send: async (recipe) =>
        String(await provider.wallet.submitTransaction(await provider.wallet.finalizeRecipe(recipe))),
      synced: async () => synced
    }
  );
  if ('transaction' in done) {
    note(
      `no DUST, so ${done.registered} of this wallet's own NIGHT coin(s) were registered for DUST generation ` +
        `(fee ${done.fee}, transaction ${done.transaction.slice(0, 24)}…)`
    );
  }
  return 'read';
}

/** Why a wallet that must pay still has no DUST at the deadline, by what it holds: no NIGHT, or a DUST view that did not catch up. */
export function noDustAfterTheDeadline(night: bigint): string {
  if (night === 0n) {
    return (
      'the wallet still reports no DUST after the full deadline, and it holds no NIGHT.\n' +
      '  DUST is generated by registered NIGHT, so with none there is nothing to register and nothing to pay with.\n' +
      "  What resolves it: send NIGHT to this wallet's address, then start again; it registers that NIGHT itself."
    );
  }
  return (
    'the dust wallet still reports no DUST after the full deadline.\n' +
    `  It holds ${night} NIGHT, registered for DUST generation (here, if it was not already), so a balance should exist.\n` +
    '  This is most likely the dust wallet failing to sync rather than missing DUST.'
  );
}

/** Waits up to `bound` ms for the wallet to report a DUST balance, saying how it goes every ten seconds. */
async function waitForTheDust(
  live: LiveWallet,
  bound: number,
  note: (s: string) => void
): Promise<{ timedOut: boolean; waited: number }> {
  const startedAt = Date.now();
  let printed = 0;
  let timedOut = false;
  while (live.dust() === 0n) {
    const elapsed = Date.now() - startedAt;
    if (elapsed > bound) {
      timedOut = true;
      break;
    }
    if (elapsed - printed >= 10_000) {
      printed = elapsed;
      note(`  ${String(Math.round(elapsed / 1000)).padStart(3)}s  NIGHT ${live.night()}  DUST ${live.dust()}`);
    }
    await sleep(1_000);
  }
  const waited = Math.round((Date.now() - startedAt) / 1000);
  return { timedOut, waited };
}

/** Waits for the DUST view to reach the network's tip, and refuses a wallet that will pay when it does not. */
async function dustViewCaughtUp(
  live: LiveWallet,
  wallet: MidnightWalletProvider,
  options: BringUpOptions,
  note: (s: string) => void
): Promise<void> {
  const at = await dustViewAtTip(live, note, options.atTip);
  if (!('why' in at)) {
    note(`dust wallet caught up: ${describeDustView(at.applied, at.tip)}`);
  } else if (options.requireDust) {
    live.stop();
    try {
      await wallet.stop();
    } catch {
      /* the refusal below is what matters */
    }
    throw new Error(
      `${at.why}.\n` +
        '  A fee paid from a view behind the network can be refused by the node, so this wallet is not\n' +
        '  handed on. Nothing has been submitted and nothing is at risk. Start again; if it stops at the\n' +
        "  same place, the indexer or this machine's connection to it is where to look."
    );
  } else {
    note(`\x1b[33m${at.why}; anything this wallet pays may be refused (error 170)\x1b[0m`);
  }
}

/** Builds the wallet, starts it, subscribes to it, and waits until it can be used. The subscription comes after the start: before it, nothing ever changes. */
export async function bringUpWallet(
  logger: unknown,
  cfg: unknown,
  seed: string,
  network: NetworkName,
  root: string,
  options: BringUpOptions = {}
): Promise<LiveWallet> {
  if (!isLogger(logger) || !isSettings(cfg)) throw new Error('no logger or no network was given to the wallet');
  const note = options.onNote ?? (() => undefined);
  const { unshieldedToken } = await import('@midnightntwrk/midnight-js-protocol/v9');
  const NIGHT = unshieldedToken().raw;

  let wallet: MidnightWalletProvider | null = null;
  let payerDust: PayerDust | null = null;
  let latest: WalletState | null = null;
  let sub: { unsubscribe(): void } | null = null;
  let waited: number;
  let shieldedOutcome: ShieldedWaitOutcome | null = null;

  const live: LiveWallet = {
    get wallet() {
      if (wallet === null) throw new Error('the wallet was asked for before it was built');
      return wallet;
    },
    get payerDust() {
      if (payerDust === null) throw new Error('the wallet was asked for before it was built');
      return payerDust;
    },
    state: () => latest,
    dust: () => {
      try {
        return latest?.dust.balance(new Date()) ?? 0n;
      } catch {
        /* A view that cannot date its DUST yet has none to spend. */
        return 0n;
      }
    },
    night: () => latest?.unshielded.balances[NIGHT] ?? 0n,
    synced: () => {
      return latest !== null && [latest.unshielded, latest.shielded, latest.dust].every(complete);
    },
    shieldedScan: () => shieldedOutcome,
    stop: () => {
      try {
        sub?.unsubscribe();
      } catch {
        /* already gone */
      }
    }
  };

  const waitForShielded = () =>
    waitForShieldedScan(live, note, {
      ...(options.shieldedTimeoutMs === undefined ? {} : { timeoutMs: options.shieldedTimeoutMs })
    });

  /* A saved state that no longer matches the chain sits at zero DUST for ever, so a restored wallet that misses its limit is built again without it. */
  for (let attempt = 1; ; attempt++) {
    /* Our DUST wallet, with its fee floor, goes into every attempt, and into a wallet that will not pay: the testkit's own,
     * never started, would hold the facade at ledger 8. */
    const built: WalletWithDust =
      options.withDust === false
        ? await buildWalletWithDust(loggerWithoutSecret(logger, seed), cfg, seed, network, root, { note })
        : await walletWithOurDust(logger, cfg, seed, network, root, note);
    const { forkV9 } = built;
    payerDust = built.payerDust;
    const usedCache = built.installed.how === 'restored';
    const mine = built.wallet;
    wallet = mine;

    /* `true` would wait for funds, which can ask the faucet and send a registration nobody asked for. */
    await mine.start(false);
    /* Nothing is written before the facade writes for ledger 9, which a fresh shielded wallet reaches only once it crosses the fork. */
    await facadeAtLedger9(mine.wallet, forkV9, note);

    latest = null;
    sub = mine.wallet.state().subscribe({
      next: (state) => {
        latest = state;
      }
    });

    if (options.withDust === false) {
      if (options.withShielded) shieldedOutcome = await waitForShielded();
      return live;
    }

    /* A restored wallet reads only what happened since it was saved, but an indexer can still take minutes over that. */
    const bound = usedCache
      ? (options.cachedTimeoutMs ?? FIRST_READ_WITHIN_MS.kept)
      : (options.coldTimeoutMs ?? FIRST_READ_WITHIN_MS.fromTheChain);
    note(
      usedCache
        ? 'catching the restored dust wallet up to the tip'
        : 'waiting for the dust wallet to sync from genesis (10 minutes or more for a wallet that has paid many fees)'
    );

    const first = await registerOwnNightWhenNoDust(mine, forkV9, { bound, usedCache }, note);
    const dust = first === 'read' ? await waitForTheDust(live, bound, note) : { timedOut: true, waited: 0 };
    const timedOut = dust.timedOut;
    waited = dust.waited;

    if (!timedOut) break;

    if (usedCache) {
      note(
        '  the restored wallet did not reach a DUST balance in time — setting the cache aside and syncing from scratch'
      );
      live.stop();
      try {
        await mine.stop();
      } catch {
        /* nothing useful to do */
      }
      note(`  ${setSavedDustAside(root, network, seed)}`);
      continue;
    }

    live.stop();
    if (options.requireDust) throw new Error(noDustAfterTheDeadline(live.night()));
    note(
      `no DUST after ${waited}s — a transaction it pays for carries no DUST spend and is refused (BalanceCheckOverspend, 138)`
    );
    break;
  }

  note(`wallet ready after ${waited}s — NIGHT ${live.night()}, DUST ${live.dust()}`);

  /* A balance is not a view read up to date, and a fee proved from a view that is behind is refused by the node (170). */
  if (options.withDust) await dustViewCaughtUp(live, live.wallet, options, note);

  if (options.withShielded) shieldedOutcome = await waitForShielded();

  return live;
}
