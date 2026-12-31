/** The fee payer's own wallet, built and read by the real libraries over an indexer that shows it a DUST spend late. */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DustSecretKey } from '@midnightntwrk/ledger-v9';
import { type EnvironmentConfiguration, WalletSeeds } from '@midnightntwrk/testkit-js';
import { DustSecretKey as V8DustSecretKey } from '@midnightntwrk/wallet-sdk/ledger/v8';
import { filter, firstValueFrom } from 'rxjs';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { aDustChain, DUST_NETWORK } from 'vaults-core/testing/a-dust-chain.test-support.js';
import { anIndexerOverItsSocket } from 'vaults-core/testing/an-indexer-over-its-socket.test-support.js';
import { afterEach, expect, it, vi } from 'vitest';

import { buildWalletWithDust, dustCachePath, saveWalletState, walletCachePath } from './dust-wallet.js';
import { feePayerHeldFrom } from './fee-payer-held.js';
import type { LiveWallet } from './wallet-bringup.js';

const SEED = '0d'.repeat(32);
const ENVIRONMENT: EnvironmentConfiguration = {
  walletNetworkId: DUST_NETWORK,
  networkId: DUST_NETWORK,
  indexer: 'http://i.invalid/graphql',
  indexerWS: 'ws://i.invalid/graphql/ws',
  node: 'http://n.invalid',
  nodeWS: 'ws://n.invalid',
  faucet: undefined,
  proofServer: 'http://p.invalid'
};
type Logger = Parameters<typeof buildWalletWithDust>[0];
const isLogger = (lines: object): lines is Logger => 'info' in lines;
const LOGGER = { info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined };

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A payer's machine: the chain it reads, where its wallet is kept, and how it is brought up there. */
const aPayersMachine = () => {
  const root = mkdtempSync(join(tmpdir(), 'late-dust-'));
  const seed = WalletSeeds.fromMasterSeed(SEED).dust;
  const chain = aDustChain(DustSecretKey.fromSeed(seed));
  chain.grant();
  chain.empty(20);
  anIndexerOverItsSocket(chain.answers, chain.tells);
  const readToTheTip = (live: Pick<LiveWallet, 'wallet'>) =>
    firstValueFrom(
      live.wallet.wallet.dust.state.pipe(
        filter(({ progress }) => progress.highestIndex >= BigInt(chain.height()) && progress.isStrictlyComplete())
      )
    );
  /** The payer brought up as far as its DUST: built, and read to the newest block. */
  const bringUp = async (): Promise<LiveWallet> => {
    if (!isLogger(LOGGER)) throw new Error('no logger was given');
    const { wallet, payerDust } = await buildWalletWithDust(LOGGER, ENVIRONMENT, SEED, DUST_NETWORK, root, {
      note: () => undefined
    });
    await wallet.wallet.dust.start({ v8: V8DustSecretKey.fromSeed(seed), v9: DustSecretKey.fromSeed(seed) });
    const live: LiveWallet = {
      wallet,
      payerDust,
      state: () => null,
      dust: () => 0n,
      night: () => 0n,
      synced: () => true,
      shieldedScan: () => null,
      stop: () => undefined
    };
    await readToTheTip(live);
    return live;
  };
  const notes: string[] = [];
  return {
    chain,
    readToTheTip,
    bringUp,
    notes,
    held: (first: LiveWallet) =>
      feePayerHeldFrom(first, bringUp, { seed: SEED, network: DUST_NETWORK, root }, (line) => notes.push(line)),
    save: (live: LiveWallet) => saveWalletState(live.wallet, SEED, DUST_NETWORK, root),
    folder: join(root, '.wallet-state'),
    dustFile: dustCachePath(root, DUST_NETWORK, SEED),
    partFile: (part: 'shielded' | 'unshielded') => walletCachePath(root, DUST_NETWORK, SEED, part)
  };
};

it('sets its saved DUST aside, reads it from the chain, and holds the change of that spend again', async () => {
  const { chain, readToTheTip, bringUp, notes, held, save, folder, dustFile, partFile } = aPayersMachine();
  const first = await bringUp();
  chain.hidesSpends = true;
  chain.payFrom();
  chain.empty(3);
  await readToTheTip(first);
  await save(first);
  const before = readFileSync(dustFile, 'utf8');
  expect(readdirSync(folder)).toHaveLength(3);

  const holder = held(first);
  chain.hidesSpends = false;
  chain.empty();
  await vi.waitFor(() => expect(first.payerDust.foundLate.aborted).toBe(true), 10_000);
  await readToTheTip(first);
  await save(first);
  /* RED WHEN: the state that lost the coin is saved, and the next start goes on from it. */
  expect(existsSync(dustFile)).toBe(false);
  await vi.waitFor(() => expect(notes.join('\n')).toContain('is built again'), 10_000);

  /* RED WHEN: the saved DUST is deleted, or another part of the saved state goes with it. */
  const [aside, ...more] = readdirSync(folder).filter((name) => name.includes('set-aside'));
  expect(more).toEqual([]);
  if (aside === undefined) throw new Error('nothing was set aside');
  expect(readFileSync(join(folder, aside), 'utf8')).toBe(before);
  for (const part of ['shielded', 'unshielded'] as const) expect(readFileSync(partFile(part), 'utf8')).not.toBe('');
  /* RED WHEN: the operator is not told where the saved DUST went, or is shown a part of the wallet's seed with it. */
  expect(notes.join('\n')).toContain(aside.replace(SEED.slice(0, 16), '…'));
  expect(notes.join('\n')).not.toContain(SEED.slice(0, 16));

  const again = holder.settle();
  if (again === null) throw new Error('no wallet took over');
  const state = await firstValueFrom(again.facade.dust.state);
  /* RED WHEN: the payer goes on without the change of a spend it found late, and pays no fee with that DUST for good. */
  expect(state.totalCoins.map(({ token }) => token)).toEqual(chain.coins());
  await holder.save();
  expect(readFileSync(dustFile, 'utf8')).toContain('projections');
  await again.facade.dust.stop();
}, 60_000);

it('after a restart it gives no fee before the last one given has run out, unless its saved DUST knows that fee', async () => {
  const { chain, bringUp, held, save, dustFile } = aPayersMachine();
  const deadline = Date.now() + 240_000;
  const first = await bringUp();
  expect(first.payerDust).toMatchObject({ lastFeeEnds: null, noFeeBefore: null });
  const holder = held(first);
  await holder.feeGiven(deadline);
  await holder.save();
  await first.wallet.wallet.dust.stop();

  const knowing = await bringUp();
  /* RED WHEN: a payer whose saved DUST holds every coin it gave away is kept from paying after each restart. */
  expect(knowing.payerDust).toMatchObject({ lastFeeEnds: deadline, noFeeBefore: null });
  await held(knowing).feeGiven(deadline + 1_000);
  await knowing.wallet.wallet.dust.stop();

  chain.empty();
  const older = await bringUp();
  /* RED WHEN: a coin given after the last save is free again to a payer started from that save. */
  expect(older.payerDust.noFeeBefore).toBe(mayLandUntil(deadline + 1_000));
  await older.wallet.wallet.dust.stop();
  const lastSaved = readFileSync(dustFile, 'utf8');
  await save(older);
  /* RED WHEN: a payer that does not know its coins saves its DUST, and the next start takes that for knowing them. */
  expect(readFileSync(dustFile, 'utf8')).toBe(lastSaved);
  expect(held(older).noFeeBefore()).toBe(mayLandUntil(deadline + 1_000));
}, 60_000);
