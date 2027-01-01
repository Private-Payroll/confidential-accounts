/** Money put into a transaction as balancing does, on the ledger's own transactions, their proofs left empty. */
import {
  CostModel,
  createShieldedCoinInfo,
  type PreBinding,
  type PreProof,
  type SignatureEnabled,
  type Transaction,
  UnshieldedOffer,
  type UtxoOutput,
  type UtxoSpend,
  ZswapLocalState,
  ZswapOffer,
  ZswapOutput,
  type ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';

import { proven } from './what-leaves-this-wallet.js';

/** A proof as the ledger writes one that proves nothing. */
const NO_PROOF = new TextEncoder().encode('midnight:proof-versioned:\u0001\u0000');

const NOTHING = new Uint8Array();

/** The transaction with an empty proof wherever it needs one; `verifierKey` is that of the contract it calls, if any. */
export const provedEmptily = (tx: Transaction<SignatureEnabled, PreProof, PreBinding>, verifierKey?: Uint8Array) =>
  tx.prove(
    {
      check: () => Promise.resolve([]),
      prove: () => Promise.resolve(NO_PROOF),
      lookupKey: () => Promise.resolve(verifierKey && { proverKey: NOTHING, verifierKey, ir: NOTHING })
    },
    CostModel.initialCostModel()
  );

/** The public coins of one place in a transaction. */
export interface Place {
  readonly spends?: readonly UtxoSpend[];
  readonly makes?: readonly UtxoOutput[];
}

export const offerOf = ({ spends = [], makes = [] }: Place) => UnshieldedOffer.new([...spends], [...makes], []);

type AnIntent = NonNullable<ReturnType<typeof proven>['intents']> extends Map<number, infer One> ? One : never;

/** The same transaction with each of its intents changed. */
export const withEachIntent = (raw: Uint8Array, change: (intent: AnIntent, segment: number) => void): Uint8Array => {
  const tx = proven(raw);
  const intents = new Map(tx.intents);
  for (const [segment, intent] of intents) change(intent, segment);
  tx.intents = intents;
  return tx.serialize();
};

/** A private coin of `token` made out to these two keys, in an offer of its own. */
export const privateCoinFor = (
  token: string,
  value: bigint,
  { coinPublicKey, encryptionPublicKey }: Pick<ZswapSecretKeys, 'coinPublicKey' | 'encryptionPublicKey'>
): ZswapOffer<PreProof> =>
  ZswapOffer.fromOutput(
    ZswapOutput.new(createShieldedCoinInfo(token, value), 0, coinPublicKey, encryptionPublicKey),
    token,
    value
  );

/** One private coin of `spent` that these keys hold, spent, with this change made beside it. */
export function privatelySpent(
  zswap: ZswapSecretKeys,
  token: string,
  spent: bigint,
  change: readonly ZswapOffer<PreProof>[] = []
): ZswapOffer<PreProof> {
  const wallet = new ZswapLocalState().apply(zswap, privateCoinFor(token, spent, zswap));
  const [ours] = wallet.coins;
  if (ours === undefined) throw new Error('no private coin to spend');
  const [, input] = wallet.spend(zswap, ours, 0);
  return change.reduce((offer, one) => offer.merge(one), ZswapOffer.fromInput(input, token, spent));
}
