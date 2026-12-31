/** Pay pressed again for a step out of a vault that may still land: the same bytes, one record, and the chain's time alone. */
import { readFileSync } from 'node:fs';

import * as L from '@midnightntwrk/ledger-v9';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { FEE_LIFETIME_MS, INTENT_LIFETIME_MS, LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { describe, expect, it } from 'vitest';

import {
  type CallKept,
  type HandOver,
  MayStillLand,
  proofWasRefused,
  refusedBeforeSending,
  refusedForItsProof
} from './hand-over.js';
import { type PaymentsProving, PROVED_HERE } from './payment-proved-where-chosen.js';
import { DEPOSIT_TIME_TO_LIVE_MS } from './private-deposit-in-flight.js';
import { transactionReadAndFinished } from './transaction-read-here.js';
import {
  datedAt,
  eventsOfAPayment,
  ownOnChain,
  paymentEvents,
  standIn,
  THE_CHAINS_TIME,
  VAULT,
  view
} from './vault-operation.test-support.js';
import { mergeNotesInCompanyVault, payPrivatelyFromCompanyVault } from './vault-pay-privately-and-merge.js';
import { aPrivatePaymentWithMerges } from './vault-pay-privately-and-merge.test-support.js';
import {
  type PaymentInFlight,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStartedElsewhere,
  PaymentStillInFlight,
  type PayoutDoors
} from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import { MergeNotYetSeen, MergeRefusedOnChain } from './vault-step-out-refused.js';

const { NOTE, CHANGE, TOKEN, PAID_IN, A, B, order, second, setUp, twoNotes, wireNote } = aPrivatePaymentWithMerges();
const EN: Readonly<Record<string, string>> = JSON.parse(
  readFileSync(new URL('../../../apps/web/src/locales/common/en.json', import.meta.url), 'utf8')
);
type World = Awaited<ReturnType<typeof setUp>>;

const HELD = view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
const BOTH = view({ heldByCommittee: true, started: true, notes: [A, B].map((n) => `h${n.nonce.slice(1)}`) });
const LANDS_BY = THE_CHAINS_TIME + INTENT_LIFETIME_MS;

/** What one press handed the wallet, and what this device kept as it did. */
interface Handed {
  readonly tx: string;
  readonly kept: CallKept;
  readonly record: PaymentInFlight & { readonly claim: string };
}

/** The person's wallet over `then`, every call it is handed written into `log`. */
const theWallet = (t: World, log: Handed[], then: (kept: CallKept) => Promise<void>): HandOver => ({
  path: 'chain',
  toChain: async (tx, _call, kept) => {
    if (kept === undefined) throw new Error('a step out of a vault says what it keeps');
    const [record] = [...t.kept.values()];
    if (record === undefined) throw new Error('a step out of a vault is handed over with nothing kept of it');
    log.push({ tx, kept, record });
    await then(kept);
  }
});

const mayStillLand = async (): Promise<never> => {
  throw new MayStillLand('the fee payer refused');
};
/** A payer asked about the call, which then has it and answers nothing. */
const payerAsked = async (kept: CallKept): Promise<never> => {
  await kept.feeAdded(null);
  return mayStillLand();
};

const press = (t: World, handOver: HandOver, at = THE_CHAINS_TIME, over: Partial<PayoutDoors> = {}): PayoutDoors => ({
  ...t.doors({}, datedAt(at, HELD)),
  handOver,
  ...over
});
const ended = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => null,
    (e: unknown) => e
  );
const theRecord = (t: World): PaymentInFlight & { readonly claim: string } => {
  const [record] = [...t.kept.values()];
  if (record === undefined) throw new Error('nothing is kept');
  return record;
};

describe('THE BYTES THAT ARE KEPT', () => {
  /* The installed ledger, reading a transaction no proof was made for: its bytes carry the pre-proof marker. */
  const reader = standIn<Parameters<typeof transactionReadAndFinished>[0]>({
    ledger: {
      Transaction: {
        deserialize: (s: string, _p: string, b: string, raw: Uint8Array) =>
          Reflect.apply(L.Transaction.deserialize, L.Transaction, [s, 'pre-proof', b, raw])
      },
      entryPointHash: L.entryPointHash
    }
  });

  it('are finished, so nobody they are handed to can change them, and read again are given back as they are', () => {
    const built = callsIn([[VAULT, 'payout']]);
    const read = transactionReadAndFinished(reader, { transaction: toBase64(built.serialize()), finish: true });
    const finished = read?.finished;
    if (finished === undefined) throw new Error('no finished bytes were given');
    /* RED WHEN: the bytes kept are not bound, so each press binds them anew and sends other bytes. */
    expect(() => L.Transaction.deserialize('signature', 'pre-proof', 'binding', fromBase64(finished))).not.toThrow();
    expect(read?.identifiers).toEqual(built.identifiers());
    /* RED WHEN: bytes already finished are finished again, and the second press sends another transaction. */
    expect(transactionReadAndFinished(reader, { transaction: finished, finish: true })?.finished).toBe(finished);
    /* RED WHEN: a read that did not ask for them pays for the binding. */
    expect(transactionReadAndFinished(reader, { transaction: finished })).not.toHaveProperty('finished');
  });
});

describe('WHAT IS KEPT OF A PAYMENT BEFORE A PAYER IS ASKED', () => {
  it('its finished bytes, its names, its end, whose it is, and when a fee could last land', async () => {
    const t = await setUp();
    const log: Handed[] = [];
    let whenAsked: PaymentInFlight | undefined;
    const e = await ended(
      payPrivatelyFromCompanyVault(
        press(
          t,
          theWallet(t, log, async (kept) => {
            await kept.feeAdded(null);
            whenAsked = theRecord(t);
            return mayStillLand();
          })
        ),
        order()
      )
    );
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    /* RED WHEN: the record lacks the bytes, a name, the end or the person, so a second press builds the payment again. */
    expect(log[0]?.record).toMatchObject({
      transaction: 'O',
      identifiers: ['O named'],
      timeToLive: LANDS_BY,
      pays: { proposal: '0f'.repeat(32), leaf: '0d'.repeat(32) }
    });
    /* RED WHEN: a payer is asked before when its fee could last land is kept. */
    expect(whenAsked?.feeUntil).toBe(THE_CHAINS_TIME + FEE_LIFETIME_MS);
    /* RED WHEN: a payer that refused and may send it has the record let go. */
    expect(t.kept.size).toBe(1);
  });

  it("a fee is taken to last as long as the payment when the chain's time cannot be read", async () => {
    const t = await setUp();
    const d = press(t, theWallet(t, [], payerAsked));
    const blind = {
      ...d.builder,
      accountPresence: async () => {
        throw new Error('the indexer is down');
      }
    };
    await ended(payPrivatelyFromCompanyVault({ ...d, builder: blind }, order()));
    /* RED WHEN: an unread chain is read as a fee already over, or the device's own clock is used in its place. */
    expect(theRecord(t).feeUntil).toBe(LANDS_BY);
  });

  it('a payer that refuses and then sends it: the payment is found, recorded, and nobody is paid twice', async () => {
    const t = await setUp();
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], payerAsked)), order()));
    paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
    const gone = view({ heldByCommittee: true, started: true, notes: [`h${CHANGE.nonce.slice(1)}`] });
    /* RED WHEN: a payment the payer sent after refusing it is not found by the record this device held. */
    expect(await settlePaymentInFlight(t.doors({}, [gone]), VAULT)).toEqual({ state: 'recorded', createdIn: PAID_IN });
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    expect(t.kept.size).toBe(0);
  });
});

describe('PAY PRESSED AGAIN FOR THE SAME PERSON', () => {
  it('sends the very same bytes under a claim of its own, builds nothing, and asks no payer while its fee may land', async () => {
    const t = await setUp();
    const log: Handed[] = [];
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, payerAsked)), order()));
    const built = t.log.filter((l) => l.startsWith('build ')).length;
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), order()));
    const [first, again] = log;
    /* RED WHEN: a second press builds the payment again, which the chain could take beside the first. */
    expect([again?.tx, t.log.filter((l) => l.startsWith('build ')).length]).toEqual([first?.tx, built]);
    /* RED WHEN: the bytes are sent under the first press's claim, which that press may still let go. */
    expect(again?.record.claim).not.toBe(first?.record.claim);
    expect([first?.kept.heldBefore, again?.kept.heldBefore]).toEqual([false, true]);
    /* RED WHEN: a payer is asked for a second fee while the first may still land. */
    expect([first?.kept.payerNotAsked, again?.kept.payerNotAsked]).toEqual([
      undefined,
      expect.stringMatching(/a fee it added may still be used/u)
    ]);
    expect(t.kept.size).toBe(1);
  });

  it("asks the payer again only once a block is past that fee's own end", async () => {
    for (const [at, asked] of [
      [THE_CHAINS_TIME + 240_000, false],
      [THE_CHAINS_TIME + 240_001, true]
    ] as const) {
      const t = await setUp();
      const log: Handed[] = [];
      const answered = async (kept: CallKept) => {
        await kept.feeAdded(null);
        await kept.feeAdded(THE_CHAINS_TIME + 240_000);
        return mayStillLand();
      };
      await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, answered)), order()));
      await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand), at), order()));
      /* RED WHEN: the payer's own answer of when its fee ends is not kept, or is judged by anything but a block's time. */
      expect(log[1]?.kept.payerNotAsked === undefined, String(at)).toBe(asked);
    }
  });

  it('a refusal of the second press never lets the record go, nor says the payment was not sent', async () => {
    const t = await setUp();
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], payerAsked)), order()));
    const refused = async () => {
      throw refusedBeforeSending(new Error('you chose not to pay the fee'));
    };
    const e = await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], refused)), order()));
    /* RED WHEN: a press refused before it sent anything drops the payment a payer still holds. */
    expect(t.kept.size).toBe(1);
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
  });

  it('a merge of the same notes goes again by its same bytes; other notes are refused by what is on its way', async () => {
    const t = await twoNotes();
    const log: Handed[] = [];
    const merging = (handOver: HandOver) => ({ ...t.doors({}, [BOTH]), handOver });
    const notes = [wireNote(A), wireNote(B)];
    const first = await ended(
      mergeNotesInCompanyVault(merging(theWallet(t, log, payerAsked)), { vault: VAULT, notes })
    );
    expect(first).toBeInstanceOf(MergeNotYetSeen);
    await ended(
      mergeNotesInCompanyVault(merging(theWallet(t, log, mayStillLand)), { vault: VAULT, notes: [...notes].reverse() })
    );
    /* RED WHEN: a merge on its way is built again, or its second press is held to the order its notes are named in. */
    expect(log.map((h) => h.tx)).toEqual(['M', 'M']);
    const paying = await ended(payPrivatelyFromCompanyVault(merging(theWallet(t, log, mayStillLand)), order()));
    /* RED WHEN: a payment is sent beside a merge that may still land, or the person is not told what is in the way. */
    expect(paying).toBeInstanceOf(PaymentStillInFlight);
    expect(paying).toHaveProperty('message', expect.stringMatching(/^a merge of this vault's notes sent earlier/u));
    expect(log).toHaveLength(2);
  });
});

describe('A PROOF THE NETWORK DOES NOT TAKE', () => {
  const noProof = async (): Promise<never> => {
    throw refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid')));
  };
  const afterAPayer = async (kept: CallKept): Promise<never> => {
    await kept.feeAdded(null);
    return noProof();
  };
  const buildsIn = (t: World) => t.log.filter((l) => l.startsWith('build ')).length;

  it('lets the payment go though a payer was asked, and the next press makes a new one at once', async () => {
    const t = await setUp();
    const e = await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], afterAPayer)), order()));
    /* RED WHEN: bytes that can never land are said to be on their way. */
    expect(proofWasRefused(e)).toBe(true);
    /* RED WHEN: they are kept, so each press for the next minutes sends the same bad proof again. */
    expect(t.kept.size).toBe(0);
    const built = buildsIn(t);
    const log: Handed[] = [];
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), order()));
    expect([buildsIn(t) - built, log[0]?.kept.heldBefore, log[0]?.kept.payerNotAsked]).toEqual([1, false, undefined]);
  });

  it('lets go the same bytes an earlier press handed over too', async () => {
    const t = await setUp();
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], payerAsked)), order()));
    const e = await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], noProof)), order()));
    expect([proofWasRefused(e), t.kept.size]).toEqual([true, 0]);
  });

  it('points at the box only where a server proved it', async () => {
    const said = async (at?: string) => {
      const t = await setUp();
      const proving: PaymentsProving = {
        ...PROVED_HERE,
        proved: async (p) => ({ ...(await PROVED_HERE.proved(p)), ...(at === undefined ? {} : { provedAt: at }) })
      };
      return ended(
        payPrivatelyFromCompanyVault(press(t, theWallet(t, [], noProof), THE_CHAINS_TIME, { proving }), order())
      );
    };
    /* RED WHEN: a person whose company's server made a bad proof is not told how to pay without it. */
    expect(await said('https://prover.acme.example')).toMatchObject({
      message:
        'the proof was not valid, so the network did not take it and nothing was paid by it. ' +
        `Tick "${EN['proving.box']!.replace(/\.$/u, '')}" and pay again.`,
      nothingWasSent: true
    });
    /* RED WHEN: a person this device proved for is sent to a box that changes nothing. */
    expect(await said()).toMatchObject({ message: 'the proof was not valid' });
  });

  it("puts back a server's payment when this device's own in its place is refused: the first may still land", async () => {
    const t = await setUp();
    const at = 'https://prover.acme.example';
    const there: PaymentsProving = {
      ...PROVED_HERE,
      proved: async (p) => ({ ...(await PROVED_HERE.proved(p)), provedAt: at })
    };
    await ended(
      payPrivatelyFromCompanyVault(press(t, theWallet(t, [], payerAsked), THE_CHAINS_TIME, { proving: there }), order())
    );
    const { claim: _first, ...before } = theRecord(t);
    const here: PaymentsProving = { ...PROVED_HERE, onThisDevice: () => true };
    const e = await ended(
      payPrivatelyFromCompanyVault(press(t, theWallet(t, [], noProof), THE_CHAINS_TIME, { proving: here }), order())
    );
    const { claim: _now, ...after } = theRecord(t);
    /* RED WHEN: the payment that may land is forgotten, or the bad bytes are kept and sent at every press. */
    expect(after).toEqual(before);
    /* RED WHEN: a payment the server's copy may still make is told as one that can no longer be made. */
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
  });
});

describe('A PAYER THAT SAID NO', () => {
  const said =
    (again: number | null) =>
    async (kept: CallKept): Promise<never> => {
      await kept.feeAdded(null);
      await kept.payerSaidNo(again);
      return mayStillLand();
    };

  it('is asked again at the next press, or once a block is past the time it named, and is never said to have added a fee', async () => {
    const free = THE_CHAINS_TIME + 180_000;
    for (const [again, at, asked] of [
      [null, THE_CHAINS_TIME, true],
      [free, free, false],
      [free, free + 1, true]
    ] as const) {
      const t = await setUp();
      const log: Handed[] = [];
      await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, said(again))), order()));
      /* RED WHEN: a payer that added no fee is kept as one that may have, for as long as a fee can last. */
      expect(theRecord(t).feeUntil).toBeUndefined();
      await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand), at), order()));
      const atTheNextPress = log[1]?.kept;
      /* RED WHEN: a person with no DUST is offered only their own DUST though the payer said it can pay again. */
      expect(atTheNextPress?.payerNotAsked === undefined, `${String(again)} at ${at}`).toBe(asked);
      /* RED WHEN: the person is told that a payer that said no may have added a fee. */
      if (!asked) expect(atTheNextPress?.payerNotAsked).toMatch(/^the fee payer said it can pay for you again at /u);
      expect(atTheNextPress?.heldBefore).toBe(true);
    }
  });
});

describe('A SEND THAT DID NOT GO THROUGH', () => {
  it('is looked for once and then told, its record held', async () => {
    const t = await setUp();
    let looks = 0;
    const d = press(t, theWallet(t, [], payerAsked));
    const createdBy: typeof d.builder.createdBy = async () => {
      looks += 1;
      return null;
    };
    const e = await ended(
      payPrivatelyFromCompanyVault({ ...d, builder: { ...d.builder, createdBy }, waitMs: 60_000, everyMs: 1 }, order())
    );
    /* RED WHEN: the window waits ten minutes for a payment this wallet never submitted. */
    expect(looks).toBe(1);
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(t.kept.size).toBe(1);
  });
});

describe('PAY PRESSED FOR ANOTHER PERSON', () => {
  it('names the payment still on its way and sends nothing', async () => {
    const t = await setUp();
    const log: Handed[] = [];
    const one = order();
    const two = second();
    const both = { ...one.order, payments: [one.payment, two.payment] };
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, payerAsked)), order()));
    const e = await ended(
      payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), { order: both, payment: two.payment })
    );
    /* RED WHEN: bytes that pay one person are sent for another, or a second payment is built over notes that may be gone. */
    expect(log).toHaveLength(1);
    expect(e).toBeInstanceOf(PaymentStillInFlight);
    expect(e).toHaveProperty('message', expect.stringMatching(/^the payment to person 1 of the 2 this proposal pays/u));
    const elsewhere = await ended(
      payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), order({ proposal: 'e1'.repeat(32) }))
    );
    /* RED WHEN: the same leaf in another proposal is taken for the payment on its way. */
    expect(elsewhere).toHaveProperty('message', expect.stringMatching(/^a payment of another approved proposal/u));
    expect(log).toHaveLength(1);
  });
});

describe('TWO TABS', () => {
  it('a press refused at the door in one tab never drops the record a second tab has claimed', async () => {
    const t = await setUp();
    const log: Handed[] = [];
    let secondTab: Promise<unknown> | undefined;
    const e = await ended(
      payPrivatelyFromCompanyVault(
        press(
          t,
          theWallet(t, log, async () => {
            secondTab = ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), order()));
            await secondTab;
            throw refusedBeforeSending(new Error('refused at the door'));
          })
        ),
        order()
      )
    );
    /* RED WHEN: the first tab says nothing was sent of the bytes the second tab is sending. */
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(e).toHaveProperty('message', expect.stringMatching(/another window of this browser has taken it up/u));
    expect(e).toHaveProperty('message', expect.not.stringMatching(/refused at the door/u));
    /* RED WHEN: the first tab lets go of the record by the vault alone, and the second tab's payment is forgotten. */
    expect(theRecord(t).claim).toBe(log[1]?.record.claim);
    expect(log[1]?.tx).toBe(log[0]?.tx);
  });

  it('a tab whose record another tab claimed first sends nothing', async () => {
    const t = await setUp();
    const log: Handed[] = [];
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, payerAsked)), order()));
    const d = press(t, theWallet(t, log, mayStillLand));
    const e = await ended(
      payPrivatelyFromCompanyVault({ ...d, inFlight: { ...d.inFlight, reclaim: async () => null } }, order())
    );
    /* RED WHEN: two tabs both send the kept bytes, each believing the record is its own. */
    expect(e).toBeInstanceOf(PaymentStartedElsewhere);
    expect(log).toHaveLength(1);
  });
});

describe('WHEN A PAYMENT ON ITS WAY IS OVER', () => {
  const onItsWay = async (): Promise<World> => {
    const t = await setUp();
    await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], mayStillLand)), order()));
    return t;
  };
  const settled = (t: World, at: number, over: Partial<PayoutDoors> = {}) =>
    ended(settlePaymentInFlight(press(t, { path: 'chain' }, at, over), VAULT).then((s) => Promise.reject(s)));

  it("a device clock far ahead drops nothing: only a block past the payment's end does", async () => {
    const t = await onItsWay();
    const fast = { now: () => new Date(LANDS_BY + 10 * 60 * 60_000) };
    /* RED WHEN: a clock an hour fast forgets a payment the chain can still take, and the person is paid twice. */
    expect(await settled(t, LANDS_BY + LANDS_BY_MARGIN_MS, fast)).toBeInstanceOf(PaymentStillInFlight);
    expect(t.kept.size).toBe(1);
    /* RED WHEN: a payment no block can take any more holds the vault for good. */
    expect(await settled(t, LANDS_BY + LANDS_BY_MARGIN_MS + 1)).toEqual({ state: 'never-landed' });
    expect([t.kept.size, await t.notesNow()]).toEqual([0, [NOTE]]);
  });

  it('a chain that cannot be read, or names no time, holds it whatever the time', async () => {
    const t = await onItsWay();
    const d = press(t, { path: 'chain' }, LANDS_BY + DEPOSIT_TIME_TO_LIVE_MS);
    const down = async () => {
      throw new Error('the indexer is down');
    };
    const untimed: typeof d.builder.vaultOnChain = async (i) => {
      const read = await d.builder.vaultOnChain(i);
      if (!read.onChain) return read;
      const { blockTime: _none, ...rest } = read;
      return rest;
    };
    for (const vaultOnChain of [down, untimed]) {
      const e = await settled(t, 0, { builder: { ...d.builder, vaultOnChain } });
      /* RED WHEN: an unread chain, or a read with no block's time, is taken for a payment that never landed. */
      expect(e).toBeInstanceOf(PaymentStillInFlight);
      expect(e).toMatchObject({ unread: true });
    }
    expect(t.kept.size).toBe(1);
  });

  it('a record from before ends were kept is held for 75 minutes, by a block', async () => {
    const t = await setUp();
    t.kept.set(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: '500' },
      amount: '200',
      change: { ...wireNote(CHANGE) },
      recordedAt: THE_CHAINS_TIME,
      claim: 'old'
    });
    /* RED WHEN: a record with no end of its own is let go at once, or never. */
    expect(await settled(t, THE_CHAINS_TIME + 75 * 60_000)).toBeInstanceOf(PaymentStillInFlight);
    expect(await settled(t, THE_CHAINS_TIME + 75 * 60_000 + 1)).toEqual({ state: 'never-landed' });
  });

  it('the chain took it and refused what it does: it is let go at once, in the press or the next one', async () => {
    const t = await setUp();
    const refusedThere = async () => {
      ownOnChain.set('O', { of: 'refused', transactionHash: 'af'.repeat(32) });
      return mayStillLand();
    };
    const e = await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, [], refusedThere)), order()));
    /* RED WHEN: a payment that keeps a coin and failed on the chain is waited for until its end. */
    expect(e).toBeInstanceOf(PaymentRefusedOnChain);
    expect(t.kept.size).toBe(0);
    const later = await onItsWay();
    ownOnChain.set('O', { of: 'refused', transactionHash: 'af'.repeat(32) });
    expect(await settled(later, THE_CHAINS_TIME)).toEqual({ state: 'never-landed' });
    const m = await twoNotes();
    ownOnChain.set('M', { of: 'refused', transactionHash: 'af'.repeat(32) });
    const merged = await ended(
      mergeNotesInCompanyVault(
        { ...m.doors({}, [BOTH]), handOver: theWallet(m, [], mayStillLand) },
        { vault: VAULT, notes: [wireNote(A), wireNote(B)] }
      )
    );
    /* RED WHEN: a merge the chain refused is told as a payment, or looked for as one and never found. */
    expect(merged).toBeInstanceOf(MergeRefusedOnChain);
  });

  it('one that landed since the vault was read is held for its record, and its bytes are not sent again', async () => {
    const t = await onItsWay();
    ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    const log: Handed[] = [];
    const e = await ended(payPrivatelyFromCompanyVault(press(t, theWallet(t, log, mayStillLand)), order()));
    /* RED WHEN: a payment the chain already holds is sent again, its fee paid for nothing. */
    expect(log).toEqual([]);
    expect(e).toHaveProperty('message', expect.stringMatching(/it has just landed/u));
  });
});
