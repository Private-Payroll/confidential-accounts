import { describe, expect, it } from 'vitest';

import * as vaultModule from '../../../contracts/managed-vault/contract/index.js';
import { nonceCircuitsFrom } from '../../../src/midnight/vault-coin-nonces.js';
import { PaymentJournalInStore } from '../../../src/midnight/vault-journal.js';
import { changeAfterSpending, mergedNoteOf } from '../../../src/midnight/vault-made-coins.js';
import { checkWhatThisBrowserSent, sayWhatTheCheckFound } from './check-what-this-browser-sent.js';
import {
  ACCOUNT,
  ADA,
  asTheLedgerReads,
  type ChainBehind,
  eventsOfAPayment,
  inFlightInMemory,
  LABEL,
  ownOnChain,
  paymentEvents,
  standIn,
  type TestView,
  theServiceNeverAsked,
  VAULT,
  view,
  wireOfCoin
} from './vault-operation.test-support.js';
import { NotesMovedUnderAStep, payPrivatelyFromCompanyVault, StepOvertaken } from './vault-pay-privately-and-merge.js';
import { aPrivatePaymentWithMerges } from './vault-pay-privately-and-merge.test-support.js';
import { PaymentNotYetSeen, PaymentStartedElsewhere, PaymentStillInFlight } from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import {
  DEPOSIT_CLOCKS_MAY_DIFFER_MS,
  DEPOSIT_TIME_TO_LIVE_MS,
  type DepositInFlight
} from './vault-private-deposit.js';
import type { StepOnTheWire } from './vault-rebuild-wire.js';
import { type VaultService } from './vault-service.js';
import { type VaultBuilderClient } from './vault-worker-client.js';
import { answerVaultAsk } from './vault-worker-entry.js';

describe('A PRIVATE PAYMENT OUT', () => {
  const {
    wrapping,
    signers,
    TOKEN,
    PAID_IN,
    NOTE,
    CHANGE,
    NOW,
    order,
    setUp,
    landsWhenSent,
    withRealOutputs,
    heldChange,
    chainNotesOf,
    second
  } = aPrivatePaymentWithMerges();

  it("A PAYMENT THE ACT SENDS STRAIGHT TO THE CHAIN GOES FROM THE PERSON'S OWN WALLET, NEVER THE SERVICE, AND IS RECORDED ONCE FOUND BY WHAT IT LEFT", async () => {
    const t = await setUp();
    const b = t.doors({
      payout: async () => {
        throw new Error('the service is asked to relay a payment the act sends straight to the chain');
      }
    });
    const straight: string[] = [];
    const done = await payPrivatelyFromCompanyVault(
      {
        ...b,
        builder: withRealOutputs(b.builder),
        handOver: {
          path: 'chain',
          toChain: async (_tx, call) => {
            straight.push(`${call.kind} on ${call.contract}`);
            paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
          }
        }
      },
      order()
    );
    /* RED WHEN: a payment the act sends straight to the chain is relayed by the service, or sent as anything but a payout of this vault's coins. */
    expect(straight).toEqual([`payout on ${VAULT}`]);
    /* RED WHEN: a payment sent with no answer from the service is not found by what it left, so it is not recorded as paid. */
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    expect(done.seenAs).toBe('by-what-it-left');
    expect(t.kept.size).toBe(0);
  });

  it('A PAYMENT WHOSE SEND GAVE NO HASH IS RECORDED UNDER ITS CREATING TRANSACTION ONCE IT LANDS, AND THE NEXT PAYMENT OF THE RUN SPENDS ITS CHANGE', async () => {
    const t = await setUp();
    const b = t.doors({
      payout: async () => {
        paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
        return { txRef: 'o', transactionHash: null };
      }
    });
    const done = await payPrivatelyFromCompanyVault({ ...b, builder: withRealOutputs(b.builder) }, order());
    /* RED WHEN: the page does not look the payment up by its change - it then raises not-yet-seen and records nothing. */
    expect(
      await t.notesNow(),
      'RED WHEN: a payment with no hash from its send is not recorded under its creating transaction'
    ).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    /* RED WHEN: a payment found by what it left is reported as seen by its own transaction, or named by a transaction that
     * may be another payment's - the screen then says this person was paid. */
    expect(done.seenAs).toBe('by-what-it-left');
    expect(done.transactionHash).toBe('');
    expect(t.kept.size, 'RED WHEN: a recorded payment is left on its way').toBe(0);
    /* The next person on the run is paid out of the change. */
    const next = t.doors(
      {
        payout: async () => {
          paymentEvents.set(
            'd2'.repeat(32),
            await eventsOfAPayment('d2'.repeat(32), { ...CHANGE, nonce: 'c2'.repeat(32), value: 200n })
          );
          return { txRef: 'o2', transactionHash: 'd2'.repeat(32) };
        }
      },
      [view({ heldByCommittee: true, started: true, notes: [heldChange] })]
    );
    next.builder.payout = async (i) => ({
      tx: 'O2',
      spent: i.note.nonce,
      change: { nonce: 'c2'.repeat(32), token: i.note.token, value: '200' }
    });
    const paid = await payPrivatelyFromCompanyVault(next, second());
    expect(paid.spent, 'the run goes on, spending the change the first payment left').toBe(CHANGE.nonce);
    expect(await t.notesNow()).toEqual([
      { nonce: 'c2'.repeat(32), token: TOKEN, value: 200n, createdIn: 'd2'.repeat(32) }
    ]);
  });

  it('A PAYMENT WHOSE SEND WAS LOST IS KEPT ON ITS WAY; WHEN IT LANDS, THE NEXT PAYMENT RECORDS IT FIRST AND THE RUN FINISHES', async () => {
    const t = await setUp();
    const lost = t.doors({
      payout: async () => {
        throw new Error('the connection dropped');
      }
    });
    const e = await payPrivatelyFromCompanyVault({ ...lost, builder: withRealOutputs(lost.builder) }, order()).catch(
      (x) => x
    );
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(e.message).toMatch(/the connection dropped/);
    expect(
      [...t.kept.values()].map((p) => p.change),
      'RED WHEN: a payment that may have landed is not kept with its change'
    ).toEqual([{ ...CHANGE, value: '300' }]);
    /* While the chain still holds the note it spent, no other payment is made from here. */
    const early = t.doors();
    await expect(
      payPrivatelyFromCompanyVault(early, second()),
      'RED WHEN: a second payment is built while the record does not say which notes are left'
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    /* It lands: the chain no longer holds the note, and holds the change. */
    paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
    const next = t.doors(landsWhenSent({ ...CHANGE, nonce: 'c2'.repeat(32), value: 200n }), [
      view({ heldByCommittee: true, started: true, notes: [heldChange] })
    ]);
    next.builder = withRealOutputs(next.builder);
    next.builder.payout = async (i) => ({
      tx: 'O2',
      spent: i.note.nonce,
      change: { nonce: 'c2'.repeat(32), token: i.note.token, value: '200' }
    });
    const paid = await payPrivatelyFromCompanyVault(next, second());
    /* RED WHEN: the earlier payment is not settled first - the next one then refuses the vanished note until a rebuild. */
    expect(paid.spent).toBe(CHANGE.nonce);
    expect(
      t.log.some((l) => /^found /.test(l)),
      'RED WHEN: the earlier payment is not found by its change'
    ).toBe(true);
    expect(await t.notesNow()).toEqual([{ nonce: 'c2'.repeat(32), token: TOKEN, value: 200n, createdIn: PAID_IN }]);
  });

  it('A PAYMENT OUT OF A VAULT PINNED TO ANOTHER ACCOUNT IS REFUSED BEFORE ANYTHING IS WRITTEN', async () => {
    const t = await setUp();
    const d = t.doors();
    const elsewhere = {
      ...d.builder,
      vaultOnChain: async (i: Parameters<VaultBuilderClient['vaultOnChain']>[0]) => {
        const read = await d.builder.vaultOnChain(i);
        return read.onChain ? { ...read, account: 'dd'.repeat(32) } : read;
      }
    };
    const e = await payPrivatelyFromCompanyVault({ ...d, builder: elsewhere }, order()).catch((x) => x);
    /* RED WHEN: a payment goes out of a vault pinned to an account other than the company's. */
    expect(e.message).toMatch(/^No payment can be made out of this vault yet.*not pinned to your company's account/);
    expect(t.log).toEqual([]);
    expect(await t.journal()).toEqual([]);
  });

  it('A PAYMENT, ITS WAIT AND ITS SETTLING READ THE VAULT ON THIS DEVICE, AND THE SERVICE IS NEVER ASKED WHAT THE VAULT HOLDS', async () => {
    const asked = { n: 0 };
    const t = await setUp();
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const held = view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
    const noHash = { payout: async () => ({ txRef: 'o', transactionHash: null }) };
    const lands = {
      payout: async () => {
        ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
        return { txRef: 'o', transactionHash: null };
      }
    };
    /* RED WHEN: the payment, or its wait for its own transaction, reads the vault through the service's chain route. */
    const done = await payPrivatelyFromCompanyVault(
      theServiceNeverAsked(t.doors(lands, [held, held, gone]), asked),
      order({}, { amount: '500' })
    );
    expect(done.change).toBeNull();
    const stays = await setUp();
    await expect(
      payPrivatelyFromCompanyVault(stays.doors(noHash, [held]), order({}, { amount: '500' }))
    ).rejects.toBeInstanceOf(PaymentNotYetSeen);
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    /* RED WHEN: settling on its own reads the vault through the service's chain route. */
    expect(await settlePaymentInFlight(theServiceNeverAsked(stays.doors({}, [gone]), asked), VAULT)).toEqual({
      state: 'recorded',
      createdIn: null
    });
    expect(asked.n).toBe(0);
  });

  it('A PAYMENT THAT SPENT ITS NOTE EXACTLY, WITH NO HASH FROM ITS SEND, IS RECORDED ONCE ITS OWN TRANSACTION LANDS, AND NOT ON ITS NOTE LEAVING', async () => {
    const t = await setUp();
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const held = view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
    const b = t.doors(
      {
        payout: async () => {
          ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
          return { txRef: 'o', transactionHash: null };
        }
      },
      [held, held, gone]
    );
    const done = await payPrivatelyFromCompanyVault(b, order({}, { amount: '500' }));
    /* RED WHEN: the note is not taken out once the chain shows this payment's own transaction. */
    expect(done.change).toBeNull();
    expect(await t.notesNow()).toEqual([]);
    expect(done.seenAs).toBe('its-own-transaction');
    /* Its note leaves and its own transaction is not seen: not recorded. */
    const left = await setUp();
    const b2 = left.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [held, gone]);
    /* RED WHEN: a payment that kept no change is recorded on its note leaving the vault. */
    await expect(payPrivatelyFromCompanyVault(b2, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
      PaymentNotYetSeen
    );
    expect(await left.notesNow()).toEqual([NOTE]);
    const stays = await setUp();
    const s2 = stays.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [held]);
    await expect(payPrivatelyFromCompanyVault(s2, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
      PaymentNotYetSeen
    );
    expect(await stays.notesNow(), 'RED WHEN: a note the chain still holds is taken out of the record').toEqual([NOTE]);
    expect(stays.kept.size, 'the payment is kept on its way').toBe(1);
    /* A view that did not read the vault is not a note that left it. */
    const unreadable = view({ onChain: false, heldByCommittee: true, started: true, notes: undefined });
    const blind = await setUp();
    const b3 = blind.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [held, unreadable]);
    /* RED WHEN: a view with no notes is read as the note having left - a note the chain holds is taken out of the record. */
    await expect(payPrivatelyFromCompanyVault(b3, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
      PaymentNotYetSeen
    );
    expect(await blind.notesNow(), 'RED WHEN: an unreadable view takes the note out of the record').toEqual([NOTE]);
    await expect(
      settlePaymentInFlight(blind.doors({}, [unreadable]), VAULT),
      'RED WHEN: settling reads an unreadable view as the note gone'
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(await blind.notesNow()).toEqual([NOTE]);
    /* The page was closed; it lands later, and the next look from this browser records it. */
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    expect(
      await settlePaymentInFlight(stays.doors({}, [gone]), VAULT),
      'RED WHEN: a payment with no change is never settled later'
    ).toEqual({ state: 'recorded', createdIn: null });
    expect(await stays.notesNow()).toEqual([]);
    expect(stays.kept.size).toBe(0);
  });

  it("A PAYMENT THAT KEPT NO COIN, WHEN ANOTHER HOLDER'S MERGE SPENT ITS NOTE FIRST: THE MERGE IS RECORDED, NOT THE PAYMENT, WHETHER IT IS SEEN WHILE WATCHING OR ON THE NEXT LOOK", async () => {
    /*
     * The payment spends the 500 exactly, keeps no coin and sends naming no transaction; another holder's merge of the
     * 500 and the 300 into one coin of 800 lands first, so the 500 leaves, and not by this payment.
     */
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const MERGED_IN = 'e8'.repeat(32);
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const afterMerge = view({ heldByCommittee: true, started: true, notes: [`h${merged.nonce.slice(1)}`] });
    const theirMergeLands = async (records: ReturnType<Awaited<ReturnType<typeof setUp>>['doors']>['records']) => {
      await new PaymentJournalInStore(
        records('payment-journal'),
        VAULT,
        { id: ADA.seat, wrappingSecret: wrapping.secret },
        signers
      ).record(VAULT, {
        spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
        further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
        step: 'merge',
        amount: 0n,
        attemptedAt: 'm'
      });
      paymentEvents.set(MERGED_IN, await eventsOfAPayment(MERGED_IN, merged));
    };

    /* Seen while this device watches for the payment. */
    const t = await setUp([NOTE, B], chainNotesOf(both));
    const d = t.doors(
      {
        payout: async () => {
          await theirMergeLands(d.records);
          return { txRef: 'o', transactionHash: null };
        }
      },
      [both, both, afterMerge]
    );
    d.builder = withRealOutputs(d.builder);
    const e = await payPrivatelyFromCompanyVault(d, order({}, { amount: '500' })).catch((x) => x);
    /* RED WHEN: the merge that landed is not found while this payment's own transaction is unseen. */
    expect(e).toBeInstanceOf(StepOvertaken);
    /* RED WHEN: the overtaken payment is not something the leg plans again from - it would stop the leg instead of paying from what is left. */
    expect(e).toBeInstanceOf(NotesMovedUnderAStep);
    /* RED WHEN: the merge is recorded as this payment: the record then holds the 300, which the chain does not, and lacks the 800. */
    expect(await t.notesNow()).toEqual([{ ...merged, createdIn: MERGED_IN }]);
    expect(t.kept.size, 'RED WHEN: the payment that can never land is still kept on its way').toBe(0);

    /* The page stopped watching first, and the next look from this browser settles it. */
    const u = await setUp([NOTE, B], chainNotesOf(both));
    const firstU = u.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [both]);
    firstU.builder = withRealOutputs(firstU.builder);
    await expect(payPrivatelyFromCompanyVault(firstU, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
      PaymentNotYetSeen
    );
    await theirMergeLands(firstU.records);
    /* RED WHEN: settling a payment that kept no coin records it as landed without asking whether another step spent its note. */
    expect(
      await settlePaymentInFlight({ ...u.doors({}, [afterMerge]), builder: withRealOutputs(u.doors().builder) }, VAULT)
    ).toEqual({ state: 'overtaken' });
    expect(await u.notesNow()).toEqual([{ ...merged, createdIn: MERGED_IN }]);
    expect(u.kept.size).toBe(0);
  });

  it('A PAYMENT THAT KEPT NO COIN AND SPENDS TWO NOTES IS NOT RECORDED WHILE THE CHAIN STILL HOLDS ITS SECOND, WATCHING OR ON THE NEXT LOOK', async () => {
    /*
     * 800 paid exactly from the 500 and the 300, the send naming no transaction: the 500 leaves by a step this device's
     * journal does not name and the 300 is still there, so this payment, which spends both in one, has not landed.
     */
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const onlyB = view({ heldByCommittee: true, started: true, notes: [`h${B.nonce.slice(1)}`] });
    const t = await setUp([NOTE, B], chainNotesOf(both));
    const d = t.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [both, both, onlyB]);
    const e = await payPrivatelyFromCompanyVault(d, order({}, { amount: '800' })).catch((x) => x);
    /* RED WHEN: the payment is taken as landed once its first note leaves, and the 300 the chain still holds leaves the record. */
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect((await t.notesNow()).map((n) => n.nonce)).toEqual([NOTE.nonce, B.nonce]);
    expect(t.kept.size).toBe(1);
    /* RED WHEN: settling on the next look records it on its first note alone. */
    await expect(settlePaymentInFlight(t.doors({}, [onlyB]), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect((await t.notesNow()).map((n) => n.nonce)).toEqual([NOTE.nonce, B.nonce]);
    /* Both gone, and its own transaction seen: it landed, and both leave the record. */
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    expect(
      await settlePaymentInFlight(t.doors({}, [view({ heldByCommittee: true, started: true, notes: [] })]), VAULT)
    ).toEqual({ state: 'recorded', createdIn: null });
    expect(await t.notesNow()).toEqual([]);
  });

  it('A PAYMENT THAT KEPT NO COIN AND A LANDED LINE THAT SPENT ITS NOTE ONLY BESIDE ANOTHER: IN FLIGHT INSIDE ITS WINDOW, THE LINE RECORDED ONCE THE PAYMENT IS UNSEEN PAST IT', async () => {
    /*
     * A coin of 800 made from the 300 names it, and another step may have made it, so it cannot say the 500 did not leave
     * by this payment while it can still land; once its transaction is unseen past its window, the merge spent the 500.
     */
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const afterMerge = view({ heldByCommittee: true, started: true, notes: [`h${merged.nonce.slice(1)}`] });
    const sentAndMerged = async () => {
      const t = await setUp([NOTE, B], chainNotesOf(both));
      const first = t.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [both]);
      await expect(payPrivatelyFromCompanyVault(first, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
        PaymentNotYetSeen
      );
      await new PaymentJournalInStore(
        first.records('payment-journal'),
        VAULT,
        { id: ADA.seat, wrappingSecret: wrapping.secret },
        signers
      ).record(VAULT, {
        spent: { nonce: B.nonce, token: TOKEN, value: 300n },
        further: [{ nonce: NOTE.nonce, token: TOKEN, value: 500n }],
        step: 'merge',
        amount: 0n,
        attemptedAt: 'm'
      });
      paymentEvents.set('e8'.repeat(32), await eventsOfAPayment('e8'.repeat(32), merged));
      const at = (ms: number) => ({
        ...t.doors({}, [afterMerge]),
        builder: withRealOutputs(t.doors().builder),
        now: () => new Date(NOW.getTime() + ms)
      });
      return { t, at };
    };
    const { t, at } = await sentAndMerged();
    /* RED WHEN: a line whose coin names another note is believed while this payment can still land. */
    await expect(settlePaymentInFlight(at(1), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect((await t.notesNow()).map((n) => n.nonce)).toEqual([NOTE.nonce, B.nonce]);
    /* RED WHEN: a payment unseen past its window is left on its way, or its note left in the record for a merge that landed. */
    expect(await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'overtaken' });
    expect(await t.notesNow()).toEqual([{ ...merged, createdIn: 'e8'.repeat(32) }]);
    expect(t.kept.size).toBe(0);
    /* Refused inside its window: the same. */
    const r = await sentAndMerged();
    ownOnChain.set('O', { of: 'refused', transactionHash: 'af'.repeat(32) });
    expect(await settlePaymentInFlight(r.at(1), VAULT)).toEqual({ state: 'overtaken' });
    /* Its own transaction landed: it is recorded, and the line is not believed. */
    const l = await sentAndMerged();
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    /* RED WHEN: a payment that paid reads as payable again because a line named its note beside another. */
    expect(await settlePaymentInFlight(l.at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({
      state: 'recorded',
      createdIn: null
    });
  });

  it('A PAYMENT THAT KEPT NO COIN WHOSE NOTE A SPLIT NOBODY JOURNALLED TOOK: IN FLIGHT INSIDE ITS WINDOW, NOT PAID PAST IT, AND NEVER LET GO ON AN INDEXER ERROR', async () => {
    const t = await setUp();
    await payPrivatelyFromCompanyVault(
      t.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order({}, { amount: '500' })
    ).catch(() => undefined);
    const PIECE = `h${'0a'.repeat(32).slice(1)}`;
    const at = (ms: number, over: Partial<VaultBuilderClient> = {}) => ({
      ...t.doors({}, [view({ heldByCommittee: true, started: true, notes: [PIECE] })]),
      now: () => new Date(NOW.getTime() + ms),
      builder: { ...t.doors().builder, ...over }
    });
    /* RED WHEN: the note leaving by a split is taken as this payment landing. */
    await expect(settlePaymentInFlight(at(1), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(await t.notesNow()).toEqual([NOTE]);
    /* RED WHEN: a look that failed is taken for a payment that never landed. */
    const down = {
      vaultCallOnChain: async () => {
        throw new Error('the indexer is down');
      }
    };
    const held = await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1, down), VAULT).catch((x) => x);
    expect(held).toBeInstanceOf(PaymentStillInFlight);
    /* RED WHEN: a payment held because the chain could not be read promises that payments go ahead after a time already past. */
    expect(held.message).toMatch(
      /The chain could not be read just now\. This payment stays held, and no other payment leaves this vault from here, until it can be\./
    );
    expect(held.message).not.toMatch(/it never will/);
    expect(t.kept.size).toBe(1);
    /* RED WHEN: a payment unseen on a clean look past its window is still kept on its way, or recorded as paid. */
    expect(await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'never-landed' });
    expect([await t.notesNow(), t.kept.size]).toEqual([[NOTE], 0]);
  });

  it('A PAYMENT THAT KEPT NO COIN, RECORDED WITHOUT ITS OWN TRANSACTION, IS NEVER RECORDED PAID ON ITS NOTE LEAVING: IN FLIGHT, THEN NOT MATCHED', async () => {
    const t = await setUp();
    t.kept.set(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: '500' },
      amount: '500',
      change: null,
      recordedAt: NOW.getTime(),
      txRef: 'o0',
      transactionHash: null,
      claim: 'earlier'
    });
    const at = (ms: number) => ({
      ...t.doors({}, [view({ heldByCommittee: true, started: true, notes: [] })]),
      now: () => new Date(NOW.getTime() + ms)
    });
    /* RED WHEN: a record that cannot name its own transaction is recorded as paid on its note leaving. */
    await expect(settlePaymentInFlight(at(1), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'not-matched' });
    expect([await t.notesNow(), t.kept.size]).toEqual([[NOTE], 0]);
    /* An answer about its own transaction this cannot read: the same. */
    const u = await setUp();
    await payPrivatelyFromCompanyVault(
      u.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order({}, { amount: '500' })
    ).catch(() => undefined);
    ownOnChain.set('O', { of: 'not-known', why: 'the call runs in two parts and only one of them took effect' });
    const atU = (ms: number) => ({
      ...u.doors({}, [view({ heldByCommittee: true, started: true, notes: [] })]),
      now: () => new Date(NOW.getTime() + ms)
    });
    await expect(settlePaymentInFlight(atU(1), VAULT)).rejects.toThrow(/only one of them took effect/);
    expect(await settlePaymentInFlight(atU(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'not-matched' });
    expect(await u.notesNow()).toEqual([NOTE]);
  });

  it('A PAYMENT THAT KEPT NO COIN IS KEPT ON ITS WAY UNTIL ITS OWN TIME TO LIVE AND THE MARGIN HAVE PASSED, WHEN THAT ENDS AFTER THE PAYMENT WINDOW', async () => {
    const t = await setUp();
    const ends = NOW.getTime() + DEPOSIT_TIME_TO_LIVE_MS + 10 * 60_000;
    const d = t.doors({
      payout: async () => {
        throw new Error('the connection dropped');
      }
    });
    d.builder = {
      ...d.builder,
      readTransaction: async (i) => ({
        identifiers: [`${i.transaction} named`],
        timeToLive: ends,
        ...asTheLedgerReads([{ address: VAULT, entryPoint: 'payout', segments: [1] }])
      })
    };
    await payPrivatelyFromCompanyVault(d, order({}, { amount: '500' })).catch(() => undefined);
    const at = (ms: number) => ({
      ...t.doors({}, [view({ heldByCommittee: true, started: true, notes: [] })]),
      now: () => new Date(NOW.getTime() + ms)
    });
    /* RED WHEN: a payment whose own transaction can still land is let go as never landed. */
    await expect(
      settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 10 * 60_000 + DEPOSIT_CLOCKS_MAY_DIFFER_MS), VAULT)
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(
      await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 10 * 60_000 + DEPOSIT_CLOCKS_MAY_DIFFER_MS + 1), VAULT)
    ).toEqual({ state: 'never-landed' });
  });

  it('A MERGE THAT LANDS UNDER A PAYMENT ON ITS WAY: THE PAYMENT FAILS CLEANLY AT ONCE, THE RECORD FOLLOWS THE CHAIN, AND THE PERSON IS PAID FROM WHAT IS LEFT', async () => {
    /*
     * The payment spends the 500 and its send drops; before it lands, another holder's merge of the 500 and the 300 lands.
     * RED WHEN: this browser waits out the payment's time to live before paying anyone again (a stall); the record keeps the merged notes or lacks the merged coin (a record that disagrees with the chain); or the person is not paid again from the merged coin.
     */
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const t = await setUp([NOTE, B], chainNotesOf(both));
    const first = t.doors(
      {
        payout: async () => {
          throw new Error('the connection dropped');
        }
      },
      [both]
    );
    first.builder = withRealOutputs(first.builder);
    await expect(payPrivatelyFromCompanyVault(first, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    expect(t.kept.size, 'the payment is kept on its way').toBe(1);

    /* Another signer's device writes its merge down before its call, as every step out of the vault is, and it lands. */
    const MERGED_IN = 'e8'.repeat(32);
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n };
    await new PaymentJournalInStore(
      first.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    paymentEvents.set(MERGED_IN, await eventsOfAPayment(MERGED_IN, merged));
    const afterMerge = view({ heldByCommittee: true, started: true, notes: [`h${merged.nonce.slice(1)}`] });

    /* Paying the person again, within the payment's time to live. */
    const again = t.doors(landsWhenSent({ nonce: 'cc'.repeat(32), token: TOKEN, value: 600n }), [afterMerge]);
    again.builder = withRealOutputs(again.builder);
    const paid = await payPrivatelyFromCompanyVault(again, order());
    expect(paid.spent, 'RED WHEN: the payment is not made again from the merged coin').toBe(merged.nonce);
    expect(t.kept.size, 'RED WHEN: the payment that can never land is still kept on its way').toBe(0);
    /* The record is the chain's: neither merged note, the merged coin spent, and the new change under its own payment. */
    expect(await t.notesNow()).toEqual([{ nonce: 'cc'.repeat(32), token: TOKEN, value: 600n, createdIn: PAID_IN }]);
  });

  it("THE WORKER NAMES A JOURNALLED STEP'S COIN WITH THE VAULT'S OWN FUNCTIONS: a merge's coin, a payment's change", async () => {
    const secret = '5a'.repeat(32);
    const n = (b: string, value: string) => ({ nonce: b.repeat(32), token: TOKEN, value });
    const ask = (step: StepOnTheWire) =>
      answerVaultAsk(
        async () => standIn<Awaited<ReturnType<Parameters<typeof answerVaultAsk>[0]>>>({ vault: vaultModule }),
        {
          id: 1,
          network: 'undeployed',
          ask: 'step-kept',
          vault: VAULT,
          secret,
          step
        }
      );
    const under = {
      circuits: nonceCircuitsFrom(vaultModule.pureCircuits),
      vault: VAULT,
      secret: secret
    };
    const coin = (c: ReturnType<typeof n>) => ({
      nonce: c.nonce,
      token: c.token,
      value: BigInt(c.value)
    });
    const merge = await ask({ spent: n('11', '500'), further: [n('12', '300')], amount: '0', merge: true });
    /* RED WHEN: the worker names a merge's coin other than the vault's merged note - the overtaking step would never be seen. */
    expect(merge).toMatchObject({
      ok: true,
      kept: { ...wireOfCoin(mergedNoteOf([coin(n('11', '500')), coin(n('12', '300'))], under)) }
    });
    const pay = await ask({ spent: n('11', '500'), further: [n('12', '300')], amount: '650' });
    expect(pay).toMatchObject({
      ok: true,
      kept: { ...wireOfCoin(changeAfterSpending(coin(n('11', '500')), 800n, 650n, under)!) }
    });
    expect(await ask({ spent: n('11', '500'), amount: '500' })).toMatchObject({ ok: true, kept: null });
  });

  it("ANOTHER DEVICE'S PAYMENT THAT LANDED FROM THE SAME NOTE OVERTAKES THIS ONE: RECORDED WITH ITS OWN AMOUNT, AND THIS ONE LET GO", async () => {
    /*
     * Another signer's device paid 150 out of the 500 and its change of 350 landed; its pool write has not happened.
     * RED WHEN: the overtaking payment is recorded as if it sent nothing out (the record refuses, and this browser stalls), or this payment is kept on its way.
     */
    const t = await setUp();
    const first = t.doors({
      payout: async () => {
        throw new Error('the connection dropped');
      }
    });
    first.builder = withRealOutputs(first.builder);
    await expect(payPrivatelyFromCompanyVault(first, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    await new PaymentJournalInStore(
      first.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      step: 'payment',
      amount: 150n,
      attemptedAt: 'o'
    });
    const theirs = { nonce: 'e6'.repeat(32), token: TOKEN, value: 350n };
    paymentEvents.set('e9'.repeat(32), await eventsOfAPayment('e9'.repeat(32), theirs));
    const after = view({ heldByCommittee: true, started: true, notes: [`h${theirs.nonce.slice(1)}`] });
    expect(
      await settlePaymentInFlight({ ...t.doors({}, [after]), builder: withRealOutputs(t.doors().builder) }, VAULT)
    ).toEqual({ state: 'overtaken' });
    expect(t.kept.size).toBe(0);
    expect(await t.notesNow()).toEqual([{ ...theirs, createdIn: 'e9'.repeat(32) }]);
  });

  it('NO OTHER LINE OVERTAKES A PAYMENT WHOSE OWN CHANGE IS ON THE CHAIN, OR ONE NAMING NONE OF ITS NOTES, OR ITS OWN LINE', async () => {
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const t = await setUp([NOTE, B], chainNotesOf(both));
    const first = t.doors(
      {
        payout: async () => {
          throw new Error('the connection dropped');
        }
      },
      [both]
    );
    first.builder = withRealOutputs(first.builder);
    await expect(payPrivatelyFromCompanyVault(first, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    const journal = new PaymentJournalInStore(
      first.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    );
    /* A merge of the 500 and the 300 whose coin is on the chain - and this payment's own change of 300 is too. */
    await journal.record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    paymentEvents.set(
      'e8'.repeat(32),
      await eventsOfAPayment('e8'.repeat(32), { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n })
    );
    paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
    const landed = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${'e7'.repeat(32).slice(1)}`, `h${CHANGE.nonce.slice(1)}`]
    });
    /* RED WHEN: another step's coin is believed while this payment's own change shows it landed. */
    expect(
      await settlePaymentInFlight({ ...t.doors({}, [landed]), builder: withRealOutputs(t.doors().builder) }, VAULT)
    ).toMatchObject({ state: 'recorded' });

    /* A landed merge of two notes this payment does not spend is no reason to let it go. */
    const u = await setUp([NOTE, B], chainNotesOf(both));
    const firstU = u.doors(
      {
        payout: async () => {
          throw new Error('the connection dropped');
        }
      },
      [both]
    );
    firstU.builder = withRealOutputs(firstU.builder);
    await expect(payPrivatelyFromCompanyVault(firstU, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    const C = { nonce: '05'.repeat(32), token: TOKEN, value: 300n };
    await new PaymentJournalInStore(
      firstU.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: B.nonce, token: TOKEN, value: 300n },
      further: [{ nonce: C.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    paymentEvents.clear();
    paymentEvents.set(
      'e8'.repeat(32),
      await eventsOfAPayment('e8'.repeat(32), { nonce: 'e7'.repeat(32), token: TOKEN, value: 600n })
    );
    const elsewhere = view({ heldByCommittee: true, started: true, notes: [`h${'e7'.repeat(32).slice(1)}`] });
    /* RED WHEN: a line naming none of this payment's notes is taken as having spent one of them. */
    await expect(
      settlePaymentInFlight({ ...u.doors({}, [elsewhere]), builder: withRealOutputs(u.doors().builder) }, VAULT)
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(u.kept.size).toBe(1);

    /*
     * A merge line naming this payment's note and one the chain still holds is not the step that landed, whatever coin
     * of its value is on the chain: a coin names its first note and its worth, not every note beside it.
     */
    const w = await setUp([NOTE, B], chainNotesOf(both));
    const firstW = w.doors(
      {
        payout: async () => {
          throw new Error('the connection dropped');
        }
      },
      [both]
    );
    firstW.builder = withRealOutputs(firstW.builder);
    await expect(payPrivatelyFromCompanyVault(firstW, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    await new PaymentJournalInStore(
      firstW.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    paymentEvents.clear();
    paymentEvents.set(
      'e8'.repeat(32),
      await eventsOfAPayment('e8'.repeat(32), { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n })
    );
    const stillB = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${'e7'.repeat(32).slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    /* RED WHEN: a line one of whose notes the chain still holds is believed to have landed. */
    await expect(
      settlePaymentInFlight({ ...w.doors({}, [stillB]), builder: withRealOutputs(w.doors().builder) }, VAULT)
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect((await w.notesNow()).map((n) => n.nonce)).toEqual([NOTE.nonce, B.nonce]);
  });

  it('A MERGE THE CHAIN DOES NOT HOLD YET OVERTAKES NOTHING: THE PAYMENT ON ITS WAY STILL HOLDS THE VAULT', async () => {
    /* RED WHEN: a merge only written down, never landed, is taken as having spent the payment's note. */
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const t = await setUp([NOTE, B], chainNotesOf(both));
    const first = t.doors(
      {
        payout: async () => {
          throw new Error('the connection dropped');
        }
      },
      [both]
    );
    await expect(payPrivatelyFromCompanyVault(first, order())).rejects.toBeInstanceOf(PaymentNotYetSeen);
    await new PaymentJournalInStore(
      first.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    /*
     * Both notes the merge names have left the chain and its coin is not there, though a transfer naming it can be read:
     * with every note of the line gone, only the coin's absence stops the merge being believed.
     */
    paymentEvents.set(
      'e8'.repeat(32),
      await eventsOfAPayment('e8'.repeat(32), { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n })
    );
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const s = await settlePaymentInFlight(
      { ...t.doors({}, [gone]), builder: withRealOutputs(t.doors().builder) },
      VAULT
    ).catch((e) => e);
    expect(s).toBeInstanceOf(PaymentStillInFlight);
    expect(t.kept.size).toBe(1);
    /* RED WHEN: the record takes in a merged coin the chain does not hold. */
    expect((await t.notesNow()).map((n) => n.nonce)).toEqual([NOTE.nonce, B.nonce]);
  });

  it('A TWO-NOTE PAYMENT THAT LANDED WHILE THE PAGE WAS NOT WATCHING IS SETTLED WITH BOTH NOTES TAKEN OUT', async () => {
    const A = { nonce: '02'.repeat(32), token: TOKEN, value: 120n, createdIn: '0e'.repeat(32) };
    const B = { nonce: '03'.repeat(32), token: TOKEN, value: 100n, createdIn: '0f'.repeat(32) };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${A.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const t = await setUp([A, B], chainNotesOf(both));
    /* Spent exactly, and the send names nothing and then drops: the payment is kept on its way. */
    await expect(
      payPrivatelyFromCompanyVault(
        t.doors(
          {
            payout: async () => {
              throw new Error('the connection dropped');
            }
          },
          [both]
        ),
        order({}, { amount: '220' })
      )
    ).rejects.toBeInstanceOf(PaymentNotYetSeen);
    expect([...t.kept.values()].map((p) => p.further)).toEqual([[{ nonce: B.nonce, token: TOKEN, value: '100' }]]);
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    /* RED WHEN: settling records only the first note - the record would then be refused, or keep a nullified note. */
    expect(await settlePaymentInFlight(t.doors({}, [gone]), VAULT)).toEqual({ state: 'recorded', createdIn: null });
    expect(await t.notesNow()).toEqual([]);
  });

  it('A PAYMENT ON ITS WAY THAT CAN NO LONGER LAND IS LET GO; ONE WHOSE NOTE SOMETHING ELSE SPENT IS LET GO ONLY ONCE THE WHOLE HISTORY SAYS SO', async () => {
    const t = await setUp();
    const lost = t.doors({
      payout: async () => {
        throw new Error('the connection dropped');
      }
    });
    await payPrivatelyFromCompanyVault(lost, order()).catch(() => undefined);
    const later = (ms: number, views: TestView[], over: Partial<VaultService> & Partial<ChainBehind> = {}) => ({
      ...t.doors(over, views),
      builder: withRealOutputs(t.doors().builder),
      now: () => new Date(NOW.getTime() + ms)
    });
    const held = view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    await expect(settlePaymentInFlight(later(DEPOSIT_TIME_TO_LIVE_MS - 1, [held]), VAULT)).rejects.toBeInstanceOf(
      PaymentStillInFlight
    );
    /* RED WHEN: a payment whose note the chain still holds is forgotten before its time to live has passed, or never. */
    expect(await settlePaymentInFlight(later(DEPOSIT_TIME_TO_LIVE_MS + 1, [held]), VAULT)).toEqual({
      state: 'never-landed'
    });
    expect(await t.notesNow()).toEqual([NOTE]);

    const u = await setUp();
    await payPrivatelyFromCompanyVault(
      u.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order()
    ).catch(() => undefined);
    const at = (ms: number, over: Partial<VaultService> & Partial<ChainBehind> = {}) => ({
      ...u.doors(over, [gone]),
      builder: withRealOutputs(u.doors().builder),
      now: () => new Date(NOW.getTime() + ms)
    });
    /* The note is gone and the change is nowhere: kept until its time to live has passed and the history was read in full. */
    await expect(
      settlePaymentInFlight(
        at(DEPOSIT_TIME_TO_LIVE_MS + 1, {
          createdBy: async () => {
            throw new Error('the indexer is down');
          }
        }),
        VAULT
      ),
      'RED WHEN: a payment is let go on a history that could not be read'
    ).rejects.toBeInstanceOf(PaymentStillInFlight);
    await expect(settlePaymentInFlight(at(1), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    /* The history lists no transaction for the change, and this device's own read of the chain holds it: not let go. */
    const real = withRealOutputs(u.doors().builder);
    const change = await real.commitments({ vault: VAULT, coin: wireOfCoin(CHANGE) });
    for (const shows of [
      view({ heldByCommittee: true, started: true, notes: [change.held] }),
      view({ heldByCommittee: true, started: true, notes: [], everCreated: [change.output] })
    ]) {
      const d = {
        ...u.doors({ createdBy: async () => null }, [shows]),
        builder: real,
        now: () => new Date(NOW.getTime() + DEPOSIT_TIME_TO_LIVE_MS + 1)
      };
      /* RED WHEN: the service's listing of no transaction is believed over the change this device read on the chain - a paid person then reads as unpaid. */
      await expect(settlePaymentInFlight(d, VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    }
    expect(u.kept.size, 'the payment is still kept on its way').toBe(1);
    expect(await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'spent-elsewhere' });
    expect(await u.notesNow(), 'RED WHEN: the record is changed for a payment that never landed').toEqual([NOTE]);
    expect(u.kept.size).toBe(0);
  });

  it('A PAYMENT WHOSE CHANGE THE CHAIN SHOWS AND THE VAULT WORKER WILL NOT NAME IS KEPT UNTIL ITS TIME TO LIVE, THEN LET GO AS NOT MATCHED', async () => {
    const t = await setUp();
    await payPrivatelyFromCompanyVault(
      t.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order()
    ).catch(() => undefined);
    paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
    const gone = view({ heldByCommittee: true, started: true, notes: [heldChange] });
    const at = (ms: number) => {
      const d = t.doors({}, [gone]);
      return {
        ...d,
        builder: { ...withRealOutputs(d.builder), creatingTransaction: async () => ({ state: 'refused' as const }) },
        now: () => new Date(NOW.getTime() + ms)
      };
    };
    await expect(settlePaymentInFlight(at(1), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    /* RED WHEN: a change the worker will not name blocks every payment from this browser for ever. */
    expect(await settlePaymentInFlight(at(DEPOSIT_TIME_TO_LIVE_MS + 1), VAULT)).toEqual({ state: 'not-matched' });
    expect(await t.notesNow(), 'RED WHEN: a change nothing established is recorded').toEqual([NOTE]);
    expect(t.kept.size).toBe(0);
  });

  it('CHECK MY LAST DEPOSIT ALSO SETTLES A PAYMENT THIS BROWSER SENT, AND SAYS SO WITHOUT SAYING WHO WAS PAID', async () => {
    const t = await setUp();
    const lost = t.doors({
      payout: async () => {
        throw new Error('the connection dropped');
      }
    });
    await payPrivatelyFromCompanyVault({ ...lost, builder: withRealOutputs(lost.builder) }, order()).catch(
      () => undefined
    );
    paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
    const d = t.doors({}, [view({ heldByCommittee: true, started: true, notes: [heldChange] })]);
    const found = await checkWhatThisBrowserSent(
      {
        ...d,
        builder: withRealOutputs(d.builder),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory<DepositInFlight>(),
        payments: d.inFlight,
        pay: async () => {
          throw new Error('a check asks no wallet');
        },
        clock: () => NOW.getTime()
      },
      VAULT
    );
    /* RED WHEN: the check does not settle a payment on its way - the payment messages send people to it for nothing. */
    expect(found.payment).toEqual({ state: 'recorded', createdIn: PAID_IN });
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    expect(
      t.log.filter((l) => l === 'sent payout'),
      'a check sends nothing'
    ).toHaveLength(0);
    expect(sayWhatTheCheckFound(found)).toMatch(
      /^This browser has no deposit .* Money from a payment this browser sent has left the vault, and the vault's record now shows it\. Open the run to see who was paid\.$/
    );
  });

  it('A PAYMENT HELD BECAUSE THE CHAIN COULD NOT BE READ NAMES NO TIME AFTER WHICH IT IS LET GO, HERE OR IN THE CHECK; ONE THE TIME SETTLES STILL NAMES IT', async () => {
    const unreadWords =
      /The chain could not be read just now\. This payment stays held, and no other payment leaves this vault from here, until it can be\./;
    const heldBy = async (p: Promise<unknown>): Promise<PaymentStillInFlight> => {
      const e: unknown = await p.catch((x) => x);
      expect(e).toBeInstanceOf(PaymentStillInFlight);
      if (!(e instanceof PaymentStillInFlight)) throw new Error('the hold is not a payment still in flight');
      return e;
    };
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const down = {
      createdBy: async () => {
        throw new Error('the indexer is down');
      }
    };
    const t = await setUp();
    await payPrivatelyFromCompanyVault(
      t.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order()
    ).catch(() => undefined);
    const doors = (views: TestView[], over: Partial<ChainBehind> = {}) => ({
      ...t.doors(over, views),
      builder: withRealOutputs(t.doors().builder)
    });

    /* The vault's notes could not be read. RED WHEN: that hold promises payments go ahead after a time. */
    const notes = await heldBy(
      settlePaymentInFlight(
        doors([view({ onChain: false, heldByCommittee: true, started: true, notes: undefined })]),
        VAULT
      )
    );
    expect(notes.unread).toBe(true);
    expect(notes.message).toMatch(unreadWords);
    expect(notes.message).not.toMatch(/never will/);
    /* The transfer that made its change could not be read. RED WHEN: that hold promises payments go ahead after a time. */
    const change = await heldBy(settlePaymentInFlight(doors([gone], down), VAULT));
    expect([change.unread, unreadWords.test(change.message), /never will/.test(change.message)]).toEqual([
      true,
      true,
      false
    ]);
    /* The history lists nothing for its change: the time settles it, and the words name the time. */
    const timed = await heldBy(settlePaymentInFlight(doors([gone]), VAULT));
    expect(
      [timed.unread, /never will/.test(timed.message)],
      'RED WHEN: a hold the time settles stops naming the time'
    ).toEqual([false, true]);

    /* The check carries why it is held, and its sentence follows. */
    const check = async (over: Partial<ChainBehind>) => {
      const d = doors([gone], over);
      return checkWhatThisBrowserSent(
        {
          ...d,
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory<DepositInFlight>(),
          payments: d.inFlight,
          pay: async () => {
            throw new Error('a check asks no wallet');
          },
          clock: () => NOW.getTime()
        },
        VAULT
      );
    };
    const unread = await check(down);
    expect(unread.payment, 'RED WHEN: the check drops why the payment is held').toEqual({
      state: 'still-on-its-way',
      until: expect.any(Number),
      unread: true
    });
    /* RED WHEN: the check tells a person a payment held on an unread chain will never land after a time. */
    expect(sayWhatTheCheckFound(unread)).toMatch(
      /The chain could not be read just now\. This payment stays held, and no other payment leaves this vault from this browser, until it can be\./
    );
    expect(sayWhatTheCheckFound(unread)).not.toMatch(/never will/);
    const settles = await check({});
    expect(settles.payment).toEqual({ state: 'still-on-its-way', until: expect.any(Number) });
    expect(sayWhatTheCheckFound(settles)).toMatch(/If the chain has not shown it by .*, it never will\./);
  });

  it("A PAYMENT THAT KEPT NO COIN, WHOSE NOTE A JOURNALLED MERGE SPENT, IS HELD WITHOUT A TIME WHILE THE TRANSFER THAT MADE THE MERGE'S COIN CANNOT BE READ", async () => {
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n };
    const both = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]
    });
    const afterMerge = view({ heldByCommittee: true, started: true, notes: [`h${merged.nonce.slice(1)}`] });
    const t = await setUp([NOTE, B], chainNotesOf(both));
    await expect(
      payPrivatelyFromCompanyVault(
        t.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [both]),
        order({}, { amount: '500' })
      )
    ).rejects.toBeInstanceOf(PaymentNotYetSeen);
    await new PaymentJournalInStore(
      t.doors().records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    const d = {
      ...t.doors(
        {
          createdBy: async () => {
            throw new Error('the indexer is down');
          }
        },
        [afterMerge]
      ),
      builder: withRealOutputs(t.doors().builder)
    };
    const e: unknown = await settlePaymentInFlight(d, VAULT).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentStillInFlight);
    if (!(e instanceof PaymentStillInFlight)) throw new Error('the hold is not a payment still in flight');
    /* RED WHEN: a hold waiting on a transfer that cannot be read promises payments go ahead after a time. */
    expect([e.unread, /could not be read just now/.test(e.message), /never will/.test(e.message)]).toEqual([
      true,
      true,
      false
    ]);
  });

  it("TWO TABS: A SECOND PAYMENT STOPS BEFORE IT IS SENT WHILE ANOTHER TAB'S IS BEING SENT", async () => {
    const t = await setUp();
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const slow = t.doors({
      payout: async () => {
        await held;
        throw Object.assign(new Error('refused. Nothing was sent.'), { nothingWasSent: true });
      }
    });
    const first = payPrivatelyFromCompanyVault(slow, order()).catch((x) => x);
    await new Promise((r) => setTimeout(r, 5));
    /* The second tab read this browser's records before the first tab kept its payment, so it went on to build one. */
    const tabB = t.doors();
    const e = await payPrivatelyFromCompanyVault(
      { ...tabB, inFlight: { ...tabB.inFlight, get: async () => null } },
      second()
    ).catch((x) => x);
    /* RED WHEN: the payment's record is kept with a plain put - the second tab then replaces it and sends from the same note. */
    expect(e).toBeInstanceOf(PaymentStartedElsewhere);
    expect(t.log.filter((l) => l === 'sent payout')).toHaveLength(0);
    expect(
      [...t.kept.values()].map((p) => p.amount),
      "the first tab's record stands"
    ).toEqual(['200']);
    release();
    await first;
    expect(t.kept.size, 'the first tab forgets its own record once nothing was sent').toBe(0);
  });

  it('A NOTE ANOTHER WRITER ADDED WHILE THE PAYMENT PROVED IS KEPT: THE CHANGE IS APPLIED TO THE POOL AS IT STANDS', async () => {
    /* RED WHEN: the save is built on the copy loaded before the payment - it is then refused as a lost race five
     * times over, or, without the version check, the other writer's note is dropped. */
    const t = await setUp();
    const b = t.doors(landsWhenSent());
    const send = b.service.payout;
    b.service.payout = async (v, tx) => {
      const now = await t.pool().load(VAULT);
      await t
        .pool()
        .save(VAULT, { notes: [...now.notes, { nonce: '02'.repeat(32), token: TOKEN, value: 9n }] }, now.readAt);
      return send(v, tx);
    };
    await payPrivatelyFromCompanyVault(b, order());
    expect((await t.notesNow()).map((n) => n.nonce).sort()).toEqual(['02'.repeat(32), 'cc'.repeat(32)]);
  });
});
