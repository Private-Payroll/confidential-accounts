/** A wallet that pays for conversions on a chain made in a test: the coins are the ledger's own, their proofs left empty. */
import {
  addressFromKey,
  Intent,
  LedgerParameters,
  type PreBinding,
  type PreProof,
  sampleIntentHash,
  SignatureEnabled,
  signatureVerifyingKey,
  signData,
  type SigningKey,
  Transaction,
  type UtxoOutput,
  type UtxoSpend,
  type ZswapOffer,
  ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { DefaultForkSchedule, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import type { BalancingRecipe, UnboundTransactionRecipe } from '@midnightntwrk/wallet-sdk-facade';
import { wrappedColour } from 'native-token-converter';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { theFeeFor } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';

import { carriedBy } from '../../chain/carried.js';
import {
  offerOf,
  privateCoinFor,
  privatelySpent,
  provedEmptily,
  withEachIntent
} from '../../chain/money-added.test-support.js';
import { proven } from '../../chain/what-leaves-this-wallet.js';
import { NETWORK } from '../../config.js';
import type { ChainWithTheConverter } from './a-chain-with-the-converter.test-support.js';

const { v9 } = DefaultForkSchedule;
const carried = (handle: unknown) => {
  const tx = carriedBy(handle);
  if (!(tx instanceof Transaction)) throw new Error('no transaction');
  return { raw: tx.serialize(), identifiers: tx.identifiers() };
};
const unbound = (raw: Uint8Array) => WalletTransaction.adopt('Unbound', proven(raw), v9);

/** A transaction that spends DUST for a fee, on this wallet's network. */
const aFee = (ttl: Date) => {
  const intent = Intent.new(ttl);
  const { intents } = theFeeFor(Transaction.fromParts('undeployed', undefined, undefined, Intent.new(ttl)));
  for (const { dustActions } of intents?.values() ?? []) intent.dustActions = dustActions;
  return Transaction.fromParts(NETWORK, undefined, undefined, intent);
};

/** What a test has the balancing do in place of what a right one does. */
export interface Changed {
  /** The public coins made beside the payment; its own change unless it is named. */
  readonly makes?: readonly UtxoOutput[];
  readonly spends?: readonly UtxoSpend[];
  /** The private coins made beside the payment. */
  readonly change?: readonly ZswapOffer<PreProof>[];
}

/** The facade of a wallet that holds 100 of a token in two public coins, and 100 of its private kind. */
export class FacadeThatPays {
  readonly zswap: ZswapSecretKeys;
  readonly address: string;
  readonly done: string[] = [];
  /** Every transaction that was submitted. */
  readonly finished: LedgerTransaction<'Finalized', 'v9'>[] = [];
  readonly balancedWith: { readonly ttl: Date; readonly tokenKindsToBalance?: unknown }[] = [];
  changed: Changed = {};
  /** What each step does first, which may throw. */
  first: Partial<Record<'balance' | 'sign' | 'finish' | 'submit', () => unknown>> = {};
  /** Whether what is submitted lands. */
  lands = true;
  readonly #night: SigningKey;
  readonly #token: string;
  readonly #converter: string;
  readonly #chain: ChainWithTheConverter;

  constructor(
    seeds: { readonly night: Uint8Array; readonly zswap: Uint8Array },
    { token, converter }: { readonly token: string; readonly converter: string },
    chain: ChainWithTheConverter
  ) {
    this.#night = { tag: 'schnorr', value: toHex(seeds.night) };
    this.zswap = ZswapSecretKeys.fromSeed(seeds.zswap);
    this.address = addressFromKey(signatureVerifyingKey(this.#night));
    this.#token = token;
    this.#converter = converter;
    this.#chain = chain;
  }

  async #step(name: 'balance' | 'sign' | 'finish' | 'submit'): Promise<void> {
    this.done.push(name);
    await this.first[name]?.();
  }

  readonly coin = (value: bigint, type = this.#token): UtxoSpend => ({
    value,
    owner: signatureVerifyingKey(this.#night),
    type,
    intentHash: sampleIntentHash(),
    outputNo: 0
  });

  adoptTransaction = (raw: Uint8Array) => unbound(raw);

  balanceUnboundTransaction = async (
    handle: WalletTransaction<'Unbound'>,
    options: { readonly ttl: Date; readonly tokenKindsToBalance?: 'all' | readonly string[] }
  ): Promise<UnboundTransactionRecipe> => {
    this.balancedWith.push(options);
    await this.#step('balance');
    const handed = carried(handle).raw;
    const isWrap = options.tokenKindsToBalance?.includes('unshielded') === true;
    const fee = aFee(options.ttl);
    const {
      spends = [this.coin(50n), this.coin(50n)],
      makes = [{ value: 40n, owner: this.address, type: this.#token }]
    } = this.changed;
    const base = !isWrap
      ? handed
      : withEachIntent(handed, (intent) => {
          intent.guaranteedUnshieldedOffer = offerOf({ spends, makes });
        });
    const privateId = toHex(wrappedColour(fromHex(this.#token), this.#converter));
    const { change = [privateCoinFor(privateId, 40n, this.zswap)] } = this.changed;
    const added = isWrap
      ? fee
      : fee.merge(Transaction.fromParts(NETWORK, privatelySpent(this.zswap, privateId, 100n, change)));
    return {
      type: 'UNBOUND_TRANSACTION',
      protocolVersion: v9,
      baseTransaction: unbound(base),
      balancingTransaction: WalletTransaction.adopt('Unproven', added, v9),
      blockData: {
        hash: '',
        height: 1,
        protocolVersion: Number(v9),
        ledgerParameters: LedgerParameters.initialParameters(),
        timestamp: new Date()
      }
    };
  };

  signRecipe = async (recipe: BalancingRecipe): Promise<BalancingRecipe> => {
    await this.#step('sign');
    if (recipe.type !== 'UNBOUND_TRANSACTION') throw new Error('not a call');
    const base = withEachIntent(carried(recipe.baseTransaction).raw, (intent, segment) => {
      const offer = intent.guaranteedUnshieldedOffer;
      if (offer === undefined || offer.inputs.length === 0) return;
      const signature = new SignatureEnabled(signData(this.#night, intent.signatureData(segment)));
      intent.guaranteedUnshieldedOffer = offer.addSignatures(offer.inputs.map(() => signature));
    });
    return { ...recipe, baseTransaction: unbound(base) };
  };

  finalizeRecipe = async (recipe: BalancingRecipe): Promise<WalletTransaction<'Finalized'>> => {
    await this.#step('finish');
    if (recipe.type !== 'UNBOUND_TRANSACTION') throw new Error('not a call');
    const added = Transaction.deserialize<SignatureEnabled, PreProof, PreBinding>(
      'signature',
      'pre-proof',
      'pre-binding',
      carried(recipe.balancingTransaction).raw
    );
    const base = proven(carried(recipe.baseTransaction).raw);
    return WalletTransaction.adopt('Finalized', base.bind().merge((await provedEmptily(added)).bind()), v9);
  };

  submitTransaction = async (handle: WalletTransaction<'Finalized'>): Promise<string> => {
    await this.#step('submit');
    const tx = LedgerTransaction.fromBytes('v9', 'Finalized', carried(handle).raw);
    this.finished.push(tx);
    if (this.lands) this.#chain.land(tx);
    return carried(handle).identifiers[0] ?? '';
  };

  revert = async (): Promise<void> => {
    this.done.push('given back');
  };
}
