/**
 * A stand-in for the depositor's wallet that pays a page's deposit with its own private coin and takes its change back.
 * Its coins must be the first the chain holds, so seed it with `seedTransaction` before any other transaction that makes a coin.
 */
import * as L from '@midnightntwrk/ledger-v9';

export interface AWalletThatPaysPrivately {
  /** One transaction that gives this wallet one coin of `token` for each value, to seed the chain with first. */
  seedTransaction(token: string, values: readonly bigint[]): unknown;
  /** The page's deposit, paid for in the same section with one of this wallet's coins, not yet bound. */
  payFor(deposit: unknown): unknown;
}

export function aWalletThatPaysPrivately(
  network: string,
  seed = new Uint8Array(32).fill(0x61)
): AWalletThatPaysPrivately {
  const keys = L.ZswapSecretKeys.fromSeed(seed);
  let local = new L.ZswapLocalState();
  const used = new Set<string>();
  return {
    seedTransaction(token, values) {
      let offer: L.UnprovenOffer | undefined;
      for (const value of values) {
        const coin = L.createShieldedCoinInfo(token, value);
        const out = L.ZswapOffer.fromOutput(
          L.ZswapOutput.new(coin, 0, keys.coinPublicKey, keys.encryptionPublicKey),
          token,
          value
        );
        offer = offer === undefined ? out : offer.merge(out);
      }
      const tx = L.Transaction.fromParts(network, offer);
      const seeded = tx.guaranteedOffer;
      if (seeded === undefined) throw new Error('a seed of no value gives this stand-in nothing');
      local = local.apply(keys, seeded);
      return tx;
    },
    payFor(deposit) {
      if (!(deposit instanceof L.Transaction))
        throw new Error('this stand-in pays only for a transaction the ledger built');
      const owed = [...(deposit.guaranteedOffer?.deltas.entries() ?? [])].filter(([, v]) => v < 0n);
      if (owed.length !== 1)
        throw new Error(`this stand-in pays for one private token, and the deposit owes ${owed.length}`);
      const [token, delta] = owed[0]!;
      const need = -delta;
      const coin = [...local.coins].find(
        (c) => String(c.type) === token && c.value >= need && !used.has(String(c.nonce))
      );
      if (coin === undefined) throw new Error('this stand-in holds no coin that covers the deposit; seed it with more');
      used.add(String(coin.nonce));
      const [next, input] = local.spend(keys, coin, 0);
      local = next;
      let offer: L.UnprovenOffer = L.ZswapOffer.fromInput(input, token, coin.value);
      const rest = coin.value - need;
      if (rest > 0n) {
        const change = L.createShieldedCoinInfo(token, rest);
        offer = offer.merge(
          L.ZswapOffer.fromOutput(
            L.ZswapOutput.new(change, 0, keys.coinPublicKey, keys.encryptionPublicKey),
            token,
            rest
          )
        );
      }
      return deposit.merge(L.Transaction.fromParts(network, offer));
    }
  };
}
