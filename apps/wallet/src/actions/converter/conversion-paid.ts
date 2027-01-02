/** Makes one whole conversion in the wallet's worker: from the kept request to what the chain shows of it. */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { ClosedRequest, ConverterError, LostRequest, type RequestStore, send } from 'native-token-converter';
import { causesOf } from 'vaults-core/midnight/wallet-sdk-failure.js';

import { paidFrom } from '../../chain/paid-in-the-worker.js';
import { liveChain } from '../../chain/the-live-chain.js';
import { unshieldedKeystoreFor } from '../../chain/unshielded.js';
import type { Answering } from '../../chain/wallet-worker.js';
import { NETWORK } from '../../config.js';
import type { AskedOfTheRow, ConversionAnswer, ConversionAsk, ConversionStopped } from './conversion-asked.js';
import { refuseNight } from './only-this-conversion.js';
import { type ConversionWallet, notGivenBack, NothingWasPaid, walletThatPaysFor } from './pays-a-conversion.js';
import { conversionDoors } from './providers.js';
import { whatBecameOfIt } from './what-became-of-it.js';

/**
 * The record of the conversion is kept on the screen's side. This lets the library read and write it from the worker.
 */
function rowOnTheScreen(ask: Answering<'conversion'>['askTheScreen']): RequestStore {
  const kept = async (asked: AskedOfTheRow): Promise<readonly string[]> => {
    const answer = await ask('conversion-row', asked);
    if (answer === 'closed') throw new ClosedRequest();
    if (answer === 'lost') throw new LostRequest();
    return answer;
  };
  return {
    attempts: () => kept({ wants: 'attempts' }),
    save: async (_request, txId) => {
      await kept({ wants: 'save', txId });
    }
  };
}

const stoppedBy = (error: ConverterError, { hasLeft }: ConversionWallet): ConversionStopped => {
  const own = causesOf(error).find((cause) => cause instanceof NothingWasPaid);
  return {
    txId: error.txId ?? null,
    hasLeft: hasLeft(),
    why: own?.why ?? null,
    short: own?.short ?? null
  };
};

/**
 * Sends one conversion, paid by and to the account named in the ask. With `look`, it only looks for one that was sent
 * before.
 */
export async function conversionPaid(
  { account, request, look }: ConversionAsk,
  by: Answering<'conversion'>
): Promise<ConversionAnswer> {
  const doors = await conversionDoors();
  if (look !== undefined) return whatBecameOfIt(doors, liveChain, request, look);
  refuseNight(request);
  return paidFrom(by, account, async ({ facade, untilRead, send: inHand, refused }, door) => {
    const keystore = unshieldedKeystoreFor(by.identity, account);
    const zswap = ZswapSecretKeys.fromSeed(by.identity.moneyAt(account).zswap);
    const wallet = walletThatPaysFor(request, {
      networkId: NETWORK,
      facade,
      untilRead,
      inHand,
      refused,
      own: { address: String(keystore.getAddress()), zswap },
      signSegment: keystore.signDataAsync,
      confirm: (fee) => by.askTheScreen('fee', fee),
      door
    });
    try {
      const { walletProvider, midnightProvider } = wallet;
      const publicDataProvider = wallet.heardBy(doors.publicDataProvider);
      const { txHash } = await send(
        { ...doors, publicDataProvider, walletProvider, midnightProvider },
        request,
        rowOnTheScreen(by.askTheScreen)
      );
      return { landed: txHash };
    } catch (cause) {
      if (!(cause instanceof ConverterError)) throw cause;
      return { stopped: stoppedBy(cause, wallet) };
    } finally {
      await wallet.end().catch(notGivenBack);
      zswap.clear();
    }
  });
}
