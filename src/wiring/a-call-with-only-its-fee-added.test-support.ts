/** A call with its DUST fee added by the wallet SDK's own dust wallet, as a fee sponsorship adds one, then bound. */
import { randomBytes } from 'node:crypto';

import * as L from '@midnightntwrk/ledger-v9';
import { CoinsAndBalances, CoreWallet, Keys, Transacting } from '@midnightntwrk/wallet-sdk/dust/v2';
import { Either } from 'effect';

import { type Call, callsIn, type Unproven } from './a-transaction-the-ledger-built.test-support.js';

/** A transaction as the fee sponsorship hands it back: its fee added and bound. */
export type Finished = L.Transaction<L.SignatureEnabled, L.PreProof, L.Binding>;

const NETWORK = 'undeployed';
const NIGHT = L.sampleSigningKey();
const DUST = L.sampleDustSecretKey();

/** A dust wallet holding one output generated from NIGHT claimed by a registered key, as the ledger's own tests make one. */
const aDustWallet = (): { readonly wallet: CoreWallet; readonly at: Date; readonly parameters: L.LedgerParameters } => {
  const parameters = L.LedgerParameters.initialParameters();
  let ledger = L.LedgerState.blank(NETWORK);
  let dust = new L.DustLocalState(parameters.dust);
  let at = new Date(0);
  const apply = (tx: L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>, strictness: L.WellFormedStrictness) => {
    const seconds = BigInt(at.getTime() / 1000);
    const block = { secondsSinceEpoch: seconds, secondsSinceEpochErr: 0, parentBlockHash: '00'.repeat(32) };
    const [next, result] = ledger.apply(
      tx.wellFormed(ledger, strictness, at),
      new L.TransactionContext(ledger, { ...block, lastBlockTime: seconds })
    );
    if (result.type !== 'success') throw new Error(`the ledger refused a step towards DUST: ${result.error ?? ''}`);
    ledger = next;
    dust = dust.replayEvents(DUST, result.events);
  };
  const night = L.signatureVerifyingKey(NIGHT);
  const registering = L.Intent.new(at);
  registering.dustActions = new L.DustActions<L.SignatureEnabled, L.PreProof>(
    'signature',
    'pre-proof',
    at,
    [],
    [new L.DustRegistration<L.SignatureEnabled>('signature', night, DUST.publicKey, 0n)]
  );
  const unsigned = new L.WellFormedStrictness();
  unsigned.enforceBalancing = false;
  unsigned.verifySignatures = false;
  apply(L.Transaction.fromParts(NETWORK, undefined, undefined, registering), unsigned);
  ledger = ledger.testingDistributeNight(L.addressFromKey(night), 1_000_000n, at);
  const nonce = randomBytes(32).toString('hex');
  const claim = new L.ClaimRewardsTransaction(
    'signature-erased',
    NETWORK,
    1_000_000n,
    night,
    nonce,
    new L.SignatureErased()
  );
  apply(L.Transaction.fromRewards(claim), new L.WellFormedStrictness());
  at = new Date(at.getTime() + Number(parameters.dust.timeToCapSeconds) * 1000);
  return { wallet: CoreWallet.init(dust.processTtls(at), DUST, NETWORK), at, parameters: ledger.parameters };
};

let held: ReturnType<typeof aDustWallet> | undefined;

const fees = new WeakMap<Unproven, L.UnprovenTransaction>();

/** The transaction paying `call`'s fee, as the SDK's dust wallet balances one; the same one each time it is asked. */
export const theFeeFor = (call: Unproven): L.UnprovenTransaction => {
  const known = fees.get(call);
  if (known !== undefined) return known;
  held ??= aDustWallet();
  const keys = Keys.makeDefaultKeysCapability();
  const coins = CoinsAndBalances.makeDefaultCoinsAndBalancesCapability(undefined, () => ({ keysCapability: keys }));
  const transacting = new Transacting.TransactingCapabilityImplementation(
    NETWORK,
    { feeBlocksMargin: 5 },
    () => CoinsAndBalances.chooseCoin,
    () => coins,
    () => keys
  );
  const ttl = new Date(held.at.getTime() + 3_600_000);
  const balanced = transacting.balanceTransactions(DUST, held.wallet, [call], ttl, held.at, held.parameters);
  if (Either.isLeft(balanced)) throw new Error(`the dust wallet could not pay the fee: ${balanced.left.message}`);
  const [fee] = balanced.right;
  fees.set(call, fee);
  return fee;
};

/** The DUST `theFeeFor(call)` spends, as a wallet's fee estimate states it. */
export const dustSpentOn = (call: Unproven): bigint =>
  [...(theFeeFor(call).intents?.values() ?? [])]
    .flatMap((i) => i.dustActions?.spends ?? [])
    .reduce((total, spend) => total + spend.vFee, 0n);

/** What a test has a sponsorship slip in beside the fee, in an intent of its own: calls, or a DUST registration. */
export interface SlippedIn {
  readonly calls?: readonly Call[];
  readonly dustRegistered?: boolean;
}

/** `call` with its fee added and the whole bound, read back from its bytes as a wallet reads it. */
export const withItsFeeAdded = (call: Unproven, slipped?: SlippedIn): Finished => {
  let finished = call.merge(theFeeFor(call));
  if (slipped !== undefined) {
    const [extra] =
      callsIn(slipped.calls ?? [], { dustRegistered: slipped.dustRegistered ?? false }).intents?.values() ?? [];
    if (extra === undefined) throw new Error('the ledger built no intent to slip in');
    finished = finished.addIntent({ tag: 'random' }, extra);
  }
  return L.Transaction.deserialize('signature', 'pre-proof', 'binding', finished.bind().serialize());
};
