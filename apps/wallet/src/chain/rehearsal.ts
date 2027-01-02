/** A pretend chain that runs the real wallet. */
import type { ProofErasedTransaction } from '@midnightntwrk/ledger-v9';
import { nativeToken, shieldedToken, Transaction } from '@midnightntwrk/ledger-v9';
import type { FinalizedTx, WalletSeeds } from '@midnightntwrk/wallet-sdk';
import {
  InMemoryTransactionHistoryStorage,
  NoOpTransactionHistoryStorage,
  ProtocolVersion,
  WalletFacade
} from '@midnightntwrk/wallet-sdk';
import type {
  AnyVersionUnboundTransaction,
  SubmissionEvent,
  SubmissionEventCases,
  SubmissionService,
  SubmissionServiceEffect
} from '@midnightntwrk/wallet-sdk/capabilities';
import {
  makeV9SimulatorBlockDataFetcher,
  makeV9SimulatorProvingService,
  makeV9SimulatorSubmissionService,
  V9
} from '@midnightntwrk/wallet-sdk/capabilities';
import { CustomDustWallet } from '@midnightntwrk/wallet-sdk/dust';
import * as DustV2 from '@midnightntwrk/wallet-sdk/dust/v2';
import { CustomShieldedWallet } from '@midnightntwrk/wallet-sdk/shielded';
import * as ShieldedV2 from '@midnightntwrk/wallet-sdk/shielded/v2';
import { CustomUnshieldedWallet, PublicKey } from '@midnightntwrk/wallet-sdk/unshielded';
import * as UnshieldedV2 from '@midnightntwrk/wallet-sdk/unshielded/v2';
import { Effect, Either, Exit, Scope, Stream } from 'effect';
import { registerNightForDust } from 'vaults-core/midnight/dust-registration.js';

import { NETWORK } from '../config.js';
import { type MoneyOf, secretKeysFor } from './balance.js';
import { carriedBy } from './carried.js';
import { heldAlone } from './coins-in-hand.js';
import { dustSecretKeyFor } from './dust.js';
import { type FacadeProving, seedsFor } from './facade.js';
import type { ChainReader } from './seen-on-the-chain.js';
import type { SendDoors } from './send.js';
import {
  type AtThePress,
  type Payment,
  type PendingSend,
  recordOf,
  sameAtThePress,
  type SendRecords,
  settled
} from './send-record.js';
import { unshieldedKeystoreFor } from './unshielded.js';

/**
 * A pretend chain that runs the real wallet: the SDK's own simulator behind the facade's own seams, started from this
 * account's real keys, so a send is exercised end to end under the ledger's rules with no network and no real money.
 */

/* A rehearsal dials nothing: these hosts are reserved never to resolve, so an attempt fails by name. */
const NOWHERE_HTTP = 'https://rehearsal.invalid/graphql';
const NOWHERE_WS = 'wss://rehearsal.invalid/graphql/ws';

/** The facade's fork schedule over the simulated chain: ledger-v9 from the start. */
const REHEARSAL_FORKS = { v9: ProtocolVersion.MinSupportedVersion };

/*
 * The simulator writes each pretend transaction to its history and reads it back as it syncs, so a rehearsal keeps the
 * SDK's in-memory store, dropped with it. No real payment reaches it; a live wallet's history is saved with the wallet.
 */

/*
 * The SDK's simulator sync for the public wallet never says it is done: it leaves the highest transaction at zero. The
 * simulator's state is the whole chain, so what was applied is recorded as the highest.
 */
const unshieldedSimSyncCapability = (): ReturnType<typeof UnshieldedV2.Sync.makeSimulatorSyncCapability> => {
  const inner = UnshieldedV2.Sync.makeSimulatorSyncCapability();
  return {
    applyUpdate: (state, update, activeRange) =>
      Either.map(inner.applyUpdate(state, update, activeRange), (next) =>
        UnshieldedV2.CoreWallet.updateProgress(next, {
          highestTransactionId: next.progress.appliedId
        })
      )
  };
};

/*
 * The simulator sync of the private and DUST wallets tells the facade its protocol version one state late, and sends
 * nothing more after the last block. Each update is handed over twice: the second only carries the version.
 */
const eachUpdateTwice =
  <Args extends unknown[], Update, Failure, Needs>(updates: (...args: Args) => Stream.Stream<Update, Failure, Needs>) =>
  (...args: Args): Stream.Stream<Update, Failure, Needs> =>
    Stream.flatMap(updates(...args), (update) => Stream.make(update, update));

const shieldedSimSyncService = (
  config: Parameters<typeof ShieldedV2.Sync.makeSimulatorSyncService>[0]
): ReturnType<typeof ShieldedV2.Sync.makeSimulatorSyncService> => {
  const inner = ShieldedV2.Sync.makeSimulatorSyncService(config);
  return { ...inner, updates: eachUpdateTwice(inner.updates) };
};

const dustSimSyncService = (
  config: Parameters<typeof DustV2.SyncService.makeSimulatorSyncService>[0]
): ReturnType<typeof DustV2.SyncService.makeSimulatorSyncService> => {
  const inner = DustV2.SyncService.makeSimulatorSyncService(config);
  return { ...inner, updates: eachUpdateTwice(inner.updates) };
};

/** The simulator's own clock, as the facade takes one: the DUST wallet projects generation from it, so both must agree. */
const simulatorClock = (simulator: V9.Simulator): { now: () => Date } => ({
  now: () => Effect.runSync(Effect.map(simulator.getLatestState(), V9.getCurrentTime))
});

/** The SDK's simulator submission service with promises for the facade's seam, in place of effects. */
const asPromiseSubmission = <T>(service: SubmissionServiceEffect<T>): SubmissionService<T> => {
  function submitTransaction(tx: T, waitForStatus: 'Submitted'): Promise<SubmissionEventCases.Submitted>;
  function submitTransaction(tx: T, waitForStatus?: 'InBlock'): Promise<SubmissionEventCases.InBlock>;
  function submitTransaction(tx: T, waitForStatus: 'Finalized'): Promise<SubmissionEventCases.Finalized>;
  function submitTransaction(tx: T, waitForStatus?: 'Submitted' | 'InBlock' | 'Finalized'): Promise<SubmissionEvent>;
  function submitTransaction(tx: T, waitForStatus?: 'Submitted' | 'InBlock' | 'Finalized'): Promise<SubmissionEvent> {
    return Effect.runPromise(service.submitTransaction(tx, waitForStatus));
  }
  return { submitTransaction, close: () => Effect.runPromise(service.close()) };
};

const standsForAProvenOne = (tx: unknown): tx is AnyVersionUnboundTransaction => tx instanceof Transaction;
const isProofErased = (tx: unknown): tx is ProofErasedTransaction => tx instanceof Transaction;

/**
 * The simulator's prover, which makes proof-erased transactions, handed to the facade as the prover it stands in for: the
 * same ledger class at another type state. Anything that is not a ledger-v9 transaction is refused.
 */
const simulatorProving = (): FacadeProving => {
  const inner = makeV9SimulatorProvingService();
  return {
    prove: async (tx) => {
      if (!(tx instanceof Transaction)) throw new Error('the rehearsal proves only ledger-v9 transactions.');
      const proved: unknown = await inner.prove(tx);
      if (!standsForAProvenOne(proved)) throw new Error('the simulator proved no ledger-v9 transaction.');
      return proved;
    }
  };
};

/** What a finished handle carries, as the simulator takes it. */
const proofErasedIn = (handle: unknown): ProofErasedTransaction => {
  const carried = carriedBy(handle);
  if (!isProofErased(carried)) throw new Error('the rehearsal submits only ledger-v9 transactions.');
  return carried;
};

/** The SDK's simulator submission service, taking the facade's finished handles. */
const simulatorSubmission = (simulator: V9.Simulator): SubmissionService<FinalizedTx> =>
  asPromiseSubmission(
    makeV9SimulatorSubmissionService<FinalizedTx>()({
      simulator: {
        submitTransaction: (handle) => Effect.asVoid(simulator.submitTransaction(proofErasedIn(handle))),
        getLatestState: () => simulator.getLatestState()
      }
    })
  );

export interface RehearsalOptions {
  /** STARs minted to the account's unshielded address at genesis. The
   * default mirrors the real test wallet: 5,000 tNIGHT. */
  readonly unshieldedStars?: bigint;
  /** STARs minted to the account's SHIELDED address at genesis, so a private
   * payment has coins to spend. */
  readonly shieldedStars?: bigint;
  /** The prover. Defaults to the SDK's simulator prover — no real proof,
   * milliseconds. The live path swaps this one value for the WASM prover. */
  readonly provingService?: FacadeProving;
  /**
   * The submission door; the SDK's simulator submission by default. A failing one is injected here, through the facade's
   * own seam, to rehearse a proof that succeeds and a submission that does not.
   */
  readonly submissionService?: SubmissionService<FinalizedTx>;
  /** A pretend chain that runs already, for a second tab of the same wallet; whoever started it stops it. */
  readonly simulator?: V9.Simulator;
  /** Skip the DUST registration step — for tests that exercise exactly the
   * cannot-pay-a-fee refusal. */
  readonly withoutDust?: boolean;
  /**
   * Where the facade's fork schedule puts ledger-v9; the start by default. Set later, as the live schedule has it, it
   * catches a wallet that never learned the chain had reached it.
   */
  readonly ledgerNineFrom?: ProtocolVersion.ProtocolVersion;
  /** The protocol version the pretend chain's blocks carry. Defaults to the
   * start. */
  readonly chainVersion?: ProtocolVersion.ProtocolVersion;
}

export interface Rehearsal {
  /** The real WalletFacade, over the pretend chain. Started and synced. */
  readonly facade: WalletFacade;
  /** The simulated ledger itself, for tests that check where money landed. */
  readonly simulator: V9.Simulator;
  /** The same ledger, asked as a send asks the indexer. */
  readonly chain: ChainReader;
  /** What the facade was started from: the account's own seeds. */
  readonly seeds: WalletSeeds;
  /** Advance the pretend clock — DUST generation accrues with it. */
  readonly fastForward: (seconds: bigint) => Promise<void>;
  readonly now: () => Date;
  readonly stop: () => Promise<void>;
}

/** What the pretend chain says of a transaction, in the indexer's own words. */
const chainOver = (simulator: V9.Simulator): ChainReader => ({
  status: async (identifier) => {
    const { blocks } = await Effect.runPromise(simulator.getLatestState());
    const held = blocks.flatMap((block) => block.transactions).find(({ tx }) => tx.identifiers().includes(identifier));
    if (held === undefined) return { found: false };
    const status = { success: 'SUCCESS', partialSuccess: 'PARTIAL_SUCCESS', failure: 'FAILURE' }[held.result.type];
    return { found: true, status };
  },
  newestBlock: async () => {
    const { blocks } = await Effect.runPromise(simulator.getLatestState());
    return { height: blocks.length, time: Date.now() };
  }
});

/** The three wallets over the simulated chain, started from this account's own keys. */
function simulatedWallets(
  identity: MoneyOf,
  account: number,
  simulator: V9.Simulator,
  keystore: ReturnType<typeof unshieldedKeystoreFor>,
  shieldedKeys: ReturnType<typeof secretKeysFor>
) {
  /*
   * The three wallets over the simulator's seams: one capability of each is the SDK's simulator one, and the keys are
   * derived as the live doors derive them.
   */
  const shielded = CustomShieldedWallet(
    {
      networkId: NETWORK,
      simulator,
      txHistoryStorage: new InMemoryTransactionHistoryStorage(
        ShieldedV2.TransactionHistory.ShieldedTransactionHistoryEntrySchema
      ),
      indexerClientConnection: { indexerHttpUrl: NOWHERE_HTTP }
    },
    new ShieldedV2.V2Builder()
      .withTransactionType<ProofErasedTransaction>()
      .withSync(shieldedSimSyncService, ShieldedV2.Sync.makeSimulatorSyncCapability)
      .withSerializationDefaults()
      .withTransacting(ShieldedV2.Transacting.makeSimulatorTransactingCapability)
      .withCoinSelectionDefaults()
      .withCoinsAndBalancesDefaults()
      .withKeysDefaults()
      .withStartAuxDefaults()
      .withTransactionHistory(ShieldedV2.TransactionHistory.makeSimulatorTransactionHistoryService)
  ).startWithSecretKeys(shieldedKeys);

  const unshielded = CustomUnshieldedWallet(
    {
      networkId: NETWORK,
      simulator,
      txHistoryStorage: new InMemoryTransactionHistoryStorage(
        UnshieldedV2.TransactionHistory.UnshieldedTransactionHistoryEntrySchema
      )
    },
    new UnshieldedV2.V2Builder()
      .withSync(UnshieldedV2.Sync.makeSimulatorSyncService, unshieldedSimSyncCapability)
      .withSerializationDefaults()
      .withTransactingDefaults()
      .withSigningDefaults()
      .withCoinSelectionDefaults()
      .withCoinsAndBalancesDefaults()
      .withKeysDefaults()
      .withTransactionHistoryDefaults()
  ).startWithPublicKey(PublicKey.fromKeyStore(keystore));

  const dust = CustomDustWallet(
    {
      networkId: NETWORK,
      simulator,
      costParameters: { feeBlocksMargin: 5 },
      txHistoryStorage: new InMemoryTransactionHistoryStorage(
        DustV2.TransactionHistory.DustTransactionHistoryEntrySchema
      ),
      indexerClientConnection: { indexerHttpUrl: NOWHERE_HTTP }
    },
    new DustV2.V2Builder()
      .withTransactionType<ProofErasedTransaction>()
      .withSync(dustSimSyncService, DustV2.SyncService.makeSimulatorSyncCapability)
      .withSerializationDefaults()
      .withTransacting(DustV2.Transacting.makeSimulatorTransactingCapability)
      .withCoinSelectionDefaults()
      .withCoinsAndBalancesDefaults()
      .withKeysDefaults()
      .withStartAuxDefaults()
      .withTransactionHistory(DustV2.TransactionHistory.makeSimulatorTransactionHistoryService)
  ).startWithSecretKey(dustSecretKeyFor(identity, account));
  return { shielded, unshielded, dust };
}

/** Registers the account's public NIGHT for DUST on the simulated chain and lets a day of DUST accrue. */
async function registeredForDust(
  facade: WalletFacade,
  simulator: V9.Simulator,
  keystore: ReturnType<typeof unshieldedKeystoreFor>,
  fastForward: (seconds: bigint) => Promise<void>
): Promise<void> {
  /*
   * The registration every wallet runs, against the pretend chain. A day of pretend time first, so the generation the SDK
   * projects from the coin's age already covers the fee.
   */
  await fastForward(86_400n);
  const done = await registerNightForDust(
    facade,
    { verifyingKey: keystore.getPublicKey(), sign: keystore.signDataAsync },
    {
      waitMs: 10_000,
      /*
       * Proved and submitted by the simulator directly, not through the facade: an injected failure is the send's to meet,
       * not this registration's.
       */
      send: async (registration) => {
        const unproven = carriedBy(registration.transaction);
        if (!(unproven instanceof Transaction))
          throw new Error('the rehearsal could not read its own DUST registration.');
        const proofErased = await makeV9SimulatorProvingService().prove(unproven);
        await Effect.runPromise(simulator.submitTransaction(proofErased));
        return proofErased.identifiers()[0] ?? '';
      }
    }
  );
  if (done.registered === 0) return;
  /* Another pretend day, so the registered NIGHT has generated DUST
   * worth spending — the state the real wallet reached. */
  await fastForward(86_400n);
  await facade.waitForSyncedState();
}

/**
 * A running rehearsal for one account: the simulated chain funded at genesis, the three wallets synced from it, and
 * DUST registered and generating, so fees can be paid.
 */
export async function startRehearsal(
  identity: MoneyOf,
  account: number,
  options: RehearsalOptions = {}
): Promise<Rehearsal> {
  const unshieldedStars = options.unshieldedStars ?? 5_000_000_000n;
  const shieldedStars = options.shieldedStars ?? 100_000_000n;
  const keystore = unshieldedKeystoreFor(identity, account);
  const shieldedKeys = secretKeysFor(identity, account);

  /* The simulator lives in an Effect scope; the scope is held open for the
   * rehearsal's life and closed by `stop`. */
  const scope = Effect.runSync(Scope.make());
  const simulator =
    options.simulator ??
    (await Effect.runPromise(
      Scope.extend(
        V9.Simulator.init({
          networkId: NETWORK,
          protocolVersion: options.chainVersion,
          genesisMints: [
            {
              type: 'unshielded',
              tokenType: nativeToken().raw,
              amount: unshieldedStars,
              recipient: keystore.getAddress(),
              /* NIGHT cannot be minted from nothing (supply invariant) — the
               * simulator claims it as a reward, which needs the verifying key. */
              verifyingKey: keystore.getPublicKey()
            },
            {
              type: 'shielded',
              tokenType: shieldedToken().raw,
              amount: shieldedStars,
              recipient: shieldedKeys
            }
          ]
        }),
        scope
      )
    ));

  const stopScope = (): Promise<void> => Effect.runPromise(Scope.close(scope, Exit.void)).then(() => undefined);

  try {
    const { shielded, unshielded, dust } = simulatedWallets(identity, account, simulator, keystore, shieldedKeys);
    const facade = await WalletFacade.init({
      configuration: {
        networkId: NETWORK,
        costParameters: { feeBlocksMargin: 5 },
        relayURL: new URL(NOWHERE_WS),
        indexerClientConnection: { indexerHttpUrl: NOWHERE_HTTP, indexerWsUrl: NOWHERE_WS },
        txHistoryStorage: new NoOpTransactionHistoryStorage(),
        forks: options.ledgerNineFrom === undefined ? REHEARSAL_FORKS : { v9: options.ledgerNineFrom }
      },
      shielded: () => shielded,
      unshielded: () => unshielded,
      dust: () => dust,
      provingService: () => options.provingService ?? simulatorProving(),
      submissionService: () => options.submissionService ?? simulatorSubmission(simulator),
      fetchBlockData: () => makeV9SimulatorBlockDataFetcher(simulator),
      clock: () => simulatorClock(simulator)
    });

    const seeds = seedsFor(identity, account);
    const fastForward = (seconds: bigint): Promise<void> => Effect.runPromise(simulator.fastForward(seconds));

    await facade.start(seeds);
    await facade.waitForSyncedState();

    if (!options.withoutDust) await registeredForDust(facade, simulator, keystore, fastForward);

    return {
      facade,
      simulator,
      chain: chainOver(simulator),
      seeds,
      fastForward,
      now: () => simulatorClock(simulator).now(),
      stop: async () => {
        await facade.stop().catch(() => {
          /* already stopping is fine */
        });
        await stopScope().catch(() => {
          /* scope already closed is fine */
        });
      }
    };
  } catch (e) {
    await stopScope().catch(() => {
      /* scope already closed is fine */
    });
    throw e;
  }
}

/**
 * What a rehearsal practises: a send as it goes; one whose proof takes as long as a real one may; and one the network
 * never answers after its proof succeeded.
 */
export type RehearsalScenario = 'ordinary' | 'slow-proving' | 'submission-fails';

/** How long the slow-proving rehearsal proof takes. Two minutes: "minutes",
 * as the design says to design for, without being unbearable to rehearse. */
export const SLOW_PROVING_MS = 120_000;

/** A prover that takes the time a real one may take, then proves the
 * simulator way, injected at the same seam the WASM prover is. */
const slowSimulatorProving = (delayMs: number): FacadeProving => {
  const inner = simulatorProving();
  return {
    prove: async (tx, protocolVersion) => {
      await new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      });
      return inner.prove(tx, protocolVersion);
    }
  };
};

/** A submission door where the network never answers, after the proof has succeeded, as a dropped connection reads. */
const refusingSubmission: SubmissionService<FinalizedTx> = {
  submitTransaction: (): Promise<never> =>
    Promise.reject(new Error('the connection to the node closed before any answer arrived')),
  close: () => Promise.resolve()
};

/** Records kept nowhere, for a pretend payment: the same refusals of a second one, with nothing written to the store. */
export function throwawaySendRecords(): SendRecords {
  const held = new Map<string, PendingSend>();
  const look = (payment: Payment, before?: AtThePress): AtThePress =>
    sameAtThePress({ records: [...held.values()], unread: [] }, payment, before);
  return {
    atThePress: (payment) => Promise.resolve().then(() => look(payment)),
    write: async (draft, before) => {
      await Promise.resolve();
      const record = recordOf(draft, 0, [...look(draft, before).keys()]);
      held.set(record.key, record);
    },
    takeBack: (key) => {
      held.delete(key);
      return Promise.resolve();
    },
    leftUnsaved: () => Promise.resolve(),
    settle: (key, outcome) => {
      const here = held.get(key);
      if (here !== undefined) held.set(key, settled(outcome)(here));
      return Promise.resolve();
    }
  };
}

export interface RehearsalDoors extends SendDoors {
  /** Ends the rehearsal chain behind the doors. */
  readonly stop: () => Promise<void>;
}

/**
 * Send doors over a rehearsal chain for one account, started on first use and shared by every send until `stop`; the
 * live doors take this place on a network.
 */
export function rehearsalDoors(
  identity: MoneyOf,
  account: number,
  scenario: RehearsalScenario = 'ordinary',
  options: { readonly slowMs?: number } = {}
): RehearsalDoors {
  let running: Promise<Rehearsal> | null = null;
  const rehearsal = (): Promise<Rehearsal> => {
    running ??= startRehearsal(identity, account, {
      provingService: scenario === 'slow-proving' ? slowSimulatorProving(options.slowMs ?? SLOW_PROVING_MS) : undefined,
      submissionService: scenario === 'submission-fails' ? refusingSubmission : undefined
    });
    return running;
  };
  return {
    facade: async () => (await rehearsal()).facade,
    /* The unshielded signer, derived per call: the keystore's own signing has the shape the SDK asks for. */
    signSegment: () => unshieldedKeystoreFor(identity, account).signDataAsync,
    inHand: heldAlone,
    /*
     * The pending record on a throwaway store, so a pretend payment never reaches the home screen, and a chain that
     * answers for what its blocks hold: a payment the network never took in ends only by its own deadline.
     */
    pending: throwawaySendRecords(),
    chain: {
      status: async (id) => (running === null ? { found: false } : (await running).chain.status(id)),
      newestBlock: async () => (running === null ? null : (await running).chain.newestBlock())
    },
    stop: async () => {
      if (!running) return;
      const r = await running.catch(() => null);
      running = null;
      await r?.stop();
    }
  };
}
