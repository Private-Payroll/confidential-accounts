/** What the converter's library is given beside the wallet: the indexer, the converter's keys and this wallet's own prover. */
import { createLedger9ProofProvider, ZKConfigRegistry } from '@midnightntwrk/midnight-js-types';
import { converterOn, type ConverterProviders } from 'native-token-converter';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { publicDataProviderFor } from 'vaults-web-shared/public-data.js';

import { checkedKeysAt } from '../../chain/contract-keys.js';
import { walletKeyMaterial } from '../../chain/key-material.js';
import { browserProvingProvider } from '../../chain/proving.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, keysServedHere, NETWORK } from '../../config.js';

/** The folder of the wallet's keys that the converter's are served from. */
export const CONVERTER_KEYS_FOLDER = 'converter';

/** The converter's own files, each checked against the manifest that its library pins. */
export const converterKeys = () =>
  checkedKeysAt<'wrap' | 'redeem'>(keysServedHere(), CONVERTER_KEYS_FOLDER, converterOn(NETWORK).manifestHash);

export type ConversionDoors = Omit<ConverterProviders, 'walletProvider' | 'midnightProvider'>;

export async function conversionDoors(): Promise<ConversionDoors> {
  const zkConfigProvider = converterKeys();
  return {
    config: { networkId: NETWORK, ttlSeconds: INTENT_LIFETIME_MS / 1000 },
    publicDataProvider: await publicDataProviderFor({ indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL }),
    zkConfigProvider,
    proofProvider: createLedger9ProofProvider(
      browserProvingProvider(walletKeyMaterial(undefined, new ZKConfigRegistry([zkConfigProvider])))
    )
  };
}
