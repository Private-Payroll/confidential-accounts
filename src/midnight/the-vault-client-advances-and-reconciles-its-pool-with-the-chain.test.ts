/** The vault client against a chain whose answers the test controls: a pool advanced on a call that did not happen,
 * by the wrong note, or from a copy taken before the call, each leaves the vault's money unable to move. */
import { readFileSync } from 'node:fs';

import { ecMul } from '@midnight-ntwrk/compact-runtime';
import { NETWORK } from 'midnight-identity/network';
import { pureCircuits } from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { indexForSpend, NoteIndexUnreadable } from 'vaults-core/midnight/note-index.js';
import type * as VaultNotesModule from 'vaults-core/midnight/vault-notes.js';
import { balanceOf, notesToSpend } from 'vaults-core/midnight/vault-notes.js';
import {
  VaultAlreadyHoldsNotes,
  VaultChainUnreadable,
  VaultPoolDisagreesWithChain
} from 'vaults-core/midnight/vault-refusals.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { describe, expect, it, vi } from 'vitest';

import {
  bigintAt,
  BY,
  bytesAt,
  coinAt,
  DEP_ID,
  DEP_TX,
  DEPOSIT_KEY,
  EVENTS,
  eventsInUse,
  GBP,
  harness,
  itemAt,
  NIGHT,
  PAYEE,
  payHash,
  payId,
  payment,
  placesAt,
  PUBLIC_PAYEE,
  SECRET,
  SEEDED_TX,
  seededIndex,
  THE_DEPOSITED_NONCE,
  useEvents,
  VAULT
} from './a-vault-ledger-on-a-fake-chain.test-support.js';

vi.mock('vaults-core/midnight/vault-notes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof VaultNotesModule>();
  return { ...actual, notesToSpend: vi.fn(actual.notesToSpend) };
});

describe('the vault client', () => {
  it("hands the deposit circuit a coin made against the vault's deposit key, its sender and a reference, and adds the note once it lands", async () => {
    const { ledger, calls, current } = harness({ notes: [] });
    await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY);

    expect(itemAt(calls, 0).circuit).toBe('deposit');
    const { args } = itemAt(calls, 0);
    const [coin, sender, reference] = [coinAt(args, 0), bigintAt(args, 1), bytesAt(args, 2)];
    expect(
      toHex(coin.nonce),
      "RED WHEN: the coin's nonce is not the one the vault's deposit key and the sender name"
    ).toBe(toHex(pureCircuits.depositNonceOf(ecMul(DEPOSIT_KEY, sender))));
    expect(reference, 'RED WHEN: the reference is not 32 bytes with its last byte free').toEqual(new Uint8Array(32));
    expect(balanceOf(current(), GBP)).toBe(500n);
    /* Where its index is to be read from, off the finalised result, and no index. */
    expect(itemAt(current().notes, 0).createdIn).toBe(DEP_TX);
    expect(current().notes[0]).not.toHaveProperty('index');
  });

  /* A deposit records the transaction that created its note in the same action: a note that records none cannot be spent. */

  it('records the creating transaction off the call, and does not ask the chain when it does not have to', async () => {
    const { ledger, current, eventReads, saves } = harness({ notes: [] });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN the ordinary path stops recording the transaction the call reported. */
    expect(out.recordedFrom).toBe('the call');
    expect(out.createdIn).toBe(DEP_TX);
    expect(itemAt(current().notes, 0).createdIn).toBe(DEP_TX);
    /* RED WHEN a deposit reads the chain it did not need to read, which is a network call per deposit. */
    expect(eventReads).toEqual([]);
    /* RED WHEN the note is written by more than one save, which would be a fourth writer of this pool. */
    expect(saves).toHaveLength(1);
  });

  it('READS IT FROM THE CHAIN when the call reports only the identifier, still in ONE write', async () => {
    const { ledger, current, eventReads, saves } = harness({ notes: [], depositResult: 'no-hash' });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN a result carrying no hash strands the note instead of reading the hash from the chain. */
    expect(out.recordedFrom).toBe('the chain');
    expect(out.createdIn).toBe(DEP_TX);
    expect(itemAt(current().notes, 0).createdIn).toBe(DEP_TX);
    /* RED WHEN the chain is asked by a name it was never given: the pool holds the hash, the call reported the identifier. */
    expect(eventReads).toEqual([{ identifier: DEP_ID }]);
    /* RED WHEN the repair becomes a second write, which is what makes it a fourth writer of an unlocked pool. */
    expect(saves).toHaveLength(1);
  });

  it('STILL WRITES THE NOTE when nothing can be recorded, and SAYS the note is stranded', async () => {
    const { ledger, current, saves } = harness({ notes: [], depositResult: 'no-hash' });
    /* No events source at all: the money has landed and there is nothing to read the hash from. */
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY);

    /* RED WHEN the deposit throws here: the transaction has settled, and a pool with no record of the note needs its
     * whole history replayed, which is worse than a note that records no transaction. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(saves).toHaveLength(1);
    expect(itemAt(current().notes, 0).value).toBe(500n);
    /* RED WHEN a note is written with no creating transaction and nothing says so. */
    expect(out.stranded).toContain('no source of the chain');
    expect(current().notes[0]).not.toHaveProperty('createdIn');
  });

  it('says WHY when the chain refuses the question, rather than only that it failed', async () => {
    const { ledger, current, saves } = harness({
      notes: [],
      depositResult: 'no-hash',
      events: 'unreadable'
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN a chain read that throws takes the deposit down with it. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(saves).toHaveLength(1);
    /* RED WHEN the reason is swallowed, leaving somebody to guess which of the three failures it was. */
    expect(out.stranded).toContain('the indexer is not answering');
    expect(current().notes[0]).not.toHaveProperty('createdIn');
  });

  it('WILL NOT TAKE A 32-BYTE VALUE AS THE 33-BYTE NAME, and asks the chain nothing', async () => {
    const { ledger, eventReads } = harness({
      notes: [],
      depositResult: 'hash-shaped-identifier'
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN the length check on the identifier widens: a 32-byte hash asked as the 33-byte identifier names a
     * transaction nothing is filed under, and its answer would be recorded against this note. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.stranded).toContain('neither a transaction hash nor an identifier');
    /* RED WHEN the chain is asked anyway, with a name it cannot use. */
    expect(eventReads).toEqual([]);
  });

  it('WILL NOT RECORD A TRANSACTION THAT DID NOT CREATE THIS NOTE, even though one answered', async () => {
    const { ledger, current, saves } = harness({
      notes: [],
      depositResult: 'no-hash',
      chainDoesNotFileTheNote: true
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN the hash is taken off the first event the chain returns: such a note reads as healthy everywhere and is
     * refused only at the spend, after a proposal and its approvals have been proved and paid for. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.createdIn).toBeUndefined();
    expect(current().notes[0]).not.toHaveProperty('createdIn');
    /* RED WHEN the reason stops saying it was the chain's answer that did not match. */
    expect(out.stranded).toMatch(/did not create this note|not for a contract|different contract/);
    /* RED WHEN the note is lost because the check threw instead of answering. */
    expect(saves).toHaveLength(1);
    expect(itemAt(current().notes, 0).value).toBe(500n);
  });

  /** Whether reading again could answer is part of what a stranded note reports: an indexer a moment behind answers
   * in a minute, and one this client can no longer ask never answers. */
  it('SAYS A SLOW INDEXER IS RETRYABLE, and does not call it final', async () => {
    const { ledger, current, saves } = harness({
      notes: [],
      depositResult: 'no-hash',
      events: 'unreadable'
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN a read that could succeed in a minute is reported as the chain's final word. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.permanent).toBeUndefined();
    expect(out.stranded).toContain('the chain could not say which transaction this was');
    expect(saves).toHaveLength(1);
    expect(current().notes[0]).not.toHaveProperty('createdIn');
  });

  it('AND A REFUSAL IS NOT FINAL: only a question the indexer will not take is', async () => {
    /* Every refusal but one says reading again resolves it, so only that one may be reported as final; both sides are driven. */
    const refused = harness({ notes: [], depositResult: 'no-hash', chainDoesNotFileTheNote: true });
    const a = await refused.ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);
    /* RED WHEN a refusal the chain can answer differently tomorrow is called
     * final. Its own sentence tells the reader to read again. */
    expect(a.recordedFrom).toBe('nowhere');
    expect(a.permanent).toBeUndefined();

    const unaskable = harness({ notes: [], depositResult: 'no-hash', events: 'unaskable' });
    const b = await unaskable.ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);
    /* RED WHEN the one error that IS final stops being reported as final,
     * which leaves somebody reading again for ever. */
    expect(b.permanent).toBe(true);
  });

  it('SAYS A QUESTION THE INDEXER WILL NOT TAKE IS FINAL, and does not say try again', async () => {
    const { ledger, current, saves } = harness({
      notes: [],
      depositResult: 'no-hash',
      events: 'unaskable'
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /*
     * RED WHEN the two are not told apart. Identical results would print the
     * identical frame, whose word is YET.
     */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.permanent).toBe(true);
    /* RED WHEN the refusal's own words are wrapped in the sentence for a read
     * that merely failed, which says the chain could not say - it said. */
    expect(out.stranded).toBe('the indexer will not take this question');
    /* RED WHEN a final answer loses the note, which is what throwing here does. */
    expect(saves).toHaveLength(1);
    expect(itemAt(current().notes, 0).value).toBe(500n);
    expect(current().notes[0]).not.toHaveProperty('createdIn');
  });

  it('WILL NOT RECORD A HASH THE CHAIN DID NOT NAME, even when the events are this note\x27s', async () => {
    const { ledger, current, saves } = harness({
      notes: [],
      depositResult: 'no-hash',
      events: 'no-hash-named'
    });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN a value that is not a transaction hash is recorded as the note's creating transaction: the note reads as
     * healthy everywhere and is refused only at the spend, after its proposal has been proved and paid for. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.createdIn).toBeUndefined();
    expect(current().notes[0]).not.toHaveProperty('createdIn');
    expect(out.stranded).toMatch(/without naming its hash|sixty-four hex characters/);
    /* RED WHEN this is reported as final: an event whose hash is not a hash is an indexer behind the node, and the
     * refusal's own sentence says to read again. */
    expect(out.permanent).toBeUndefined();
    /* RED WHEN the note is lost because the refusal threw instead of answering. */
    expect(saves).toHaveLength(1);
    expect(itemAt(current().notes, 0).value).toBe(500n);
  });

  it('says so when the call names the transaction NEITHER way', async () => {
    const { ledger, current } = harness({ notes: [], depositResult: 'nothing-to-go-on' });
    const out = await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    /* RED WHEN a result with no name at all is reported as some other failure. */
    expect(out.recordedFrom).toBe('nowhere');
    expect(out.stranded).toContain('neither a transaction hash nor an identifier');
    expect(current().notes[0]).not.toHaveProperty('createdIn');
  });

  it('REFUSES TO READ A VAULT OF ANOTHER BUILD\x27S SHAPE, before a field is read off it', async () => {
    /* RED WHEN this read is left outside the shape gate: it answers `balance` and `affordable`, and on a vault of another
     * shape a field addressed by position answers from whichever field is in that slot. */
    const { ledger } = harness({ ledgerSlots: ['cell', 'map', 'map', 'cell'] });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed?.name).toBe('VaultLedgerShapeMismatch');
    expect(failed?.message).toMatch(/holds 4 ledger fields/);
  });

  it('AND A STRANDED NOTE IS EXACTLY THE ONE A PAYMENT REFUSES, which is why it is worth saying', async () => {
    const { ledger, current } = harness({ notes: [], depositResult: 'no-hash' });
    await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY);

    /* RED WHEN a note with no recorded transaction becomes spendable, or stops being refused by name. */
    const stranded = itemAt(current().notes, 0);
    await expect(indexForSpend(VAULT as `${string}`, stranded, eventsInUse)).rejects.toThrow(
      /does not record which transaction created it/
    );
  });

  it('A CHANGE NOTE WHOSE CALL REPORTED NO HASH IS RECORDED FROM THE CHAIN BY ITS IDENTIFIER, AND THE NEXT PAYMENT CAN SPEND IT', async () => {
    /* RED WHEN the change note's transaction is taken from the call's hash alone: the change is written with no
     * `createdIn`, and the next payment that needs it is refused after its proposal has been paid for. */
    const { ledger, current, eventReads } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      payoutResult: 'no-hash'
    });
    const r = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    if (r.kind !== 'shielded') throw new Error('a shielded payee was paid through another door');
    expect(r.change).toEqual({ createdIn: payHash(1), recordedFrom: 'the chain' });
    expect(eventReads).toContainEqual({ identifier: payId(1) });
    expect(current().notes).toEqual([{ nonce: 'ab'.repeat(32), token: GBP, value: 800n, createdIn: payHash(1) }]);
    /* And the note it recorded is one the next payment can spend: its index is read from that transaction. */
    await expect(ledger.payout(VAULT, payment(700n), BY, EVENTS, SECRET)).resolves.toMatchObject({
      kind: 'shielded',
      spentNote: 'ab'.repeat(32)
    });
  });

  it('A CHANGE NOTE NOTHING CAN NAME IS STILL KEPT, AND THE PAYMENT SAYS IT CANNOT BE SPENT YET', async () => {
    /* RED WHEN: the payment answers as though its change were spendable, or throws and loses the change from the pool. */
    const { ledger, current } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      payoutResult: 'nothing-to-go-on'
    });
    const r = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    if (r.kind !== 'shielded') throw new Error('a shielded payee was paid through another door');
    expect(r.change?.recordedFrom).toBe('nowhere');
    expect(r.change?.stranded).toMatch(/neither a transaction hash nor an identifier/);
    expect(current().notes).toEqual([{ nonce: 'ab'.repeat(32), token: GBP, value: 800n }]);
    await expect(ledger.payout(VAULT, payment(700n), BY, EVENTS, SECRET)).rejects.toThrow(
      /does not record which transaction created it/
    );
  });

  it('a payment that spends its note exactly says nothing about a change it did not make', async () => {
    const { ledger } = harness({ notes: [{ nonce: '01'.repeat(32), value: 200n }] });
    const r = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(r).not.toHaveProperty('change');
  });

  it('ADVANCES THE POOL BY THE NOTE THE CONTRACT ACTUALLY TOOK, not the one it assumed', async () => {
    /* The client reads back which note the witness handed over rather than assuming it, or the pool drifts from the
     * chain on the first payment where the assumption was wrong. */
    const { ledger, current } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 1_000n },
        { nonce: '02'.repeat(32), value: 300n }
      ]
    });
    const r = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);

    /* `VaultPaid` is a union and an unshielded payment reports no note, so the kind is established before the note is read. */
    if (r.kind !== 'shielded') throw new Error('a shielded payee was paid through another door');
    /* The planner's first note, offered to the witness and reported back as the one it handed over. */
    expect(r.spentNote).toBe('01'.repeat(32));
    expect(balanceOf(current(), GBP)).toBe(1_100n);
    expect(current().notes.some((n) => n.value === 800n && n.createdIn === payHash(1) && n.index === undefined)).toBe(
      true
    );
  });

  /* The coin ciphertext is encrypted to the key in `additionalCoinEncPublicKeyMappings`, a transaction option no contract
   * sees: a wrong key settles into a coin the payee is never shown, and only this layer can catch it. */
  it('ENCRYPTS THE PAYMENT TO THE SAME PAYEE IT PAYS, from one value', async () => {
    const { ledger, calls } = harness();
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);

    const call = calls.find((c) => c.circuit === 'payout')!;
    /* 1 is the recipient: the coin key, the only half the circuit sees. */
    const recipient = toHex(bytesAt(call.args, 1));
    /* The mapping travels on the context, where midnight-js reads it; a seventh argument would be read as one, and `dispatch` refuses it. */
    /* RED WHEN the private payment hands its circuit any argument beyond the run, the payee, the token, the amount, the blinding and the further note. */
    expect(call.args).toHaveLength(6);
    /* RED WHEN the client offers the payment a second note: it spends only the note it chose. */
    expect(placesAt(call.args, 5).map((n) => n.value)).toEqual([0n]);
    const mappings = [...call.ctx.getAdditionalMappings().entries()];

    /* RED WHEN the coin key leaves the recipient position of the five. */
    expect(recipient).toBe(PAYEE.coinPublicKey);
    expect(mappings).toHaveLength(1);
    expect(mappings).toEqual([[recipient, PAYEE.encryptionPublicKey]]);

    /*
     * And the reading key is NOT the spending key. If the fixture ever made
     * them equal, everything above would pass while proving nothing.
     */
    expect(PAYEE.encryptionPublicKey).not.toBe(PAYEE.coinPublicKey);
  });

  it('REFUSES A CALL WITH THE WRONG NUMBER OF ARGUMENTS, before anything is built', async () => {
    /* Without this guard an options object becomes an extra circuit argument; it reads the vault's own compiled ABI. */
    const { ledger, calls } = harness();
    /* RED WHEN the arity guard stops reading the vault's own compiled count before a call is built. */
    await expect(ledger['call'](VAULT, 'payout', [1, 2, 3])).rejects.toThrow(
      /circuit "payout" takes 6 argument\(s\), got 3/
    );
    expect(calls).toHaveLength(0);

    /* RED WHEN an argument beyond the circuit's six is let through. */
    await expect(ledger['call'](VAULT, 'payout', new Array(7).fill(0))).rejects.toThrow(/takes 6 argument\(s\), got 7/);
  });

  it('REFUSES A PAYEE WHOSE ADDRESS IS FOR ANOTHER NETWORK, which nothing downstream would', async () => {
    /* A coin key is network-independent bytes: an address built for another chain would settle to a key on a network this
     * deployment has never heard of, and no layer below can tell. */
    const { ledger, calls } = harness();
    const elsewhere = { ...payment(100n), payee: payeeFor(new Uint8Array(32).fill(0x44), NETWORK) };
    await expect(ledger.payout(VAULT, elsewhere, BY, EVENTS, SECRET)).rejects.toThrow(
      `for ${NETWORK} and this vault is on preview`
    );
    expect(calls).toHaveLength(0);
  });

  it('has nowhere to put a reading key that belongs to somebody else', async () => {
    /* A payment carries a payee, not a pair of keys: both halves come from decoding one address, so a different reading
     * key is a different address and a different payee. */
    const other = payeeFor(
      new Uint8Array(32).fill(0x44).map((b, i) => (i === 31 ? b ^ 1 : b)),
      'preview'
    );
    expect(other.bech32).not.toBe(PAYEE.bech32);
    expect(other.encryptionPublicKey).not.toBe(PAYEE.encryptionPublicKey);
    expect(Object.keys(payment(1n))).not.toContain('payslipKey');
    expect(Object.keys(payment(1n))).not.toContain('recipient');
  });

  it('REFUSES BEFORE A FEE when no two notes cover the payment', async () => {
    const { ledger, calls } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 40n },
        { nonce: '02'.repeat(32), value: 40n },
        { nonce: '03'.repeat(32), value: 40n }
      ]
    });
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(
      /no 2 notes a payment can spend cover 100/i
    );
    expect(calls).toEqual([]);
  });

  it('REFUSES BEFORE A FEE when no note is chosen to spend, and writes nothing down', async () => {
    const { ledger, calls, journalled, eventReads } = harness();
    vi.mocked(notesToSpend).mockReturnValueOnce([]);
    /* RED WHEN a choice of no notes reaches the index read, the journal or the call instead of this refusal. */
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(
      /no note was chosen to pay 100 .* Nothing was proved or sent/
    );
    expect([calls, journalled, eventReads]).toEqual([[], [], []]);
  });

  it('PAYS FROM TWO NOTES WHEN NO ONE NOTE COVERS IT: both indexes read, both journalled, both out of the pool', async () => {
    const { ledger, spentCoins, eventReads, journalled, saves } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 60n },
        { nonce: '02'.repeat(32), value: 70n }
      ]
    });
    await ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET);
    /* RED WHEN the further note is not handed to the call, not journalled, or left in the pool the chain has spent it from. */
    expect(spentCoins.map((c) => c.value)).toEqual([70n, 60n]);
    expect(eventReads).toHaveLength(2);
    expect(journalled.map((j) => [j.spent.value, (j.further ?? []).map((f) => f.value)])).toEqual([[70n, [60n]]]);
    expect(saves[saves.length - 1]!.notes.map((n) => n.value)).toEqual([30n]);
  });

  it('DOES NOT TOUCH THE POOL when the call fails', async () => {
    /* A pool advanced for a payment that never landed refuses the vault's own next payment until it is rebuilt from the chain. */
    const { ledger, saves, current } = harness({ throws: 'node said no' });
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(/node said no/);
    expect(saves).toEqual([]);
    expect(balanceOf(current(), GBP)).toBe(1_000n);
  });

  it('STOPS rather than guessing if the vault paid without asking for a note', async () => {
    /* Impossible against the real contract: if it happens this client's model of the vault is wrong, and advancing by a
     * guess would corrupt the pool on the next call. */
    const { ledger, saves } = harness({ asksForANote: false });
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(
      /paid without asking for a note|rebuild it from the chain/i
    );
    expect(saves).toEqual([]);
  });

  it('loads the pool fresh on every call, never a copy taken at construction', async () => {
    /*
     * The "can make exactly one payment" defect wearing a closure. It has
     * already appeared once in this repo, in the first vault test helper.
     */
    const { ledger, current } = harness();
    await ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET);
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(balanceOf(current(), GBP)).toBe(700n);
    expect(current().notes).toHaveLength(1);
  });

  it('never mentions the account: the vault pins it on chain, not this client', async () => {
    const { ledger } = harness();
    expect(ledger.describe()).toMatch(/pinned by the vault on chain/i);
  });
});

/** A balance is the pool reconciled with the chain, with three outcomes kept apart: agrees, disagrees, and could not
 * read, since a state just finalised can read as absent to the indexer a moment later. */
describe('balance reconciles against the chain, or refuses to answer', () => {
  it('AGREES: returns the sum when every note the pool holds is on chain, and only those', async () => {
    const { ledger } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 600n },
        { nonce: '02'.repeat(32), value: 400n }
      ]
    });
    expect(await ledger.balance(VAULT, GBP)).toBe(1_000n);
  });

  it('DISAGREES, pool claims MORE: names the amount the chain will not honour', async () => {
    /* The direction that costs money at payment time: the vault would offer a note the chain does not hold, mid-run. */
    const { ledger } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 600n },
        { nonce: '02'.repeat(32), value: 400n }
      ],
      chain: [{ nonce: '01'.repeat(32), value: 600n }]
    });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultPoolDisagreesWithChain);
    // By how much, and in which direction — both, in words a person can act on.
    expect(failed?.message).toMatch(/claims MORE than the chain will honour/);
    expect(failed?.message).toContain('worth 400 between them');
    expect(failed?.message).toContain('02'.repeat(32));
    // And NOT the other refusal: naming the wrong fault is the defect.
    expect(failed).not.toBeInstanceOf(VaultChainUnreadable);
  });

  it('A NOTE THE CHAIN HOLDS AND THE POOL DOES NOT IS IGNORED, NEVER A FREEZE: the vault states its balance and pays on', async () => {
    /* RED WHEN the balance, the affordability check or a payment refuses because the chain holds a note the pool does not:
     * one stranger's deposit would freeze a funded vault for good. */
    const { ledger } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 600n }],
      chain: [
        { nonce: '01'.repeat(32), value: 600n },
        { nonce: '02'.repeat(32), value: 400n }
      ]
    });
    expect(await ledger.balance(VAULT, GBP)).toBe(600n);
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).resolves.toMatchObject({
      kind: 'shielded',
      spentNote: '01'.repeat(32)
    });
  });

  it('COULD NOT READ: refuses when the indexer returns no state, and never a local number', async () => {
    /*
     * A vault that reads as absent because we asked too early is not a
     * vault that disagrees, and it is certainly not a vault holding nothing.
     */
    const { ledger } = harness({ notes: [{ nonce: '01'.repeat(32), value: 600n }], chain: 'unreadable' });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultChainUnreadable);
    expect(failed).not.toBeInstanceOf(VaultPoolDisagreesWithChain);
    expect(failed?.message).toMatch(/could not be read/);
    // The number it would have returned appears NOWHERE, with or without a caveat.
    expect(failed?.message).not.toContain('600');
  });

  it('COULD NOT READ: refuses when the read itself fails, naming the cause', async () => {
    const { ledger } = harness({ chain: 'read-throws' });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultChainUnreadable);
    expect(failed?.message).toContain('indexer said no');
  });

  it('COULD NOT READ: a state with no notes set is ignorance, not an empty vault', async () => {
    /* RED WHEN a state the reader cannot decode is answered as an empty vault, which reports every pooled note as a
     * disagreement, or a balance of zero. */
    const { ledger } = harness({ chain: 'no-notes-field' });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultChainUnreadable);
    expect(failed?.message).toMatch(/did not decode/);
  });

  it('reconciles the WHOLE pool, not just the token asked about', async () => {
    /* A pound balance read from a pool that is wrong about euros is a number nobody should act on. */
    const EUR = 'bb'.repeat(32);
    const { ledger, current } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 600n }],
      chain: [{ nonce: '01'.repeat(32), value: 600n }]
    });
    // A euro note the pool believes in and the chain has never held.
    current().notes.push({ nonce: '09'.repeat(32), token: EUR, value: 5n, index: 0n });
    const failed = await ledger.balance(VAULT, GBP).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultPoolDisagreesWithChain);
    // The pound sum it would have returned is not in the message either.
    expect(failed?.message).toMatch(/claims MORE than the chain will honour/);
  });
});

/** The pool is written after the transaction, which `replayVault` makes safe: this reads both write sites and fails by
 * name if either stops naming it, so the recovery is never tidied away as unused. */
describe('both pool-write sites name the recovery they depend on', () => {
  const source = readFileSync(new URL('../../packages/core/src/midnight/vault-ledger.ts', import.meta.url), 'utf8');

  it('names replayVault at the deposit site and at the payout site', () => {
    /* Counted, not found: one mention would pass while the other site went bare. */
    const mentions = source.match(/replayVault/g) ?? [];
    expect(mentions.length).toBeGreaterThanOrEqual(2);

    /* Each save's comment states the claim in full, all four parts resolving inside this repository: the recovery, where it
     * lives, the window, and what closes it; one that keeps only the name has lost the reason. */
    /* The deciding sites are `advancePool`'s call sites, and the file holds exactly one `pool.save`, inside it: a bare
     * save beside a call would get no retry and no comment, and the checks below would still pass. */
    const saves = [...source.matchAll(/this\s*\.\s*advancePool\s*\(/g)].map((m) => m.index!);
    /* Whitespace-insensitive and `await`-free, so a third site written with `return` or `void` is still counted. */
    const sites = [...source.matchAll(/this\s*\.\s*advancePool\s*\(/g)];
    expect(
      sites,
      'RED WHEN: a pool-write site is added or removed without carrying the four-part claim below, however it is spelled'
    ).toHaveLength(2);
    expect(
      [...source.matchAll(/this\s*\.\s*pool\s*\.\s*save\s*\(/g)],
      'RED WHEN: a write goes straight to the pool instead of through advancePool, which skips the re-read, the re-apply and the retry -- the three things that stop a payment losing its change note'
    ).toHaveLength(1);
    for (const at of saves) {
      /* Flattened, so a check never breaks when a sentence is rewrapped. */
      const before = source
        .slice(Math.max(0, at - 2_500), at)
        .replace(/^\s*\*/gm, ' ')
        .replace(/\s+/g, ' ');

      expect(
        before,
        'RED WHEN: the name of the recovery is deleted from this comment, which is what lets a later tidy-up grep for callers, find none, and delete it'
      ).toMatch(/replayVault/);

      expect(
        before,
        'RED WHEN: the comment stops saying WHERE the recovery lives, so a reader who wants to check the claim has to go looking for it'
      ).toMatch(/src\/midnight\/vault-recovery\.ts/);

      expect(
        before,
        'RED WHEN: the comment stops saying that the failure window is a crash BETWEEN the chain call and this write — which is the ordering, and without it the next reader cannot tell why the pool is not written first'
      ).toMatch(/crash[^.]{0,160}between/i);

      expect(
        before,
        'RED WHEN: the comment stops saying that the recovery REBUILDS the pool — the dependency rather than the mention, and the half that says this ordering is safe only because something else exists'
      ).toMatch(/rebuild/i);
    }
  });

  it('says what breaks without it, rather than only naming it', () => {
    /* The comment must state the dependency, not just the word: deleting the recovery makes this ordering unrecoverable.
     * Matched against flattened source, so rewrapping a sentence breaks nothing. */
    const flat = source.replace(/^\s*\*/gm, ' ').replace(/\s+/g, ' ');
    expect(
      flat.match(/replayVault \(packages\/core\/src\/midnight\/vault-recovery\.ts\) rebuilds it/g) ?? [],
      'RED WHEN: either pool-write site stops saying that replayVault rebuilds the pool'
    ).toHaveLength(2);
  });
});

/** A deploy holds no signer key, so the first pool is created here; and only when the chain says the note set is
 * empty, since an empty pool written over a lost record would report a funded treasury as zero. */
describe('an empty pool is created only for a vault the CHAIN says is empty', () => {
  it('creates one when the vault exists and its on-chain note set is empty', async () => {
    const { ledger, creates, current } = harness({ notes: [], chain: [], poolExists: false });
    await ledger.openPool(VAULT);
    expect(creates).toEqual([{ notes: [] }]);
    expect(current()).toEqual({ notes: [] });
  });

  it('REFUSES for a vault the chain says holds notes, and names the recovery', async () => {
    /* A vault whose pool record is lost looks like one that never had a pool; an empty pool written over it would report
     * zero and leave every commitment unexplained, which needs a rebuild, not an initialisation. */
    const { ledger, creates } = harness({
      notes: [],
      poolExists: false,
      chain: [{ nonce: '01'.repeat(32), value: 900n }]
    });
    const failed = await ledger.openPool(VAULT).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(VaultAlreadyHoldsNotes);
    expect(failed?.message).toMatch(/on-chain set holds 1 note/);
    expect(failed?.message).toMatch(/replayVault/);
    expect(failed?.message).toMatch(/is NOT a new vault|not a new vault/i);
    expect(creates).toEqual([]);
  });

  it('REFUSES when the chain could not be read, and writes nothing', async () => {
    /* A state the node had finalised read as absent to the indexer 168ms later; answering empty here reports the whole
     * treasury as zero. */
    for (const chain of ['unreadable', 'read-throws', 'no-notes-field'] as const) {
      const { ledger, creates } = harness({ notes: [], poolExists: false, chain });
      const failed = await ledger.openPool(VAULT).then(
        () => null,
        (e: Error) => e
      );
      expect(failed).toBeInstanceOf(VaultChainUnreadable);
      expect(failed).not.toBeInstanceOf(VaultAlreadyHoldsNotes);
      expect(creates).toEqual([]);
    }
  });

  it("leaves the store's own refusal to overwrite in place, rather than repeating it", async () => {
    /* The store refuses to replace a pool and this reports it, rather than a second check that could soften. */
    const { ledger, creates } = harness({ notes: [], chain: [], poolExists: true });
    await expect(ledger.openPool(VAULT)).rejects.toThrow(/already has a note pool/);
    expect(creates).toEqual([]);
  });
});

/** The change coin is an output of the payout itself, so the pool advances by reading it from the call's result, and
 * a result that cannot be read is a refusal, never a payment recorded as keeping nothing. */
describe('a private payment spends against the index the chain reports at that moment', () => {
  it('hands the contract the index read from the creating transaction, never a position or a count', async () => {
    const { ledger, spentCoins, eventReads } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 60n },
        { nonce: '02'.repeat(32), value: 1_000n }
      ]
    });
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);

    /* The note of 1,000 is the second seeded note, filed by the chain at 43. */
    expect(eventReads).toEqual([{ hash: SEEDED_TX }]);
    expect(spentCoins).toHaveLength(1);
    expect(itemAt(spentCoins, 0).value).toBe(1_000n);
    expect(itemAt(spentCoins, 0).mt_index).toBe(seededIndex(1));
  });

  it('never writes that index into the pool: the next spend reads it again', async () => {
    const { ledger, saves } = harness();
    await ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET);
    for (const saved of saves) {
      for (const n of saved.notes) expect(n).not.toHaveProperty('index');
    }
  });

  it('spends the change of the last payment by reading ITS transaction', async () => {
    const { ledger, spentCoins, eventReads } = harness();
    await ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET);
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(eventReads).toEqual([{ hash: SEEDED_TX }, { hash: payHash(1) }]);
    expect(itemAt(spentCoins, 1).value).toBe(900n);
    expect(itemAt(spentCoins, 1).mt_index).toBe(91n);
  });

  it('REFUSES before a fee when the chain cannot be read, and moves nothing', async () => {
    const { ledger, calls, saves } = harness({ events: 'unreadable' });
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(NoteIndexUnreadable);
    expect(calls).toEqual([]);
    expect(saves).toEqual([]);
  });

  it('spends at the index the chain gives now, whatever index the pool held', async () => {
    const { ledger, spentCoins, current } = harness({ events: 'moved' });
    current().notes[0] = { ...itemAt(current().notes, 0), index: seededIndex(0) };
    await ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET);
    expect(itemAt(spentCoins, 0).mt_index).toBe(seededIndex(0) + 1n);
  });

  it("REFUSES when the chosen note's coin changes under the same nonce while its index is read", async () => {
    const { ledger, calls, saves, spentCoins, current } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }]
    });
    const reading = eventsInUse;
    useEvents({
      eventsOf: async (tx) => {
        const answer = await reading.eventsOf(tx);
        current().notes[0] = { ...itemAt(current().notes, 0), value: 1_200n };
        return answer;
      }
    });
    await expect(ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET)).rejects.toThrow(/changed or left the pool/);
    expect(calls).toEqual([]);
    expect(spentCoins).toEqual([]);
    expect(saves).toEqual([]);
  });

  it('REFUSES before a fee a note that does not record which transaction created it, and names the way out', async () => {
    const { ledger, calls, saves } = harness({ noCreatingTransaction: true });
    await expect(ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).rejects.toThrow(/recordCreatingTransaction/);
    expect(calls).toEqual([]);
    expect(saves).toEqual([]);
  });

  it('never hands the contract a note other than the one whose index was just read', async () => {
    /* A larger note arrives with a stored index while the chosen note's index is read; the witness is offered only the
     * chosen note, so the arrival is neither spent nor spent at its stored number. */
    const { ledger, spentCoins, current } = harness({ notes: [{ nonce: '01'.repeat(32), value: 1_000n }] });
    const reading = eventsInUse;
    useEvents({
      eventsOf: async (tx) => {
        current().notes.push({ nonce: '02'.repeat(32), token: GBP, value: 5_000n, index: 7n, createdIn: SEEDED_TX });
        return reading.eventsOf(tx);
      }
    });
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    /* RED WHEN the witness chooses again from the pool as it now stands, or spends at an index nobody read for this call. */
    expect(spentCoins.map((c) => [c.value, c.mt_index === 7n])).toEqual([[1_000n, false]]);
  });

  it('saves no index for any note, including one the pool held before the payment', async () => {
    const { ledger, saves, current } = harness({
      notes: [
        { nonce: '01'.repeat(32), value: 60n },
        { nonce: '02'.repeat(32), value: 1_000n }
      ]
    });
    current().notes[0] = { ...itemAt(current().notes, 0), index: 5n };
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(saves).toHaveLength(1);
    for (const n of itemAt(saves, 0).notes) expect(n).not.toHaveProperty('index');
  });

  it('a public payment reads no events at all', async () => {
    const { ledger, eventReads } = harness({ poolThrows: true });
    await ledger.payout(VAULT, { ...payment(200n), payee: PUBLIC_PAYEE, token: NIGHT }, BY, EVENTS, SECRET);
    expect(eventReads).toEqual([]);
  });
});

describe('a write to the pool is applied to what the pool holds NOW', () => {
  /* A write is a difference applied to the pool as it stands: a refused write after the money moved leaves a note no one
   * can name, so the other writer's note survives and this one is recorded, both asserted. */
  const OTHER = { nonce: '0f'.repeat(32), value: 42n };

  it('RECORDS the change of a payment when another process wrote the pool while it proved, and keeps what that process wrote', async () => {
    const { ledger, current, saves } = harness({ anotherWriterAddsDuringTheCall: OTHER });
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);

    /* RED WHEN `advancePool` stops retrying or stops re-reading the pool before it re-applies. */
    expect(
      saves,
      'RED WHEN: the payment gives up instead of applying its change to the pool as it stands, which leaves the chain holding a change note the pool cannot name'
    ).toHaveLength(1);

    const after = current().notes.map((n) => n.nonce);
    /* RED WHEN the re-applied write is built from the call's copy instead of a fresh load, erasing the other writer. */
    expect(
      after,
      "RED WHEN: the other process's note is erased by this write, which is the silent overwrite the version check exists to prevent"
    ).toContain(OTHER.nonce);
    /* RED WHEN the change note is dropped: `payment(200n)` spends a 1,000 note, so 800 comes back under its own nonce. */
    expect(
      after,
      "RED WHEN: the payment's change note is not recorded, so the vault holds 800 on chain that nothing can spend"
    ).toContain('ab'.repeat(32));
    /* RED WHEN the spent note is left in the pool: it is nullified on chain, so every later payment dies in the circuit. */
    expect(
      after,
      'RED WHEN: the note that was spent stays in the pool, which offers the next payment a note the chain no longer holds'
    ).not.toContain('01'.repeat(32));
  });

  it('RECORDS the note of a deposit when another process wrote the pool while it proved, and keeps what that process wrote', async () => {
    const { ledger, current, saves, depositedNonce } = harness({ notes: [], anotherWriterAddsDuringTheCall: OTHER });
    await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY);

    expect(
      saves,
      'RED WHEN: the deposit gives up instead of adding its note to the pool as it stands, which leaves money on chain the pool has never heard of'
    ).toHaveLength(1);
    const after = current().notes.map((n) => n.nonce);
    expect(after, "RED WHEN: the other process's note is erased by the deposit's write").toContain(OTHER.nonce);
    expect(after, "RED WHEN: the deposit's own note is not recorded, which is the money it just moved").toContain(
      depositedNonce()
    );
  });

  /** The microseconds between the re-read and the filing, where two writers can both pass the version check; without these
   * tests the retry could be deleted with every other test green. */
  it('FILES THE CHANGE ANYWAY when another writer wins the race, by applying it again to what the pool then holds', async () => {
    const { ledger, current, saves } = harness({ poolRaceLostTimes: 2 });
    /* The premise is an assertion, not a bare `await`, so a deleted retry reads as caught and not as an unhandled rejection. */
    await expect(
      ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET),
      'RED WHEN: the payment does not survive a lost race at all, which is the whole of it: the money has moved and the pool does not record it'
    ).resolves.toMatchObject({ kind: 'shielded' });
    expect(
      saves,
      'RED WHEN: the write stops being re-derived after a lost race, which leaves the chain holding a change note the pool cannot name -- a refusal after the money has moved is a report of loss, not a prevention of it'
    ).toHaveLength(1);
    expect(
      current().notes.map((n) => n.nonce),
      'RED WHEN: the change note is not recorded'
    ).toContain('ab'.repeat(32));
  });

  it('and it STOPS after a fixed number of attempts, saying the money has moved and the pool does not record it', async () => {
    const { ledger, saves } = harness({ poolRaceLostTimes: 99 });
    /* RED WHEN the retry becomes unbounded: a write that cannot land ends in a sentence somebody can act on. */
    await expect(ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET)).rejects.toThrow(
      /the money has already moved on chain/
    );
    expect(saves, 'RED WHEN: a write reports failure and lands anyway').toHaveLength(0);
  });

  it('names the recovery, and names nothing a public reader cannot open', async () => {
    const { ledger } = harness({ poolRaceLostTimes: 99 });
    const why = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET).catch((e: Error) => e.message);
    /* `reconcileVaultPool` alone: `replayVault` needs an event history nothing here produces, a remedy nobody can carry out. */
    expect(
      why,
      'RED WHEN: the refusal names replayVault, or nothing -- replayVault needs a history no tool here produces, so naming it is naming something a person cannot do'
    ).toMatch(/reconcileVaultPool/);
    /* RED WHEN a `.command` name is put into this message: none ships, so a public reader meets a file that is not there. */
    expect(why, 'RED WHEN: shipping code names an instrument that is not in the shipping set').not.toMatch(/\.command/);
  });

  /** The retry is safe only because a change refuses a pool it cannot belong to: a pool without the spent note is not this
   * payment's, and guessing would drop a note the chain holds and add change against nothing. */
  it('REFUSES rather than retrying when the pool no longer holds the note the payment spent', async () => {
    const { ledger, current, saves } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      /* Replaced while the call is proved, so the money moves before the write meets a pool its change cannot apply to. */
      poolBecomesDuringTheCall: [{ nonce: '0f'.repeat(32), value: 42n }]
    });
    const why = await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET).then(
      () => 'IT DID NOT REFUSE',
      (e: Error) => e.message
    );

    /* The message, not merely a throw: a bare `toThrow()` passes on the exhaustion error even with the rethrow deleted. */
    expect(
      why,
      'RED WHEN: the retry treats "this is not the pool my change belongs to" as contention, attempts it five times, and reports it as contention -- which is a guess about which notes exist'
    ).toMatch(/no note .* to spend|does not hold/i);
    expect(
      why,
      'RED WHEN: the refusal arrives as the retry giving up, which tells the operator another writer is busy when what actually happened is that this is not the pool this payment belongs to'
    ).not.toMatch(/all 5 attempts|another writer filed the next version first/);
    expect(
      saves,
      'RED WHEN: a change note is written against a pool that does not hold the note it came from'
    ).toHaveLength(0);
    expect(
      current().notes.map((n) => n.nonce),
      "RED WHEN: the other writer's note is erased by a payment that could not be applied"
    ).toEqual(['0f'.repeat(32)]);
  });

  /** A deposit that must ask the chain for its hash does so outside the window between its load and its write; the other
   * writer lands inside the chain read, the one place `anotherWriterAddsDuringTheCall` cannot reach. */
  it("records the deposit's note when another writer lands inside the CHAIN READ, and keeps what that writer wrote", async () => {
    const { ledger, current, saves, eventReads, depositedNonce } = harness({
      notes: [],
      depositResult: 'no-hash',
      anotherWriterAddsDuringTheChainRead: OTHER
    });

    await ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);

    expect(
      eventReads,
      'RED WHEN: the chain is not asked at all, so this test is not in the branch it is about'
    ).not.toEqual([]);
    /* RED WHEN the pool is read before the chain read: the write is built on a stale copy, the version check refuses it, and
     * the deposit's note is lost from the pool while its money is on chain. */
    /* One save on the first attempt: the ordering buys a write that lands without contending at all. */
    expect(
      saves,
      'RED WHEN: the deposit writes more than once, or not at all -- either means its chain read is back inside the window between the load and the write, where it has to contend with whoever wrote during it'
    ).toHaveLength(1);
    const after = current().notes.map((n) => n.nonce);
    expect(after, 'RED WHEN: the writer that landed during the chain read is erased').toContain(OTHER.nonce);
    expect(after, "RED WHEN: the deposit's own note is lost, which is money on chain that nothing names").toContain(
      depositedNonce()
    );
  });

  /** A retry cannot write a note twice because the change refuses a pool that already holds its nonce, and that refusal
   * leaves the retry rather than being swallowed by it. */
  it('still REFUSES a deposit of a note the pool already holds, and the retry does not swallow it', async () => {
    /* The duplicate arrives during the call, the only way to reach the retry with it; a pool already holding the nonce is
     * refused before any call. */
    const { ledger, saves } = harness({
      notes: [],
      anotherWriterAddsDuringTheCall: { nonce: THE_DEPOSITED_NONCE, value: 1n }
    });
    await expect(
      ledger.deposit(VAULT, { token: GBP, value: 500n }, BY),
      'RED WHEN: the retry catches everything rather than only a lost race, so a change that cannot be true is attempted five times and then reported as contention'
    ).rejects.toThrow(/already holds a note/);
    expect(saves, 'RED WHEN: a refused change is written anyway').toHaveLength(0);
  });

  it('and with nobody else writing, both still advance the pool', async () => {
    const paid = harness({});
    await paid.ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(paid.saves).toHaveLength(1);
    const deposited = harness({ notes: [] });
    await deposited.ledger.deposit(VAULT, { token: GBP, value: 500n }, BY);
    expect(deposited.saves).toHaveLength(1);
  });

  it('seals only the notes, never the version a load read', async () => {
    const { ledger, saves } = harness({});
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    expect(Object.keys(itemAt(saves, 0))).toEqual(['notes']);
  });
});

describe('the pool advances by the coin the call reported', () => {
  it("records the change coin's OWN nonce, which no derivation here produced", async () => {
    const { ledger, current } = harness({ notes: [{ nonce: '01'.repeat(32), value: 1_000n }] });
    await ledger.payout(VAULT, payment(250n), BY, EVENTS, SECRET);

    const change = current().notes.find((n) => n.value === 750n)!;
    expect(change).toBeDefined();
    expect(change.nonce).toBe('ab'.repeat(32)); // what the fake's outputs carried
    expect(change.createdIn).toBe(payHash(1));
    expect(change).not.toHaveProperty('index');
  });

  it('REFUSES when the call carries no readable Zswap state, rather than recording nothing kept', async () => {
    /* A result that cannot be read, answered as no change, drops the change note while its commitment stays on chain. */
    const { ledger, saves } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      reads: 'absent'
    });
    await expect(ledger.payout(VAULT, payment(250n), BY, EVENTS, SECRET)).rejects.toThrow(/no readable "outputs"/);
    expect(saves).toEqual([]);
  });

  it('REFUSES when the call says the vault kept nothing and the arithmetic says otherwise', async () => {
    const { ledger, saves } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      reads: 'none'
    });
    await expect(ledger.payout(VAULT, payment(250n), BY, EVENTS, SECRET)).rejects.toThrow(/no coin coming back to it/);
    expect(saves).toEqual([]);
  });

  it('REFUSES when the coin read back disagrees with the arithmetic', async () => {
    const { ledger, saves } = harness({
      notes: [{ nonce: '01'.repeat(32), value: 1_000n }],
      reads: 'wrong-value'
    });
    await expect(ledger.payout(VAULT, payment(250n), BY, EVENTS, SECRET)).rejects.toThrow(
      /two claims about the same money/
    );
    expect(saves).toEqual([]);
  });

  it("REFUSES a private payment given nowhere to read the note's index, before anything is called", async () => {
    const { ledger, calls, saves } = harness({ notes: [{ nonce: '01'.repeat(32), value: 1_000n }] });
    await expect(ledger.payout(VAULT, payment(250n), BY)).rejects.toThrow(
      /No source of the chain\x27s events was given/
    );
    expect(calls).toEqual([]);
    expect(saves).toEqual([]);
  });
});
