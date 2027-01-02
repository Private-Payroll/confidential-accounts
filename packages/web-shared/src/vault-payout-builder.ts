/**
 * A company vault's payouts and merges, built in the vault worker on the signer's own device. A merge is proved there; a
 * payout is proved there or at the server `prover` names.
 */

import type { ImpureCircuits } from 'vaults-contracts/vault';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { type EventOnTheWire, indexForSpend } from 'vaults-core/midnight/note-index.js';
import type { PayoutChain } from 'vaults-core/midnight/one-block-read.js';
import { payeeAddress, unshieldedPayeeAddress } from 'vaults-core/midnight/payee-address.js';
import { STEP_LIMITS } from 'vaults-core/midnight/payment-plan.js';
import {
  pathFromWire,
  type PrivatePaymentOnTheWire,
  type PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import { changeCoinOf } from 'vaults-core/midnight/vault-coins.js';
import { type Note, type VaultNotes, withIndexRead, witnessesOver } from 'vaults-core/midnight/vault-notes.js';
import { notePlaces } from 'vaults-core/midnight/vault-step-notes.js';

import { refusedBeforeSending } from './hand-over.js';
import { atTheBlock, fromHex, throwawayKeys, type VaultBuilderDeps } from './vault-builder.js';
import { DIGITS, noteFromWire, type NoteOnTheWire, servedFromWire } from './vault-notes-wire.js';
import type { ProverNamed } from './vault-payout-asks.js';

/** The run a payment is made under, as the vault hands it to the account, its asset the token the vault sends; a round
 * with no bar of its own needs none beyond its vault's. */
const runOf = (order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>, payment: PrivatePaymentOnTheWire) => {
  const { required } = order;
  return {
    terms: {
      proposal: fromHex(order.proposal),
      runVault: fromHex(order.vault.toLowerCase()),
      root: fromHex(order.root),
      payees: BigInt(order.payees),
      opensAt: BigInt(order.opensAt),
      closesAt: BigInt(order.closesAt),
      required: typeof required === 'string' && DIGITS.test(required) ? BigInt(required) : 0n,
      salt: fromHex(order.salt)
    },
    nonce: fromHex(payment.nonce),
    asset: fromHex(payment.token),
    path: pathFromWire(payment.path)
  } satisfies Parameters<ImpureCircuits<unknown>['payout']>[1];
};

/**
 * Checks that a payment names its vault, account, round and leg in full, and returns them with the contract form that
 * builds a payment. @throws when any is missing or malformed, before anything is built.
 */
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

/** What proves a payment: this device, or the server named, which is then handed this one payment of this vault's alone. */
const proverOf = (
  deps: Pick<VaultBuilderDeps, 'prove' | 'proveAt'>,
  prover: ProverNamed | undefined,
  company: { readonly vault: string; readonly account: string }
): VaultBuilderDeps['prove'] => {
  if (prover === undefined) return deps.prove;
  if (deps.proveAt === undefined)
    throw refusedBeforeSending(new Error('payments are proved on this device alone here, so nothing was built.'));
  return deps.proveAt(prover, company);
};

/** One public payment out of the vault, built here and proved here or at `prover`: no note is spent and no change comes back, and only a
 * leg named public whose address decodes as public is built. */
export async function buildPublicPayout(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly order: Omit<PrivatePaymentOrderOnTheWire, 'payments'>;
    readonly payment: PrivatePaymentOnTheWire;
    readonly chain: PayoutChain;
    readonly prover?: ProverNamed;
  }
): Promise<{ proven: Uint8Array }> {
  const { vault, account, order, payment, compiledWith } = paymentDescribedInFull(deps, input);
  const prove = proverOf(deps, input.prover, { vault, account });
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
    throw refusedBeforeSending(
      new Error('the vault asked to spend a note for a public payment, so it was not sent. Nothing was sent.')
    );
  }
  const proven = await prove(built.private.unprovenTx, 'payoutUnshielded');
  return { proven: proven.serialize() };
}

/**
 * Reads each note's place in the chain's tree from the events of the transaction that created it, with the same
 * function every spend uses. Returns the pool with each place filled in, and the notes as the circuit takes them.
 */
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

/** One private payment out of the vault, built here, and proved here or at `prover`, from the notes this device chose, each index read now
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
    readonly prover?: ProverNamed;
  }
): Promise<{ proven: Uint8Array; spent: string; change: NoteOnTheWire | null }> {
  const { vault, account, order, payment, compiledWith } = paymentDescribedInFull(deps, input);
  const prove = proverOf(deps, input.prover, { vault, account });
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
  /* The witness hands the circuit the first note; the call's further notes are placed with the rest. */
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
  const proven = await prove(built.private.unprovenTx, 'payout');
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
