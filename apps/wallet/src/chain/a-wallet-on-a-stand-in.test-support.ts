/** A person's wallet over the real library, a stand-in indexer and a browser of its own, for the tests of a running wallet. */
import { CostModel, Transaction } from '@midnightntwrk/ledger-v9';
import { MidnightBech32m, ShieldedAddress, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { addressFor, identityFromSecret, newSecret, type Secret } from 'midnight-identity';
import { openWalletCache, savedStateKeyOf, walletIdOf } from 'midnight-identity/store';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { filter, firstValueFrom, type Observable } from 'rxjs';

import { NETWORK } from '../config.js';
import { type CoinTold, IndexerForAWallet, nightCoin } from './an-indexer-for-a-wallet.test-support.js';
import { NIGHT_RAW } from './balance-state.js';
import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import type { WalletDoors } from './opened-wallet.js';
import { unshieldedAddressFor } from './public-address.js';
import type { OpenWallet, RunningWallet } from './running-wallet.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import { PARTS } from './wallet-parts.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ROWS = ['midnight-wallet-cache', 'checkpoints'] as const;

export interface WalletHere {
  readonly secret: Secret;
  readonly indexer: IndexerForAWallet;
  readonly browser: TestBrowser;
  readonly open: OpenWallet;
  readonly cache: ReturnType<typeof openWalletCache>;
  /** The two coins of 5,000 and 7,000 STARs the chain first paid the wallet's account 0. */
  readonly coins: readonly [CoinTold, CoinTold];
  /** The saved row of account 0 as it lies in the browser. */
  readonly row: () => Promise<unknown>;
  /** Puts back a row taken before, as if the page had been killed then. */
  readonly putBack: (row: unknown) => Promise<unknown>;
  /** What is in that row, once opened. */
  readonly saved: () => Promise<Record<string, unknown> | undefined>;
}

export function aWalletHere(): WalletHere {
  const indexer = new IndexerForAWallet();
  const browser = testBrowser();
  const secret = newSecret();
  const identity = identityFromSecret(secret);
  const savedStateKey = savedStateKeyOf(identity);
  const walletId = walletIdOf(secret);
  const whole = openWalletCache([], () => browser.factory);
  const cache = whole.of(walletId);
  const owner = unshieldedKeystoreFor(identity, 0).getAddress();
  const coins = [nightCoin(owner, 5_000n), nightCoin(owner, 7_000n)] as const;
  for (const coin of coins) indexer.move({ created: [coin] });
  return {
    secret,
    indexer,
    browser,
    cache: whole,
    open: { moneyAt: (account) => identity.moneyAt(account), walletId, savedStateKey, cache },
    coins,
    row: () => browser.raw(...ROWS, 'readonly', (store) => store.get([walletId, '0'])),
    putBack: (row) => browser.raw(...ROWS, 'readwrite', (store) => store.put(row, [walletId, '0'])),
    saved: async () => {
      const value = await cache.savedState(savedStateKey, '0');
      return typeof value === 'object' && value !== null ? { ...value } : undefined;
    }
  };
}

const neverAnswers = (): Promise<never> => new Promise(() => undefined);

/** A prover for a public payment with no fee, which has no proof in it: asked for a real proof, it fails. */
export const doorsHere = (services: WalletDoors['services'] = {}): Required<WalletDoors> => {
  const nothingToProve = () => Promise.reject(new Error('this payment holds no proof'));
  return {
    proving: {
      prove: async (tx) => {
        if (!(tx instanceof Transaction)) throw new Error('a payment of an earlier ledger');
        return tx.prove(
          { check: nothingToProve, prove: nothingToProve, lookupKey: nothingToProve },
          CostModel.initialCostModel()
        );
      }
    },
    services: {
      submissionService: () => ({ submitTransaction: neverAnswers, close: async () => undefined }),
      ...services
    }
  };
};

/** Stands in for the library's history of sends: it stores nothing, and its state fails when `records` does. */
export const recordsThatFail = (records: Observable<{ records: never[] }>) => {
  const done = async (): Promise<void> => undefined;
  return {
    start: done,
    stop: done,
    state: () => records,
    balanced: done,
    finalized: done,
    submitted: done,
    reverted: done,
    orphanBeyond: done,
    included: done,
    serializeState: async () => JSON.stringify({ version: 'v2', records: [] })
  };
};

/** The wallet's state once every part says it is complete. */
export const onceRead = (wallet: Pick<RunningWallet, 'facade'>) =>
  firstValueFrom(wallet.facade.state().pipe(filter((state) => state.isSynced)));

/** When each part was known to hold all the chain had, once all three were. */
export const onceHeard = (wallet: RunningWallet) =>
  firstValueFrom(wallet.parts.pipe(filter((known) => Object.keys(known).length === PARTS.length)));

/** Chooses the coins of a payment of `amount` to a stranger, in public or in private. */
export function chosenPayment(
  wallet: Pick<RunningWallet, 'facade'>,
  amount: bigint,
  kind: 'public' | 'private' = 'public'
) {
  const stranger = identityFromSecret(newSecret());
  const ttl = { ttl: new Date(Date.now() + 60 * 60_000), payFees: false };
  if (kind === 'private') {
    const receiverAddress = MidnightBech32m.parse(addressFor(stranger.moneyAt(0).zswap, NETWORK).bech32);
    return wallet.facade.transferTransaction(
      [
        {
          type: 'shielded',
          outputs: [{ type: NIGHT_RAW, receiverAddress: receiverAddress.decode(ShieldedAddress, NETWORK), amount }]
        }
      ],
      ttl
    );
  }
  const receiverAddress = MidnightBech32m.parse(unshieldedAddressFor(stranger, 0)).decode(UnshieldedAddress, NETWORK);
  return wallet.facade.transferTransaction(
    [{ type: 'unshielded', outputs: [{ type: NIGHT_UNSHIELDED_RAW, receiverAddress, amount }] }],
    ttl
  );
}

type Chosen = Awaited<ReturnType<typeof chosenPayment>>;

/** Signs and finishes a public payment whose coins are chosen. */
export const finished = async (wallet: RunningWallet, open: OpenWallet, chosen: Chosen) =>
  wallet.facade.finalizeRecipe(await wallet.facade.signRecipe(chosen, unshieldedKeystoreFor(open, 0).signDataAsync));

/** A public payment in hand, its coins chosen and given back if the wallet ends first. */
export const aSend = (wallet: RunningWallet, amount = 1_000n) =>
  wallet.send(
    () => chosenPayment(wallet, amount),
    (chosen) => wallet.facade.revert(chosen)
  );
