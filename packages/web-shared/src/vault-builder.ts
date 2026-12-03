/** A company vault's transactions, built and proved in the proving worker on the signer's own device; none carries a
 * coin of the device's, and the keys the call builder asks for come from randomness nobody keeps. */
import type * as Ledger from '@midnightntwrk/ledger-v9';

import type { Witnesses } from '../../../contracts/managed-vault/contract/index.js';
import type { Hex } from '../../../src/core/crypto.js';
import { INTENT_LIFETIME_MS } from '../../../src/midnight/intent-lifetime.js';
import type { NetworkName } from '../../../src/midnight/network.js';
import { type EventOnTheWire, indexForSpend } from '../../../src/midnight/note-index.js';
import { payeeAddress, unshieldedPayeeAddress } from '../../../src/midnight/payee-address.js';
import { STEP_LIMITS } from '../../../src/midnight/payment-plan.js';
import {
  pathFromWire,
  type PrivatePaymentOnTheWire,
  type PrivatePaymentOrderOnTheWire
} from '../../../src/midnight/private-payment-wire.js';
import { isSignatureKind } from '../../../src/midnight/signature-kind.js';
import { changeCoinOf } from '../../../src/midnight/vault-coins.js';
import { type Committee, committeeReplacement } from '../../../src/midnight/vault-committee.js';
import {
  type Note,
  type PaymentsFitAnswer,
  paymentsFitAnswer,
  type VaultNotes,
  withIndexRead,
  witnessesOver
} from '../../../src/midnight/vault-notes.js';
import { notePlaces } from '../../../src/midnight/vault-step-notes.js';
import { type ContractCalls, SPENDS_NO_COIN } from './contract-call-built.js';
import { PUBLIC_DEPOSIT_ENTRY, type PublicDepositCallRefusal, readPublicDepositCall } from './public-deposit-call.js';
import { DIGITS, noteFromWire, type NoteOnTheWire, servedFromWire } from './vault-notes-wire.js';
import type { Provable } from './vault-proof-workers.js';
export { newestTimeToLive, readTransaction, type TransactionRead } from './transaction-read-here.js';
export {
  confirmPayment,
  DIGITS,
  type NoteOnTheWire,
  notesForPayment,
  noteToWire,
  type PaymentConfirmation,
  poolAfterPayment
} from './vault-notes-wire.js';

export interface SigningKeyLike {
  readonly tag: string;
  readonly value: string;
}

/** A key or signature handed across the worker's wire, read as the ledger takes it.
 * @throws when its kind is not one the chain signs with. */
export const ledgerSigningKey = (k: SigningKeyLike): Ledger.SigningKey => {
  if (!isSignatureKind(k.tag)) throw new Error('this key is not of a kind the chain signs with, so nothing was built.');
  return { tag: k.tag, value: k.value };
};

export interface VaultBuilderDeps {
  readonly ledger: typeof Ledger;
  /** `@midnight-ntwrk/compact-runtime`'s `ContractState`, which the call builder reads. */
  readonly runtimeState: { deserialize(bytes: Uint8Array): unknown };
  /** Midnight.js's `createUnprovenDeployTxFromVerifierKeys` and `createUnprovenCallTxFromInitialStates`. */
  readonly contracts: ContractCalls;
  /** The vault's compiled contract, with its witnesses. */
  readonly compiled: unknown;
  /** The vault's compiled contract with the witnesses a payment out hands it. Absent where nothing pays out. */
  readonly compiledWith?: (witnesses: Witnesses<unknown>) => unknown;
  /** Hands out the vault circuits' verifying keys. */
  readonly zkConfig: unknown;
  /** Proves an unproven transaction. `circuit` names the one it calls, when it calls one. */
  readonly prove: (unproven: Provable, circuit?: string) => Promise<{ serialize(): Uint8Array }>;
  readonly network: NetworkName;
  readonly random?: (n: number) => Uint8Array;
  readonly now?: () => number;
}

export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h: string): Uint8Array => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};
export const HEX64 = /^[0-9a-f]{64}$/u;

/** Keys the call builder asks for, from randomness this function drops. */
export const throwawayKeys = (deps: Pick<VaultBuilderDeps, 'ledger' | 'random'>) => {
  const seed = (deps.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n))))(32);
  const keys = deps.ledger.ZswapSecretKeys.fromSeed(seed);
  const out = { coinPublicKey: keys.coinPublicKey, encryptionPublicKey: keys.encryptionPublicKey };
  seed.fill(0);
  try {
    keys.clear?.();
  } catch {
    /* nothing to clear */
  }
  return out;
};

/** The vault's deploy, held until its handover by a fresh BIP-340 key made here, which the page is given only to sign
 * that handover. */
export async function buildVaultDeploy(
  deps: VaultBuilderDeps,
  input: { readonly account: string }
): Promise<{ vault: string; temporaryKey: SigningKeyLike; proven: Uint8Array }> {
  const account = input.account.toLowerCase();
  if (!HEX64.test(account)) throw new Error("a vault is pinned to its company's account address, and this is not one.");
  const random = deps.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const secret = random(32);
  const temporaryKey = deps.ledger.signingKeyFromBip340(secret);
  secret.fill(0);
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildDeploy(
    deps.zkConfig,
    keys.coinPublicKey,
    { compiledContract: deps.compiled, args: [{ bytes: fromHex(account) }], signingKey: temporaryKey },
    keys.encryptionPublicKey,
    deps.network
  );
  const vault = String(built.public.contractAddress).toLowerCase();
  const proven = await deps.prove(built.private.unprovenTx);
  return { vault, temporaryKey: { tag: temporaryKey.tag, value: temporaryKey.value }, proven: proven.serialize() };
}

/** The vault's handover to the company's committee, signed by the temporary key alone; `counter` is the vault's
 * counter as the chain reports it, read just before. */
export async function buildCommitteeHandover(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly counter: bigint;
    readonly temporaryKey: SigningKeyLike;
    readonly to: Committee;
  }
): Promise<{ proven: Uint8Array }> {
  const L = deps.ledger;
  let update = committeeReplacement(L, { vault: input.vault, counter: input.counter, to: input.to });
  update = update.addSignature(0n, L.signData(ledgerSigningKey(input.temporaryKey), update.dataToSign));
  const ttl = new Date((deps.now ?? Date.now)() + INTENT_LIFETIME_MS);
  const unproven = L.Transaction.fromParts(
    deps.network,
    undefined,
    undefined,
    L.Intent.new(ttl).addMaintenanceUpdate(update)
  );
  const proven = await deps.prove(unproven);
  return { proven: proven.serialize() };
}

/** A deposit of the coin the device chose and recorded, built with the vault's state as served and the ledger
 * parameters the chain holds now, never the ledger's starting ones. */
export async function buildDeposit(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly coin: { readonly nonce: string; readonly token: string; readonly value: bigint };
    readonly state: Uint8Array;
    readonly parameters: Uint8Array;
  }
): Promise<{ proven: Uint8Array }> {
  const { nonce, token, value } = input.coin;
  if (!HEX64.test(nonce) || !HEX64.test(token) || value <= 0n) {
    throw new Error('this is not a coin a deposit can be made with, so nothing was built.');
  }
  if (!(input.parameters instanceof Uint8Array) || input.parameters.length === 0) {
    throw new Error(
      "the chain's current ledger parameters were not handed over, so nothing was built or sent. " +
        "Read them from the vault's payout state and pass them as the deposit's parameters."
    );
  }
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: 'deposit',
      contractAddress: input.vault.toLowerCase(),
      coinPublicKey: keys.coinPublicKey,
      /* A deposit spends nothing of the chain's, so the builder is given no commitment tree to read. */
      network: deps.network,
      read: { contract: input.state, zswap: SPENDS_NO_COIN, parameters: input.parameters },
      args: [{ nonce: fromHex(nonce), color: fromHex(token), value }]
    },
    keys.encryptionPublicKey
  );
  const proven = await deps.prove(built.private.unprovenTx, 'deposit');
  return { proven: proven.serialize() };
}

/** A public deposit of one public token and amount, which makes no coin; what is built is read back before it is
 * proved, and anything but exactly this one call is refused. */
export async function buildPublicDeposit(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly token: string;
    readonly amount: bigint;
    readonly state: Uint8Array;
    readonly parameters: Uint8Array;
  }
): Promise<{ proven: Uint8Array }> {
  const vault = String(input.vault).toLowerCase();
  if (
    !HEX64.test(vault) ||
    !HEX64.test(input.token) ||
    typeof input.amount !== 'bigint' ||
    input.amount <= 0n ||
    input.amount >= 1n << 128n
  ) {
    throw new Error(
      'this is not a public deposit a vault can take, so nothing was built. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  if (!(input.parameters instanceof Uint8Array) || input.parameters.length === 0) {
    throw new Error(
      "the chain's current ledger parameters were not handed over, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention."
    );
  }
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: PUBLIC_DEPOSIT_ENTRY,
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      /* A public deposit touches no private coin, so the builder is given no commitment tree to read. */
      network: deps.network,
      read: { contract: input.state, zswap: SPENDS_NO_COIN, parameters: input.parameters },
      args: [fromHex(input.token), input.amount]
    },
    keys.encryptionPublicKey
  );
  const refused = whyNotOnlyThisPublicDeposit(built.private.transaction, {
    vault,
    token: input.token,
    amount: input.amount
  });
  if (refused !== null)
    throw new Error(
      `${refused} Nothing was built. No money moved. Reload the page and try again; if it happens again, the service needs attention.`
    );
  const proven = await deps.prove(built.private.unprovenTx, PUBLIC_DEPOSIT_ENTRY);
  return { proven: proven.serialize() };
}

/** What the page says of a call that is not a public deposit into the vault, for each reason `readPublicDepositCall` gives. */
const WHY_NOT_A_PUBLIC_DEPOSIT: Readonly<Record<PublicDepositCallRefusal, string>> = {
  'not-the-call': "this does not call this vault's public deposit.",
  split:
    'this call is split across two parts of the transaction, so the chain could apply one part and refuse the other.',
  unread: 'what this call asks for could not be read.',
  'more-than-public': 'this call asks for more than public money.',
  'not-public': 'this call asks for money that is not a public token.',
  'not-one-token': 'this call does not ask for exactly the token and amount of this deposit.'
};

/** `null` only for a transaction that is one call, to this vault's public deposit, asking for exactly `amount` of
 * `token` in one part and nothing else; otherwise why not. */
export function whyNotOnlyThisPublicDeposit(
  tx: unknown,
  expect: { readonly vault: string; readonly token: string; readonly amount: bigint }
): string | null {
  if (
    typeof tx !== 'object' ||
    tx === null ||
    !('intents' in tx) ||
    !(tx.intents instanceof Map) ||
    tx.intents.size !== 1
  )
    return 'this is not one call to the vault.';
  if ('guaranteedOffer' in tx && tx.guaranteedOffer !== undefined && tx.guaranteedOffer !== null)
    return 'this would move private money as well.';
  if (
    'fallibleOffer' in tx &&
    tx.fallibleOffer !== undefined &&
    tx.fallibleOffer !== null &&
    !(tx.fallibleOffer instanceof Map && tx.fallibleOffer.size === 0)
  )
    return 'this would move private money as well.';
  const intent: unknown = [...tx.intents.values()][0];
  if (
    typeof intent !== 'object' ||
    intent === null ||
    !('actions' in intent) ||
    !Array.isArray(intent.actions) ||
    intent.actions.length !== 1
  )
    return 'this is not one call to the vault.';
  if (
    ('guaranteedUnshieldedOffer' in intent && (intent.guaranteedUnshieldedOffer ?? null) !== null) ||
    ('fallibleUnshieldedOffer' in intent && (intent.fallibleUnshieldedOffer ?? null) !== null)
  ) {
    return 'this already moves public money of its own.';
  }
  const deposit = readPublicDepositCall(intent.actions[0], expect.vault);
  if ('refused' in deposit) return WHY_NOT_A_PUBLIC_DEPOSIT[deposit.refused];
  if (deposit.colour !== expect.token.toLowerCase() || deposit.amount !== expect.amount) {
    return 'this call does not ask for exactly the token and amount of this deposit.';
  }
  return null;
}

export { hex as hexOfBytes };
export { PUBLIC_DEPOSIT_ENTRY };

/* ------------------------------------------------------------ a payment out */

/** The run a payment is made under, as the vault hands it to the account, its asset the token the vault sends; a round
 * with no bar of its own needs none beyond its vault's. */
const runOf = (order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>, payment: PrivatePaymentOnTheWire) => {
  const { required } = order;
  return {
    proposal: fromHex(order.proposal),
    runVault: fromHex(order.vault.toLowerCase()),
    root: fromHex(order.root),
    payees: BigInt(order.payees),
    opensAt: BigInt(order.opensAt),
    closesAt: BigInt(order.closesAt),
    required: typeof required === 'string' && DIGITS.test(required) ? BigInt(required) : 0n,
    salt: fromHex(order.salt),
    nonce: fromHex(payment.nonce),
    asset: fromHex(payment.token),
    path: pathFromWire(payment.path)
  };
};

export type { EventOnTheWire } from '../../../src/midnight/note-index.js';

/** The chain as one block saw it, each value its bytes. */
export interface PayoutChain {
  readonly blockHash: string;
  readonly vaultState: Uint8Array;
  readonly zswapState: Uint8Array;
  readonly parameters: Uint8Array;
  readonly accountState: Uint8Array;
}

/**
 * The vault's states at one block, and the company account read at that same block alone: what a vault call that
 * asks the account is built on.
 */
const atTheBlock = (chain: PayoutChain, account: string) => ({
  read: { contract: chain.vaultState, zswap: chain.zswapState, parameters: chain.parameters },
  account: { address: account, state: chain.accountState, blockHash: chain.blockHash }
});

/** Whether these notes can make these payments, one at a time, by the walk every such question is answered by.
 * @throws for a payment it cannot read, which is a failure to ask and not an answer about the notes. */
export function paymentsFitNotes(input: {
  readonly notes: readonly NoteOnTheWire[];
  readonly payments: readonly { readonly token: string; readonly amount: string }[];
}): PaymentsFitAnswer {
  const payments = input.payments.map((p) => {
    if (!HEX64.test(p.token) || !DIGITS.test(p.amount)) {
      throw new Error('a payment names no token or amount a note could cover, so the notes were not walked.');
    }
    return { token: p.token as Hex, amount: BigInt(p.amount) };
  });
  return paymentsFitAnswer({ notes: input.notes.map(noteFromWire) }, payments);
}

/** A payment's vault, account, round and leg, each checked as described in full, and the vault in the form a payment is
 * built with. @throws when any is not, before anything is built. */
const paymentDescribedInFull = (
  deps: Pick<VaultBuilderDeps, 'compiledWith'>,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>;
    readonly payment: PrivatePaymentOnTheWire;
  }
) => {
  const vault = input.vault.toLowerCase();
  const account = input.account.toLowerCase();
  const { order, payment } = input;
  if (!HEX64.test(vault) || !HEX64.test(account) || order.vault.toLowerCase() !== vault) {
    throw new Error("this payment is not for this vault and this company's account, so nothing was built.");
  }
  for (const h of [order.proposal, order.salt, order.root, payment.token, payment.blinding, payment.nonce]) {
    if (!HEX64.test(h)) throw new Error("this payment's round is not described in full, so nothing was built.");
  }
  for (const d of [order.payees, order.opensAt, order.closesAt, payment.amount]) {
    if (!DIGITS.test(d)) throw new Error("this payment's round is not described in full, so nothing was built.");
  }
  if (deps.compiledWith === undefined) {
    throw new Error('this device was not given the vault in the form a payment is built with, so nothing was built.');
  }
  return { vault, account, order, payment, compiledWith: deps.compiledWith };
};

/** One public payment out of the vault, built and proved here: no note is spent and no change comes back, and only a
 * leg named public whose address decodes as public is built. */
export async function buildPublicPayout(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>;
    readonly payment: PrivatePaymentOnTheWire;
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const { vault, account, order, payment, compiledWith } = paymentDescribedInFull(deps, input);
  if (payment.kind !== 'unshielded') {
    throw new Error('this payment is not a public one, so it is not built as one. Nothing was built.');
  }
  const payee = unshieldedPayeeAddress(payment.payee, deps.network);
  const amount = BigInt(payment.amount);
  if (amount <= 0n) throw new Error('a payment of nothing is not made, so nothing was built.');

  /* No note is handed in: the public payout spends none, and asking for one fails by name. */
  const pending: { spending?: Hex } = {};
  const compiled = compiledWith(witnessesOver(() => ({ notes: [] }), pending));
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: compiled,
      circuitId: 'payoutUnshielded',
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      ...atTheBlock(input.chain, account),
      args: [
        runOf(order, payment),
        /* The payee's public address in the recipient position, and nothing that could be a coin key. */
        fromHex(payee.userAddress),
        fromHex(payment.token),
        amount,
        fromHex(payment.blinding)
      ]
    },
    keys.encryptionPublicKey
  );
  if (pending.spending !== undefined) {
    throw new Error('the vault asked to spend a note for a public payment, so it was not sent. Nothing was sent.');
  }
  const proven = await deps.prove(built.private.unprovenTx, 'payoutUnshielded');
  return { proven: proven.serialize() };
}

/** Each note's index read now from the events of the transaction that created it, by the one function every spend
 * reads it by: the pool with each index read, and each note at its place. */
const indexesReadFromTheChain = async (
  vault: Hex,
  all: readonly { readonly note: Note; readonly events: readonly EventOnTheWire[] }[]
) => {
  let notes: VaultNotes = { notes: all.map((n) => n.note) };
  const places = [];
  for (const { note, events } of all) {
    const served = servedFromWire(events);
    const index = await indexForSpend(vault, note, {
      eventsOf: async (tx) => {
        if (!('hash' in tx) || tx.hash !== note.createdIn) {
          throw new Error("the chain's events handed over are not for the transaction that created this note.");
        }
        return served;
      }
    });
    notes = withIndexRead(notes, note.nonce, index);
    places.push({ nonce: fromHex(note.nonce), color: fromHex(note.token), value: note.value, mt_index: index });
  }
  return { notes, places };
};

/** One private payment out of the vault, built and proved here from the notes this device chose, each index read now
 * from the chain; the payee's two keys come from one decode of their address. */
export async function buildPayout(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>;
    readonly payment: PrivatePaymentOnTheWire;
    /** The note the vault is offered first, and the events of the transaction that created it. */
    readonly note: NoteOnTheWire;
    readonly events: readonly EventOnTheWire[];
    /** The further notes the same choice named, in place order, each with its creating transaction's events. */
    readonly further?: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
    readonly chain: PayoutChain;
    /** The vault's current nonce secret, opened on this device from the company's record of it. */
    readonly secret: string;
  }
): Promise<{ proven: Uint8Array; spent: string; change: NoteOnTheWire | null }> {
  const { vault, account, order, payment, compiledWith } = paymentDescribedInFull(deps, input);
  /* A payment the leg names as public is never built through the private payout, whatever its address reads as. */
  if (payment.kind !== 'shielded') {
    throw new Error('this payment is not a private one, so it is not built as one. Nothing was built.');
  }
  if (typeof input.secret !== 'string' || !HEX64.test(input.secret)) {
    throw new Error(
      "this device has not opened the vault's nonce secret, which a private payment out is made with, " +
        'so nothing was built.'
    );
  }
  const payee = payeeAddress(payment.payee, deps.network);
  const amount = BigInt(payment.amount);
  if (amount <= 0n) throw new Error('a payment of nothing is not made, so nothing was built.');
  const chosen = noteFromWire(input.note);
  const further = (input.further ?? []).map((f) => ({ note: noteFromWire(f.note), events: f.events }));
  const all = [{ note: chosen, events: input.events }, ...further];
  if (all.length > STEP_LIMITS.paymentNotes || new Set(all.map((n) => n.note.nonce)).size !== all.length) {
    throw new Error(`a payment draws on one to ${STEP_LIMITS.paymentNotes} different notes, so nothing was built.`);
  }
  if (all.some((n) => n.note.token !== payment.token) || all.reduce((t, n) => t + n.note.value, 0n) < amount) {
    throw new Error('the notes chosen do not cover this payment, so nothing was built.');
  }
  const { notes, places } = await indexesReadFromTheChain(vault as Hex, all);
  /* THE NOTES CHOSEN, WITH THE INDEXES JUST READ: the witness hands the circuit the first, and the call's further place the rest. */
  const pending: { spending?: Hex } = {};
  const secret = fromHex(input.secret);
  const compiled = compiledWith({
    ...witnessesOver(() => notes, pending, chosen.nonce),
    /* The vault's secret, for this one call; the vault refuses one that is not the secret it holds. */
    nonceSecret: (ctx: unknown) => [ctx, secret]
  });

  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: compiled,
      circuitId: 'payout',
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      /* The account's state as the same block saw it, and nothing else: no other contract is asked. */
      ...atTheBlock(input.chain, account),
      args: [
        runOf(order, payment),
        fromHex(payee.coinPublicKey),
        fromHex(payment.token),
        amount,
        fromHex(payment.blinding),
        /* The further notes chosen above, at the places the chain filed them; an unused place when there are none. */
        notePlaces(places.slice(1), STEP_LIMITS.paymentNotes - 1)
      ],
      /* The payee's wallet reads the payment with this key; it came out of the same decode as the coin key. */
      additionalCoinEncPublicKeyMappings: new Map([[payee.coinPublicKey, payee.encryptionPublicKey]])
    },
    keys.encryptionPublicKey
  );
  if (pending.spending !== chosen.nonce) {
    throw new Error(
      'the vault did not spend the note this device chose, so nothing was sent and the pool is unchanged.'
    );
  }
  const kept = changeCoinOf(built.private.nextZswapLocalState, vault as Hex);
  const proven = await deps.prove(built.private.unprovenTx, 'payout');
  return {
    proven: proven.serialize(),
    spent: chosen.nonce,
    change: kept === undefined ? null : { nonce: kept.nonce, token: kept.token, value: kept.value.toString() }
  };
}

/** Two to four of the vault's own notes of one token merged into one, built and proved here; the coin kept is read
 * from the call's outputs and must be worth every note spent, or nothing is sent. */
export async function buildMerge(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly notes: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
    readonly chain: PayoutChain;
    /** The vault's current nonce secret, opened on this device from the company's record of it. */
    readonly secret: string;
  }
): Promise<{ proven: Uint8Array; spent: string[]; kept: NoteOnTheWire }> {
  const vault = input.vault.toLowerCase();
  if (!HEX64.test(vault)) throw new Error("this is not a vault's address, so nothing was built.");
  if (deps.compiledWith === undefined) {
    throw new Error('this device was not given the vault in the form a merge is built with, so nothing was built.');
  }
  if (typeof input.secret !== 'string' || !HEX64.test(input.secret)) {
    throw new Error(
      "this device has not opened the vault's nonce secret, which a merge is made with, so nothing was built."
    );
  }
  const all = input.notes.map((n) => ({ note: noteFromWire(n.note), events: n.events }));
  if (
    all.length < 2 ||
    all.length > STEP_LIMITS.mergeNotes ||
    new Set(all.map((n) => n.note.nonce)).size !== all.length
  ) {
    throw new Error(`a merge combines two to ${STEP_LIMITS.mergeNotes} different notes, so nothing was built.`);
  }
  const token = all[0]!.note.token;
  if (all.some((n) => n.note.token !== token)) {
    throw new Error('a merge combines notes of one token, so nothing was built.');
  }
  const holds = all.reduce((t, n) => t + n.note.value, 0n);
  const { notes, places } = await indexesReadFromTheChain(vault as Hex, all);
  const pending: { spending?: Hex } = {};
  const secret = fromHex(input.secret);
  const compiled = deps.compiledWith({
    ...witnessesOver(() => notes, pending, all[0]!.note.nonce),
    /* The vault's secret, for this one call; the vault refuses one that is not the secret it holds. */
    nonceSecret: (ctx: unknown) => [ctx, secret]
  });
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: compiled,
      circuitId: 'mergeNotes',
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      read: { contract: input.chain.vaultState, zswap: input.chain.zswapState, parameters: input.chain.parameters },
      /* Every note at the place the chain filed it; the places past the last are unused. */
      args: [fromHex(token), notePlaces(places, STEP_LIMITS.mergeNotes)]
    },
    keys.encryptionPublicKey
  );
  const kept = changeCoinOf(built.private.nextZswapLocalState, vault as Hex);
  if (kept === undefined || kept.token !== token || kept.value !== holds) {
    throw new Error(
      'the merge built does not keep one coin worth every note it spends, so it was not sent and the pool is unchanged.'
    );
  }
  const proven = await deps.prove(built.private.unprovenTx, 'mergeNotes');
  return {
    proven: proven.serialize(),
    spent: all.map((n) => n.note.nonce),
    kept: { nonce: kept.nonce, token: kept.token, value: kept.value.toString() }
  };
}

/** A call into the vault that itself calls the company's account, built and proved against both contracts as one
 * block saw them. */
export async function vaultCallWithTheAccount(
  deps: VaultBuilderDeps,
  call: {
    readonly vault: string;
    readonly account: string;
    readonly circuitId: string;
    readonly args: unknown[];
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: call.circuitId,
      contractAddress: call.vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      ...atTheBlock(call.chain, call.account),
      args: call.args
    },
    keys.encryptionPublicKey
  );
  const proven = await deps.prove(built.private.unprovenTx, call.circuitId);
  return { proven: proven.serialize() };
}
export {
  buildAccountDeploy,
  buildVaultBornHeld,
  creationCarriedAgain,
  finishedCreation
} from './vault-creation-built.js';
