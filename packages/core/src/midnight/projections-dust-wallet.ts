/**
 * The DUST wallet that syncs by projections, run by the person's wallet in the browser and by the service's fee payer in node:
 * only types are imported until it is built, and the indexer is read with `fetch`, so it loads in both.
 */
import type { ForkingDustConfiguration, ForkingDustWalletClass } from '@midnightntwrk/wallet-sdk';
import type { DefaultV1Configuration, SyncService as V1Sync } from '@midnightntwrk/wallet-sdk/dust/v1';
import type { CoreWallet, DefaultV2Configuration, SyncService as V2Sync } from '@midnightntwrk/wallet-sdk/dust/v2';

/** One field of a value whose shape is not known, or undefined. */
const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;

/**
 * The ledger version of the newest block the indexer holds. The wallet library's own probe asks for the chain's first block,
 * which on a chain past the ledger 9 fork names ledger 8, and a part started there holds the whole facade back.
 *
 * @throws {Error} When the indexer names no block, or one without a version.
 */
export async function tipProtocolVersion(
  indexerHttpUrl: string,
  post: (url: string, init: RequestInit) => Promise<{ json(): Promise<unknown> }> = (url, init) => fetch(url, init)
): Promise<bigint> {
  const answer = await post(indexerHttpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'query { block { protocolVersion } }' })
  });
  const version = field(field(field(await answer.json(), 'data'), 'block'), 'protocolVersion');
  if (typeof version !== 'number' && typeof version !== 'string') throw new Error('the indexer named no newest block');
  return BigInt(version);
}

/** What a projections DUST wallet is built from: what the forking wallet and each of its variants read. No rates are given,
 * so every side is valued against ledger 9's own. */
export type ProjectionsDustConfiguration = ForkingDustConfiguration &
  Omit<DefaultV1Configuration, 'dustParameters'> &
  Omit<DefaultV2Configuration, 'dustParameters'> &
  Readonly<{ indexerClientConnection: Readonly<{ indexerHttpUrl: string }>; dustParameters?: never }>;

/** The wallet class `projectionsDustWallet` answers: ledger 8 synced by events, ledger 9 by projections. */
export type ProjectionsDustWalletClass = ForkingDustWalletClass<
  V1Sync.WalletSyncUpdate,
  V2Sync.DustProjectionsUpdate,
  ProjectionsDustConfiguration
>;

/** How many blocks before the one the wallet had read are looked through again, in case the newest were replaced. */
export const READ_AGAIN_BLOCKS = 600;

/** What one pass over a wallet's DUST read. */
export interface DustPass {
  /** The block it looked for spends from, and the one it read to. */
  readonly lookedFrom: bigint;
  readonly readTo: bigint;
  /** The coins the wallet then holds, those set aside for a send among them, each by its nullifier. */
  readonly unspent: ReadonlySet<bigint>;
}

/** What the passes of a DUST wallet ask of whoever runs it, and what they tell. */
export interface WatchedDust {
  /** The lowest block a send still open left from, asked at every pass; null when none is open. */
  readonly lookFrom?: () => bigint | null;
  /** Told, before the pass is applied, that a coin's change is lost to this wallet for good: its DUST is to be begun again. */
  readonly foundLate?: (pass: DustPass) => void;
  /** Told at the end of each pass. */
  readonly onPass?: (pass: DustPass) => void;
}

type PassResult = Extract<V2Sync.DustProjectionsUpdate, { readonly _tag: 'StateUpdate' }>;

/**
 * The block a pass looks for spends from. A coin the wallet holds was still unspent at the last block it read, so
 * earlier blocks need no search, apart from a margin of `READ_AGAIN_BLOCKS`.
 */
const passLooksFrom = (state: CoreWallet, open: bigint | null): bigint => {
  const read = state.progress.highestIndex;
  const from = (open !== null && open < read ? open : read) - BigInt(READ_AGAIN_BLOCKS);
  return from > 0n ? from : 0n;
};

/** Every coin the wallet holds, those set aside among them, by its nullifier. */
const coinsHeld = ({ state, pendingDust }: CoreWallet): readonly bigint[] => [
  ...state.nullifiers.keys(),
  ...pendingDust.map(({ nullifier }) => nullifier)
];

const coinsSpent = ({ spentUtxos }: PassResult): ReadonlySet<bigint> =>
  new Set([...spentUtxos].map(([nullifier]) => nullifier));

/** The coins a wallet holds once a pass is applied to it. */
const coinsLeft = (state: CoreWallet, pass: PassResult): ReadonlySet<bigint> => {
  const spent = coinsSpent(pass);
  const added = [...pass.newUtxos].map(([nullifier]) => nullifier);
  return new Set([...coinsHeld(state), ...added].filter((coin) => !spent.has(coin)));
};

/**
 * Whether a pass leaves out a coin the chain has not spent: the library adds none that lies before the first free place in
 * the wallet's tree, which is where the change of a spend is when the wallet had already read past that spend's block.
 */
function leavesOutACoin(state: CoreWallet, pass: PassResult): boolean {
  const known = new Set([...coinsHeld(state), ...coinsSpent(pass)]);
  const firstFree = state.state.commitmentTreeFirstFree;
  return [...pass.newUtxos].some(([nullifier, { qdo }]) => qdo.mtIndex < firstFree && !known.has(nullifier));
}

/**
 * The library's projections sync, looking for the wallet's own spends from the block it had read and not from block 0 each
 * time, because a pass over the whole chain takes longer than the chain takes to move on.
 *
 * @param watched What the passes ask, and what they tell.
 * @returns The maker of the sync service, as the library's builder takes it.
 */
export async function spendsSinceTheLastRead(
  watched: WatchedDust = {}
): Promise<typeof V2Sync.makeEventLessSyncService> {
  const { SyncService } = await import('@midnightntwrk/wallet-sdk/dust/v2');
  const { DustNullifierTransactions, DustNullifierTransactionsDocument } =
    await import('@midnightntwrk/wallet-sdk/indexer-client');
  const { SubscriptionClient } = await import('@midnightntwrk/wallet-sdk/indexer-client/effect');
  const { Effect, Stream } = await import('effect');
  return (configuration) => {
    const library = SyncService.makeEventLessSyncService(configuration);
    return {
      ...library,
      updates: (state, secretKey) => {
        const lookedFrom = passLooksFrom(state, watched.lookFrom?.() ?? null);
        let read: DustPass | null = null;
        const passEnded = Effect.sync(() => {
          if (read !== null) watched.onPass?.(read);
        });
        return library.updates(state, secretKey).pipe(
          Stream.provideService(DustNullifierTransactions.tag, (asked) =>
            Stream.flatMap(SubscriptionClient, (client) =>
              client.subscribe(DustNullifierTransactionsDocument, { ...asked, fromBlock: Number(lookedFrom) })
            )
          ),
          Stream.tap((update) =>
            Effect.sync(() => {
              if (update._tag !== 'StateUpdate') return;
              const readTo = BigInt(update.latestBlock.height);
              read = { lookedFrom, readTo, unspent: coinsLeft(state, update) };
              if (leavesOutACoin(state, update)) watched.foundLate?.(read);
            })
          ),
          Stream.concat(Stream.execute(passEnded))
        );
      }
    };
  };
}

/**
 * The length of a whole nullifier in hex digits. The indexer is asked with the whole one, never with a shortened
 * beginning.
 */
const WHOLE_NULLIFIER = 64;

/**
 * Asks the indexer once whether the chain shows one DUST coin spent, from its first block to the newest.
 *
 * @param configuration The network and the indexer to ask.
 * @param coin The coin's nullifier.
 * @returns Whether a block holds a spend of it.
 * @throws When the indexer does not answer in a minute, which says nothing about the coin.
 */
export async function chainShowsDustSpent(
  configuration: Parameters<typeof V2Sync.makeIndexerSyncService>[0],
  coin: bigint
): Promise<boolean> {
  const { SyncService } = await import('@midnightntwrk/wallet-sdk/dust/v2');
  const { Effect, Layer, Option, Stream } = await import('effect');
  const indexer = SyncService.makeIndexerSyncService(configuration);
  return indexer.blockData().pipe(
    Effect.flatMap(({ height }) =>
      indexer.subscribeDustNullifierTransactions([coin], height, WHOLE_NULLIFIER).pipe(Stream.runHead)
    ),
    Effect.map(Option.isSome),
    Effect.provide(Layer.merge(indexer.connectionLayer(), indexer.queryClient())),
    Effect.scoped,
    Effect.timeout('1 minute'),
    Effect.runPromise
  );
}

/**
 * The SDK's DUST wallet with only its ledger 9 sync changed: replaying every DUST event since the fork takes hours.
 * A start past the fork begins on ledger 9 with nothing, which loses nothing: the fork wiped all DUST.
 *
 * @param configuration What the wallet and its two variants read.
 * @param watched What the ledger 9 passes ask, and what they tell.
 * @returns The wallet class, to start or to restore.
 */
export async function projectionsDustWallet(
  configuration: ProjectionsDustConfiguration,
  watched?: WatchedDust
): Promise<ProjectionsDustWalletClass> {
  const sdk = await import('@midnightntwrk/wallet-sdk');
  const { V1Builder } = await import('@midnightntwrk/wallet-sdk/dust/v1');
  const { V2Builder, SyncService } = await import('@midnightntwrk/wallet-sdk/dust/v2');
  const probed = {
    ...configuration,
    chainVersionProbe: async () =>
      sdk.ProtocolVersion.ProtocolVersion(
        await tipProtocolVersion(configuration.indexerClientConnection.indexerHttpUrl)
      )
  };
  const { v1, v2, migration } = sdk.dustVariantConfigurations(probed);
  const sync = await spendsSinceTheLastRead(watched);
  return sdk.CustomForkingDustWallet(
    probed,
    { builder: new V1Builder().withDefaults(), configuration: v1 },
    {
      builder: new V2Builder()
        .withDefaults()
        .withSync(sync, SyncService.makeEventLessSyncCapability)
        .withStartAuxDefaults()
        .withMigration(migration),
      configuration: v2
    }
  );
}
