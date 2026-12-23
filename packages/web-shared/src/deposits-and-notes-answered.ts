/** The vault worker's answers for deposits into a vault and the bookkeeping of its notes. */
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { depositCoinFor, depositReferenceOf } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { establishCreatingTransaction, NoteIndexRefused, type ServedEvent } from 'vaults-core/midnight/note-index.js';
import { payoutChainFromWire } from 'vaults-core/midnight/one-block-read.js';

import {
  buildDeposit,
  buildPublicDeposit,
  confirmPayment,
  type EventOnTheWire,
  fromHex,
  HEX64,
  notesForPayment,
  paymentsFitNotes,
  poolAfterPayment,
  type VaultBuilderDeps
} from './vault-builder.js';
import type { CreatingTransactionAnswer, DepositCoinOnTheWire, VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** The served events, with each position read as the number it is. */
const servedOf = (events: readonly EventOnTheWire[]): ServedEvent[] =>
  events.map((e) => ({
    transactionHash: e.transactionHash,
    details: {
      tag: e.details.tag,
      ...(e.details.commitment === undefined ? {} : { commitment: e.details.commitment }),
      ...(e.details.contract === undefined ? {} : { contract: e.details.contract }),
      ...(e.details.mtIndex === undefined || !/^[0-9]+$/u.test(e.details.mtIndex)
        ? {}
        : { mtIndex: BigInt(e.details.mtIndex) })
    }
  }));

/** Which transaction created a note, as its events say: exactly one output with this commitment, owned by this vault.
 * A refusal is `refused`; anything else that stops the answer is `unreadable`, and asking again may answer it. */
export const creatingTransactionOfNote = (input: {
  readonly vault: string;
  readonly commitment: string;
  readonly transactionHash: string;
  readonly events: readonly EventOnTheWire[];
}): CreatingTransactionAnswer => {
  try {
    const { createdIn } = establishCreatingTransaction(servedOf(input.events), {
      vault: input.vault as Hex,
      commitment: input.commitment,
      transaction: { hash: input.transactionHash as Hex }
    });
    return { state: 'found', createdIn };
  } catch (cause) {
    if (cause instanceof NoteIndexRefused) return { state: 'refused' };
    return { state: 'unreadable' };
  }
};

/** Decimal digits as the number they are; anything else is refused, naming `what`. */
const digitsOf = (value: string, what: string): bigint => {
  if (!/^[0-9]+$/u.test(value)) throw new Error(`${what} is not a whole number, so nothing was built.`);
  return BigInt(value);
};

/** The payer's own reference bytes, written as hex; anything else is refused. */
const referenceOf = (written: string): Uint8Array => {
  if (!/^(?:[0-9a-f]{2})*$/u.test(written))
    throw new Error("a deposit's reference is not bytes written as hex, so nothing was built.");
  return fromHex(written);
};

/** A new deposit's coin made against the vault's deposit key at one block, with the counts its leaver check compares. */
const depositCoinAt = (d: WorkerDeps, ask: Extract<VaultAsk, { ask: 'deposit-coin' }>): DepositCoinOnTheWire => {
  const token = String(ask.money.token).toLowerCase();
  const value = digitsOf(ask.money.value, "a deposit's amount");
  if (!HEX64.test(token) || value <= 0n)
    throw new Error('this is not money a deposit can be made with, so nothing was built.');
  const vault = d.vault.ledger(d.runtimeState.deserialize(fromBase64(ask.chain.vaultState)).data);
  const account = d.accountLedger(d.runtimeState.deserialize(fromBase64(ask.chain.accountState)).data);
  const { coin, sender } = depositCoinFor(vault, d.vault.pureCircuits, { token: token as Hex, value });
  const current = vault.nonceCommitment;
  return {
    coin: { nonce: coin.nonce, token: coin.token, value: coin.value.toString() },
    sender: sender.toString(),
    secretMadeAt: Number(vault.secretRemovals.member(current) ? vault.secretRemovals.lookup(current) : 0n),
    removals: Number(account.removals)
  };
};

/** The deposit and note asks; any other ask is answered elsewhere, so this gives undefined. */
export const depositsAndNotesAnswered = async (
  d: WorkerDeps,
  withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'deposit-coin':
      return { id: ask.id, ok: true, ask: 'deposit-coin', ...depositCoinAt(d, ask) };
    case 'deposit': {
      const built = await buildDeposit(withNetwork, {
        vault: ask.vault,
        account: ask.account,
        coin: { nonce: ask.coin.nonce, token: ask.coin.token, value: BigInt(ask.coin.value) },
        sender: digitsOf(ask.sender, "a deposit's sender"),
        reference: depositReferenceOf(referenceOf(ask.reference)),
        chain: payoutChainFromWire(ask.chain)
      });
      return { id: ask.id, ok: true, ask: 'deposit', tx: toBase64(built.proven) };
    }
    case 'public-deposit': {
      const amount = typeof ask.amount === 'string' && /^[0-9]+$/u.test(ask.amount) ? BigInt(ask.amount) : 0n;
      const built = await buildPublicDeposit(withNetwork, {
        vault: ask.vault,
        token: ask.token,
        amount,
        state: fromBase64(ask.state),
        parameters: typeof ask.parameters === 'string' ? fromBase64(ask.parameters) : new Uint8Array(0)
      });
      return { id: ask.id, ok: true, ask: 'public-deposit', tx: toBase64(built.proven) };
    }
    case 'notes-for-payment': {
      const notes = notesForPayment({ notes: ask.notes, token: ask.token, amount: ask.amount });
      return { id: ask.id, ok: true, ask: 'notes-for-payment', notes };
    }
    case 'payments-fit': {
      return {
        id: ask.id,
        ok: true,
        ask: 'payments-fit',
        answer: paymentsFitNotes({ notes: ask.notes, payments: ask.payments })
      };
    }
    case 'after-payment': {
      const notes = poolAfterPayment({
        notes: ask.notes,
        spent: ask.spent,
        ...(ask.further === undefined ? {} : { further: ask.further }),
        amount: ask.amount,
        change: ask.change,
        createdIn: ask.createdIn
      });
      return { id: ask.id, ok: true, ask: 'after-payment', notes };
    }
    case 'confirm-payment': {
      const confirmation = await confirmPayment({
        vault: ask.vault,
        transactionHash: ask.transactionHash,
        change: ask.change,
        events: ask.events,
        ...(ask.merge === true ? { merge: true as const } : {})
      });
      return { id: ask.id, ok: true, ask: 'confirm-payment', confirmation };
    }
    case 'creating-transaction': {
      const answer = creatingTransactionOfNote({
        vault: ask.vault,
        commitment: ask.commitment,
        transactionHash: ask.transactionHash,
        events: ask.events
      });
      return { id: ask.id, ok: true, ask: 'creating-transaction', answer };
    }
    default:
      return undefined;
  }
};
