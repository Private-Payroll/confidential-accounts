import { seatBarOf } from 'midnight-identity/profile/records-key';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { vaultNoteCommitment } from 'vaults-core/midnight/note-index.js';
import { describe, expect, it } from 'vitest';

import type { Kept } from './in-flight-on-this-device.js';
import { paymentsProving } from './payment-proved-where-chosen.js';
import type { EventOnTheWire } from './vault-builder.js';
import { confirmPayment } from './vault-builder.js';
import {
  ADA,
  anUnsetNewerSecret,
  aServiceThatLies,
  eventsOfAPayment,
  ownOnChain,
  paymentEvents,
  standIn,
  VAULT,
  view,
  walletKey,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import {
  MergeNotAsBuilt,
  mergeNotesInCompanyVault,
  MergeNotYetSeen,
  payPrivatelyFromCompanyVault
} from './vault-pay-privately-and-merge.js';
import { aPrivatePaymentWithMerges } from './vault-pay-privately-and-merge.test-support.js';
import {
  type PaymentInFlight,
  PaymentLandedUnrecorded,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStillInFlight
} from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import { VaultAskFailed } from './vault-worker-client.js';

describe('A PRIVATE PAYMENT OUT', () => {
  const {
    TOKEN,
    PAID_IN,
    NOTE,
    CHANGE,
    NOW,
    order,
    setUp,
    landsWhenSent,
    A,
    B,
    MERGED,
    MERGED_IN,
    wireNote,
    eventsOfAMerge,
    mergeLandsWhenSent,
    twoNotes
  } = aPrivatePaymentWithMerges();

  it("A PRIVATE PAYMENT IS BUILT ON THE BLOCK AND THE EVENTS THIS DEVICE READ AT THE WALLET'S INDEXER, AND CONFIRMED BY THEM; THE SERVICE IS NEVER ASKED", async () => {
    const t = await setUp();
    const asked: string[] = [];
    const d = t.doors(landsWhenSent());
    const done = await payPrivatelyFromCompanyVault({ ...d, service: aServiceThatLies(d.service, asked) }, order());
    /* RED WHEN: the block, the note's events or the payment's own events are asked of the service. */
    expect(asked).toEqual([]);
    /* RED WHEN: the payment is built at any block but the one this device read, or on any events but those it read. */
    expect(t.log).toContain('build payout spending 01 with 1 event(s) at B1');
    expect(t.log.filter((l) => l.endsWith(' here'))).toEqual(['read the block here', 'read events of 0e here']);
    /* RED WHEN: the change is recorded under anything but the transaction the vault's own history, read here, shows made it. */
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    /* RED WHEN: a payment whose own transaction the chain shows is not said to be this person's. */
    expect([done.seenAs, done.transactionHash]).toEqual(['its-own-transaction', PAID_IN]);
  });

  it('WRITES THE PAYMENT DOWN ONCE IT IS BUILT AND BEFORE IT IS SENT, AND ADVANCES THE POOL ONLY ON THE TRANSACTION THAT MADE ITS CHANGE', async () => {
    /* RED WHEN: the journal line moves below the send (the journal read as the wallet sends is then empty) or above the build (the read inside the builder stand-in then finds it); the pool is advanced before the vault's history shows the change (the log then lacks that search); or the change is saved under anything but the transaction that made it. */
    const t = await setUp();
    let journalledAtBuild = -1;
    let journalledWhenSent = -1;
    let builtWith = '';
    const b = t.doors(landsWhenSent());
    const build = b.builder.payout;
    b.builder.payout = async (i) => {
      journalledAtBuild = (await t.journal()).length;
      builtWith = i.secret;
      return build(i);
    };
    const send = b.service.payout;
    b.service.payout = async (v, tx) => {
      journalledWhenSent = (await t.journal()).length;
      return send(v, tx);
    };
    const done = await payPrivatelyFromCompanyVault(b, order());
    expect([journalledAtBuild, journalledWhenSent]).toEqual([0, 1]);
    /* RED WHEN: the payment is built with anything but the vault's secret as the company's filed record holds it. */
    expect(builtWith).toBe(openNonceSecrets((await b.records('nonce-secret').get(VAULT))!, VAULT, ADA).secrets[0]);
    expect(t.log).toEqual([
      'read the block here',
      'choose',
      'read events of 0e here',
      'build payout spending 01 with 1 event(s) at B1',
      expect.stringMatching(/^found [0-9a-f]{4} in dd$/u)
    ]);
    expect(done).toEqual({
      transactionHash: PAID_IN,
      spent: NOTE.nonce,
      change: { ...CHANGE, value: '300' },
      seenAs: 'its-own-transaction'
    });
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    const lines = await t.journal();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n }, amount: 200n });
  });

  it("A STEP THAT TOOK THIS VAULT'S NOTE AND LEFT A COIN NO RECORD ON THIS DEVICE HOLDS: AFTER SETTLING, THE PAYMENT'S OPEN REBUILDS THE RECORD AND PAYS FROM THAT COIN", async () => {
    /*
     * The pool holds a note a split nobody journalled took and the chain holds the piece it left: once anything this
     * browser sent is settled, the rebuild files the piece and drops the note, and the payment is planned from that.
     */
    const PIECE = { nonce: '0a'.repeat(32), token: TOKEN, value: 300n };
    const PIECE_MADE = await vaultNoteCommitment(PIECE, VAULT);
    const t = await setUp([NOTE], [`h${PIECE.nonce.slice(1)}`]);
    const views = [
      view({
        heldByCommittee: true,
        started: true,
        notes: [`h${PIECE.nonce.slice(1)}`],
        everCreated: [await vaultNoteCommitment(NOTE, VAULT), PIECE_MADE],
        nonceCommitment: '5c'.repeat(32),
        splitJournal: []
      })
    ];
    const d = t.doors(landsWhenSent({ ...CHANGE, value: 100n }), views);
    const asked: string[] = [];
    const base = d.builder;
    d.builder = {
      ...d.builder,
      vaultRebuilt: async (a) => {
        asked.push(
          `rebuilt over ${a.versions.map((v) => v.notes.map((n) => n.nonce.slice(0, 2)).join('+')).join(',')}`
        );
        return {
          held: [
            {
              nonce: PIECE.nonce,
              token: TOKEN,
              value: '300',
              held: `h${PIECE.nonce.slice(1)}`,
              output: PIECE_MADE
            }
          ],
          unexplained: [],
          copy: null,
          said: []
        };
      },
      createdBy: async (i) =>
        i.commitment === PIECE_MADE
          ? { transactionHash: '0e'.repeat(32), events: [standIn<EventOnTheWire>({})] }
          : base.createdBy(i),
      creatingTransaction: async (i) =>
        i.commitment === PIECE_MADE ? { state: 'found', createdIn: '0e'.repeat(32) } : base.creatingTransaction(i)
    };
    const done = await payPrivatelyFromCompanyVault(d, order());
    /* RED WHEN: opening the vault for a payment does not rebuild its record, so the note the chain no longer holds is chosen. */
    expect(asked).toEqual(['rebuilt over 01']);
    expect(t.log).toContain('build payout spending 0a with 1 event(s) at B1');
    expect(done.spent).toBe(PIECE.nonce);

    /* This browser's own payment of that note, kept no change and found gone: settled first, and only then rebuilt. */
    const u = await setUp([NOTE], [`h${PIECE.nonce.slice(1)}`]);
    u.kept.set(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: '500' },
      amount: '500',
      change: null,
      recordedAt: NOW.getTime(),
      identifiers: ['O0 named'],
      timeToLive: NOW.getTime(),
      transaction: 'O0',
      claim: 'earlier'
    });
    ownOnChain.set('O0', { of: 'landed', transactionHash: 'd0'.repeat(32) });
    const e = u.doors(landsWhenSent({ ...CHANGE, value: 100n }), views);
    e.builder = { ...d.builder, payout: e.builder.payout };
    asked.length = 0;
    await payPrivatelyFromCompanyVault(e, order());
    /* RED WHEN: the record is rebuilt before what this browser sent is settled (the rebuild would see the settled note still held). */
    expect(asked).toEqual(['rebuilt over ']);
  });

  it('A REBUILD THAT FAILS STOPS NO PAYMENT: THE PAYMENT IS MADE FROM THE RECORD AS FILED', async () => {
    const t = await setUp([NOTE], [`h${NOTE.nonce.slice(1)}`, `h${'5b'.repeat(32).slice(1)}`]);
    const d = t.doors(landsWhenSent());
    d.builder = {
      ...d.builder,
      vaultRebuilt: async () => {
        throw new Error('the vault worker stopped');
      }
    };
    /* RED WHEN: a failure of the rebuild is thrown into the payment, so a service withholding a journal stops a payment the record could make. */
    const done = await payPrivatelyFromCompanyVault(d, order());
    expect(done.spent).toBe(NOTE.nonce);
  });

  it('A PAYMENT THAT DRAWS ON TWO NOTES IS PLANNED, WRITTEN DOWN, BUILT AND RECORDED WITH BOTH, AS THE CHAIN HOLDS IT', async () => {
    /*
     * Two notes of 120 and 100 pay 200 together, and no single note covers it; the planner offers the larger first.
     * RED WHEN: the journal line, the build or the record names only the first note - the rebuild would then propose a change the chain never made, and the pool would keep offering a note the chain has nullified.
     */
    const change = { nonce: 'cc'.repeat(32), token: TOKEN, value: 20n };
    const t = await setUp([B, A], [`h${A.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]);
    const b = t.doors(landsWhenSent(change));
    let inFlightWhileSending: PaymentInFlight | null = null;
    const send = b.service.payout;
    b.service.payout = async (v, tx) => {
      inFlightWhileSending = await b.inFlight.get(v);
      return send(v, tx);
    };
    const done = await payPrivatelyFromCompanyVault(b, order());
    expect(t.log).toEqual([
      'read the block here',
      'choose',
      'read events of 0e here',
      'read events of 0f here',
      'build payout spending 02+03 with 1+1 event(s) at B1',
      expect.stringMatching(/^found [0-9a-f]{4} in dd$/u)
    ]);
    expect(done).toMatchObject({ spent: A.nonce, change: { ...change, value: '20' } });
    const [line] = await t.journal();
    expect(line, 'RED WHEN: the journal names only the note offered first').toMatchObject({
      spent: { nonce: A.nonce, value: 120n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 100n }],
      step: 'payment',
      amount: 200n
    });
    expect(
      (inFlightWhileSending as PaymentInFlight | null)?.further,
      'RED WHEN: the record kept while the payment is sent forgets the further note'
    ).toEqual([{ nonce: B.nonce, token: TOKEN, value: '100' }]);
    expect(await t.notesNow(), 'RED WHEN: the pool keeps the further note the chain has nullified').toEqual([
      { ...change, createdIn: PAID_IN }
    ]);
  });

  it("A PAYMENT OUT OF A VAULT THE ACCOUNT HAS NOT ADOPTED, AS THE SIGNER'S OWN WALLET READS IT, IS REFUSED BEFORE ANYTHING IS WRITTEN DOWN", async () => {
    const t = await setUp();
    const b = {
      ...t.doors(landsWhenSent()),
      onChain: async () => ({
        holders: {
          committee: [],
          threshold: 1,
          seats: [],
          approvals: 1,
          vaultThresholds: [],
          policyBar: null,
          seatBar: seatBarOf(1, null),
          adoptedVaults: [],
          founding: '4a'.repeat(32),
          foundingCommittee: [{ tag: 'schnorr', value: walletKey(0x11) }]
        }
      })
    };
    const e = await payPrivatelyFromCompanyVault(b, order()).catch((x: Error) => x);
    /* RED WHEN: a payment is made out of a vault the service named and the account never adopted. */
    expect(messageOf(e)).toMatch(/not one your company's account has adopted/);
    expect(await t.journal()).toEqual([]);
    expect(t.log.filter((l) => l.startsWith('build') || l === 'choose')).toEqual([]);
  });

  it('A PAYMENT IS BUILT UNDER THE SECRET THE VAULT HOLDS, FOUND IN AN EARLIER VERSION WHEN A NEWER ONE THE VAULT NEVER TOOK IS FILED, AND FILES NOTHING', async () => {
    const t = await setUp();
    const b = t.doors(landsWhenSent());
    const theVaults = await anUnsetNewerSecret(b.records);
    b.builder.secretIsTheVaults = async (i) => i.secret === theVaults;
    let builtWith = '';
    const build = b.builder.payout;
    b.builder.payout = async (i) => {
      builtWith = i.secret;
      return build(i);
    };
    await payPrivatelyFromCompanyVault(b, order());
    /* RED WHEN: a payment refuses, or builds, under the records' newest secret when the vault holds an earlier one. */
    expect(builtWith).toBe(theVaults);
    /* RED WHEN: a payment files a version again on its way: a re-file can put a record with fewer secrets over a newer one. */
    expect((await b.records('nonce-secret').get(VAULT))!.version).toBe(2);
  });

  /* RED WHEN: a payment is written down or built under a secret the vault's commitment does not name. */
  it('A PAYMENT UNDER A SECRET THE VAULT DOES NOT HOLD IS REFUSED BEFORE ANYTHING IS WRITTEN DOWN OR BUILT', async () => {
    const t = await setUp();
    /* The service's block names the vault's state 'V'; this device read 'DEVICE'. */
    const b = t.doors(landsWhenSent(), [
      view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`], state: 'DEVICE' })
    ]);
    const asked: string[] = [];
    b.builder.secretIsTheVaults = async (i) => {
      asked.push(i.state);
      return false;
    };
    const e = await payPrivatelyFromCompanyVault(b, order()).catch((x: Error) => x);
    expect(messageOf(e)).toMatch(
      /holds the secret this vault holds now, so nothing was built from it\. Nothing was sent/
    );
    /* Asked of the state this device read, by the payment's own check. RED WHEN: it is asked of the state the service served. */
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(['DEVICE']));
    expect(await t.journal()).toEqual([]);
    expect(t.log.filter((l) => l.startsWith('build'))).toEqual([]);
  });

  it("A NOTE SPENT EXACTLY LEAVES NO CHANGE, AND THE POOL LOSES THE NOTE ONCE THE CHAIN SHOWS THE PAYMENT'S OWN TRANSACTION", async () => {
    const t = await setUp();
    const done = await payPrivatelyFromCompanyVault(t.doors(landsWhenSent(null)), order({}, { amount: '500' }));
    expect(done.change).toBeNull();
    expect(await t.notesNow()).toEqual([]);
    /* RED WHEN: a payment found by its own transaction is reported as found by what it left, or under another name. */
    expect([done.seenAs, done.transactionHash]).toEqual(['its-own-transaction', PAID_IN]);
  });

  it('A PAYMENT THAT KEEPS NO CHANGE IS RECORDED ONLY BY ITS OWN TRANSACTION: NEVER BY A HASH THE SERVICE NAMED, NEVER BY ITS NOTE LEAVING', async () => {
    /*
     * The service names a transaction whose events pay a person, and the chain no longer holds the note: neither says
     * this payment landed. Its own transaction, looked for by the identifiers read from it before the send, does.
     */
    const t = await setUp();
    const gone = view({ heldByCommittee: true, started: true, notes: [] });
    const keptAtTheSend: Kept<PaymentInFlight>[] = [];
    const d = t.doors(
      {
        payout: async () => {
          keptAtTheSend.push(...t.kept.values());
          paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, null));
        }
      },
      [view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] }), gone]
    );
    const e = await payPrivatelyFromCompanyVault(d, order({}, { amount: '500' })).catch((x) => x);
    /* RED WHEN: the payment is recorded on the service's hash or on its note leaving the vault. */
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(await t.notesNow()).toEqual([NOTE]);
    /* RED WHEN: the record kept before the send does not name the payment's own transaction. */
    expect(keptAtTheSend).toHaveLength(1);
    expect(keptAtTheSend[0]).toMatchObject({
      identifiers: ['O named'],
      timeToLive: NOW.getTime() + INTENT_LIFETIME_MS,
      transaction: 'O',
      change: null
    });
    /* RED WHEN: settling records it on its note leaving while its own transaction is unseen. */
    await expect(settlePaymentInFlight(t.doors({}, [gone]), VAULT)).rejects.toBeInstanceOf(PaymentStillInFlight);
    expect(await t.notesNow()).toEqual([NOTE]);
    ownOnChain.set('O', { of: 'landed', transactionHash: 'a7'.repeat(32) });
    expect(await settlePaymentInFlight(t.doors({}, [gone]), VAULT)).toEqual({ state: 'recorded', createdIn: null });
    expect(await t.notesNow()).toEqual([]);
    expect(t.kept.size).toBe(0);
  });

  it('A PAYMENT WHOSE OWN TRANSACTION CANNOT BE READ IS NOT SENT', async () => {
    for (const [why, read] of [
      [
        'a transaction whose finished bytes are not given',
        async () => ({
          identifiers: ['O named'],
          timeToLive: 1,
          calls: [{ address: VAULT, entryPoint: 'payout', segments: [1] }],
          claims: []
        })
      ],
      [
        'a transaction that names no identifier',
        async () => ({
          identifiers: [],
          timeToLive: 0,
          calls: [{ address: VAULT, entryPoint: 'payout', segments: [1] }],
          claims: [],
          finished: 'O'
        })
      ],
      [
        'a transaction with no time to live this can read',
        async () => ({
          identifiers: ['O named'],
          timeToLive: null,
          calls: [{ address: VAULT, entryPoint: 'payout', segments: [1] }],
          claims: [],
          finished: 'O'
        })
      ],
      [
        'a transaction that carries no payout of this vault',
        async () => ({ identifiers: ['O named'], timeToLive: 0, calls: [], claims: [], finished: 'O' })
      ],
      ['bytes that are no transaction', async () => null]
    ] as const) {
      const t = await setUp();
      let sent = 0;
      const d = t.doors({
        payout: async () => {
          sent += 1;
        }
      });
      d.builder = { ...d.builder, readTransaction: read };
      const e = await payPrivatelyFromCompanyVault(d, order({}, { amount: '500' })).catch((x) => x);
      /* RED WHEN: a payment this device could never find on the chain by its own transaction is sent. */
      expect([sent, t.kept.size], `RED WHEN: ${why} is sent`).toEqual([0, 0]);
      expect(e.message).toMatch(/did not send it\. Nothing was sent/);
    }
  });

  it('A PAYMENT THAT KEEPS NO CHANGE AND THE CHAIN REFUSED IS LET GO AT ONCE AND SAYS NOBODY WAS PAID BY IT; SETTLED LATER, IT NEVER LANDED', async () => {
    const t = await setUp();
    const d = t.doors({
      payout: async () => {
        ownOnChain.set('O', { of: 'refused', transactionHash: 'af'.repeat(32) });
      }
    });
    const e = await payPrivatelyFromCompanyVault(d, order({}, { amount: '500' })).catch((x) => x);
    /* RED WHEN: a refused payment is recorded, waited on as though it may still land, or kept on its way. */
    expect(e).toBeInstanceOf(PaymentRefusedOnChain);
    expect([await t.notesNow(), t.kept.size]).toEqual([[NOTE], 0]);
    /* The page stopped watching first; the note has since left by a step nobody journalled. */
    const u = await setUp();
    await payPrivatelyFromCompanyVault(
      u.doors({
        payout: async () => {
          throw new Error('the connection dropped');
        }
      }),
      order({}, { amount: '500' })
    ).catch(() => undefined);
    ownOnChain.set('O', { of: 'refused', transactionHash: 'af'.repeat(32) });
    /* RED WHEN: a payment whose own transaction the chain refused is recorded as paid on its note leaving. */
    expect(
      await settlePaymentInFlight(u.doors({}, [view({ heldByCommittee: true, started: true, notes: [] })]), VAULT)
    ).toEqual({ state: 'never-landed' });
    expect([await u.notesNow(), u.kept.size]).toEqual([[NOTE], 0]);
  });

  it('TWO PAYMENTS FROM ONE NOTE FOR ONE AMOUNT: THE ONE WHOSE OWN TRANSACTION THE CHAIN DOES NOT HOLD IS NEVER NAMED AS LANDED, AND THE RECORD FOLLOWS THE ONE THAT DID', async () => {
    /* The other payment landed and made exactly this payment's change coin, so what the vault holds cannot say whose it was. */
    const t = await setUp();
    const holdsIt: (number | null)[] = [];
    const proving = paymentsProving({
      onThisDevice: false,
      chosen: async () => ({ prover: 'own', at: 'https://prover.acme.example' }),
      network: 'preprod',
      answers: async () => null,
      ask: async () => false,
      heldByAService: (notSentHere) => holdsIt.push(notSentHere),
      signal: new AbortController().signal
    });
    const doors = t.doors({
      payout: async () => {
        paymentEvents.set('a1'.repeat(32), await eventsOfAPayment('a1'.repeat(32), CHANGE));
        ownOnChain.set('O', { of: 'landed', transactionHash: 'b1'.repeat(32) });
      }
    });
    const done = await payPrivatelyFromCompanyVault({ ...doors, proving }, order());
    /* RED WHEN: a payment found by the coin it left is said to be this person's, whose own transaction is another. */
    expect([done.seenAs, done.transactionHash]).toEqual(['by-what-it-left', '']);
    /* RED WHEN: that coin says the service holds nothing, though the account does not show this person paid. */
    expect(holdsIt).toEqual([1, 0]);
    /* RED WHEN: the note the chain nullified stays in the record, or its change is recorded under any transaction but the one that made it. */
    expect(await t.notesNow()).toEqual([{ ...CHANGE, createdIn: 'a1'.repeat(32) }]);
  });

  it('A PAYMENT WHOSE CHANGE NO TRANSACTION MADE IS NOT RECORDED, AND ONE WHOSE TRANSACTION PAYS NOBODY SAYS AT ONCE IT IS NOT AS BUILT', async () => {
    /* RED WHEN: a payment is recorded with no transaction that made its change, or with one that pays nobody; or the wait
     * reads a transaction that is there and not as built as "not yet". */
    const noChange = await setUp();
    const e1 = await payPrivatelyFromCompanyVault(
      noChange.doors({
        payout: async () => {
          paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, null));
        }
      }),
      order()
    ).catch((x) => x);
    expect(e1).toBeInstanceOf(PaymentNotYetSeen);
    expect(await noChange.notesNow()).toEqual([NOTE]);
    const nobody = await setUp();
    const e2 = await payPrivatelyFromCompanyVault(
      nobody.doors({
        payout: async () => {
          paymentEvents.set(
            PAID_IN,
            (await eventsOfAPayment(PAID_IN, CHANGE)).filter((ev) => ev.details.commitment !== 'f0'.repeat(32))
          );
        }
      }),
      order()
    ).catch((x) => x);
    expect(e2).toBeInstanceOf(PaymentNotAsBuilt);
    expect(e2.message).toMatch(/paid nobody/);
    expect(await nobody.notesNow()).toEqual([NOTE]);
  });

  it("THE CONFIRMATION READS ONLY THIS TRANSACTION'S OWN EVENTS, AND NONE IS NOT AN ANSWER", async () => {
    /* RED WHEN: events of another transaction are accepted among these, or an empty answer is read as landed. */
    const own = await eventsOfAPayment(PAID_IN, CHANGE);
    const change = { ...CHANGE, value: '300' };
    await expect(confirmPayment({ vault: VAULT, transactionHash: PAID_IN, change, events: own })).resolves.toEqual({
      state: 'landed',
      createdIn: PAID_IN
    });
    const mixed = [...own.slice(0, 2), { ...own[2]!, transactionHash: 'a1'.repeat(32) }];
    await expect(confirmPayment({ vault: VAULT, transactionHash: PAID_IN, change, events: mixed })).resolves.toEqual({
      state: 'not-as-built',
      why: expect.stringMatching(/not all its own/)
    });
    await expect(confirmPayment({ vault: VAULT, transactionHash: PAID_IN, change: null, events: [] })).resolves.toEqual(
      { state: 'not-yet' }
    );
    /* The change must be this vault's: the same output for another contract is not it. */
    await expect(
      confirmPayment({ vault: 'ee'.repeat(32), transactionHash: PAID_IN, change, events: own })
    ).resolves.toMatchObject({ state: 'not-as-built' });
  });

  it('A MERGE IS CONFIRMED ONLY BY ITS OWN EVENTS KEEPING ONE COIN FOR THIS VAULT AND PAYING NOBODY', async () => {
    const kept = { nonce: 'e7'.repeat(32), token: TOKEN, value: 220n };
    const keptOut = {
      transactionHash: MERGED_IN,
      details: {
        tag: 'zswapOutput',
        commitment: await vaultNoteCommitment(kept, VAULT),
        contract: VAULT,
        mtIndex: '13'
      }
    };
    const keptWire = { ...kept, value: '220' };
    /* RED WHEN: a merge's own events, which pay nobody, are refused as a payment that paid nobody. */
    await expect(
      confirmPayment({ vault: VAULT, transactionHash: MERGED_IN, change: keptWire, events: [keptOut], merge: true })
    ).resolves.toEqual({ state: 'landed', createdIn: MERGED_IN });
    /* RED WHEN: a transaction under a merge's name that pays a person is accepted as the merge. */
    const toAPerson = {
      transactionHash: MERGED_IN,
      details: { tag: 'zswapOutput', commitment: 'f0'.repeat(32), mtIndex: '11' }
    };
    await expect(
      confirmPayment({
        vault: VAULT,
        transactionHash: MERGED_IN,
        change: keptWire,
        events: [toAPerson, keptOut],
        merge: true
      })
    ).resolves.toEqual({ state: 'not-as-built', why: expect.stringMatching(/pays somebody/) });
    /* RED WHEN: a merge with no coin named is taken as landed on any events at all. */
    await expect(
      confirmPayment({ vault: VAULT, transactionHash: MERGED_IN, change: null, events: [keptOut], merge: true })
    ).resolves.toEqual({ state: 'not-as-built', why: expect.stringMatching(/keeps one coin/) });
    /* And the same events are not a payment: one that pays nobody is refused as one. */
    await expect(
      confirmPayment({ vault: VAULT, transactionHash: MERGED_IN, change: keptWire, events: [keptOut] })
    ).resolves.toEqual({ state: 'not-as-built', why: expect.stringMatching(/paid nobody/) });
  });

  it('A PERSON THE ACCOUNT ALREADY RECORDS PAID, OR A WINDOW THAT IS NOT OPEN, IS REFUSED BEFORE THE POOL IS OPENED', async () => {
    /* RED WHEN: either early refusal is removed - the log then carries 'choose' and a journal line is written. */
    const paid = await setUp();
    await expect(payPrivatelyFromCompanyVault(paid.doors(), order({}, { paid: true }))).rejects.toThrow(
      /already records this person paid/
    );
    const early = await setUp();
    await expect(payPrivatelyFromCompanyVault(early.doors(), order({ opensAt: '1800000001' }))).rejects.toThrow(
      /not open now/
    );
    const late = await setUp();
    await expect(payPrivatelyFromCompanyVault(late.doors(), order({ closesAt: '1800000000' }))).rejects.toThrow(
      /not open now/
    );
    for (const t of [paid, early, late]) {
      expect(t.log).toEqual([]);
      expect(await t.journal()).toEqual([]);
    }
  });

  it("A PRIVATE PAYMENT OUT OF A VAULT WHOSE COMMITTEE DIFFERS FROM THE ACCOUNT'S GOES AHEAD WHILE THE VAULT IS PINNED TO THE ACCOUNT", async () => {
    const t = await setUp();
    /* Started and pinned to the company's account, and held by other keys than the account is, as the chain shows both. */
    const otherKeys = view({ heldByCommittee: false, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
    const done = await payPrivatelyFromCompanyVault(t.doors(landsWhenSent(), [otherKeys]), order());
    /* RED WHEN: a payment out reads who holds the vault - a committee change the service leaves half done would then stop every payment. */
    expect(done.spent).toBe(NOTE.nonce);
    expect(t.log).toContain('build payout spending 01 with 1 event(s) at B1');
  });

  it('A VAULT NOT STARTED IS NOT OPENED HERE, AND NOTHING IS WRITTEN OR PROVED; ONE HELD BY OTHER KEYS THAN THE ACCOUNT PAYS', async () => {
    /*
     * The committee holds the vault and its first secret is not set, as this device read it.
     * RED WHEN: the fundable answer's check is removed or moved below the journal line - the pool is then opened, a note chosen and a line written for a payment that could never be sent.
     */
    const t = await setUp();
    const notStarted = view({ heldByCommittee: true, started: false, notes: [`h${NOTE.nonce.slice(1)}`] });
    /* RED WHEN: the check moves below opening the pool - this door's records are then read at all. */
    const unopened = {
      ...t.doors({}, [notStarted]),
      records: () => {
        throw new Error('the pool was opened');
      }
    };
    const e = await payPrivatelyFromCompanyVault(unopened, order()).catch((x) => x);
    expect(e.message).toMatch(/^No payment can be made out of this vault yet/);
    expect(e.message).toMatch(/this vault has not been started/);
    expect(e.message).toMatch(/Nothing was sent\./);
    expect(t.log).toEqual([]);
    expect(await t.journal()).toEqual([]);
    /*
     * The company's account held by other keys than the vault, as the signer's own wallet reads it. RED WHEN: who
     * holds the vault is compared with who holds the account - the payment is then refused.
     */
    const held = view({ heldByCommittee: true, started: true, notes: [`h${NOTE.nonce.slice(1)}`] });
    const temporary = async (v: string) => ({
      ...(await walletReadsTheVault.onChain(v)),
      holders: {
        ...(await walletReadsTheVault.onChain(v)).holders,
        committee: [{ tag: 'schnorr', value: walletKey(0x77) }]
      }
    });
    const other = await payPrivatelyFromCompanyVault(
      { ...t.doors(landsWhenSent(), [held]), onChain: temporary },
      order()
    );
    expect(other.spent).toBe(NOTE.nonce);
  });

  it('A NOTE THAT DOES NOT NAME ITS TRANSACTION IS NOT SPENT, AND NOTHING IS WRITTEN OR SENT', async () => {
    /* RED WHEN: the `createdIn` check is removed - the events are then read for `undefined` and a line is journalled. */
    const { createdIn: _none, ...unnamed } = NOTE;
    const t = await setUp(unnamed);
    await expect(payPrivatelyFromCompanyVault(t.doors(), order())).rejects.toThrow(
      /does not record which transaction created it/
    );
    expect(t.log).toEqual(['read the block here', 'choose']);
    expect(await t.journal()).toEqual([]);
  });

  it('A NOTE THE CHAIN NO LONGER HOLDS IS NOT SPENT AGAIN: A PAYMENT FROM IT LANDED THAT THE RECORD DOES NOT SHOW', async () => {
    /* RED WHEN: the chosen note is not checked against what the chain holds - a line is journalled and a payment built. */
    const t = await setUp(NOTE, [`h${'cc'.repeat(32).slice(1)}`]);
    await expect(payPrivatelyFromCompanyVault(t.doors(landsWhenSent()), order())).rejects.toThrow(
      /a step that spent it has landed that this record does not show/
    );
    expect(t.log).toEqual(['read the block here', 'choose']);
    expect(await t.journal()).toEqual([]);
  });

  it('A PAYMENT THE BUILD REFUSES, AS ONE SHORT OF ITS APPROVALS IS, WRITES NO LINE IN THE JOURNAL AND SENDS NOTHING', async () => {
    const t = await setUp();
    const b = t.doors(landsWhenSent());
    b.builder.payout = async () => {
      throw new Error('not enough approvals yet');
    };
    await expect(payPrivatelyFromCompanyVault(b, order())).rejects.toThrow(/not enough approvals yet/u);
    /* RED WHEN: the journal line is written before the build, so it names a payment that was never sent. */
    expect(await t.journal()).toEqual([]);
    expect(t.log.filter((l) => l.startsWith('sent'))).toEqual([]);
    expect(await t.notesNow()).toEqual([NOTE]);
  });

  it('A PAYMENT BUILT OVER ANOTHER NOTE THAN THE ONE CHOSEN WRITES NO LINE IN THE JOURNAL AND IS NOT SENT', async () => {
    const t = await setUp();
    const b = t.doors(landsWhenSent());
    const build = b.builder.payout;
    b.builder.payout = async (i) => ({ ...(await build(i)), spent: '09'.repeat(32) });
    await expect(payPrivatelyFromCompanyVault(b, order())).rejects.toThrow(/spends a different note/u);
    /* RED WHEN: the journal line is written before the built payment is checked against the note chosen. */
    expect(await t.journal()).toEqual([]);
    expect(t.log.filter((l) => l.startsWith('sent'))).toEqual([]);
  });

  it('A PAYMENT WHOSE OWN TRANSACTION THE CHAIN HAS NOT SHOWN LEAVES THE POOL AS IT WAS, AND SAYS THE MONEY MAY HAVE MOVED', async () => {
    /* RED WHEN: the wait is removed or accepts anything - the pool then loses the note the chain still holds. */
    const t = await setUp();
    const e = await payPrivatelyFromCompanyVault(t.doors(), order()).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(e.message).toMatch(/sends this same payment, never a second one/);
    expect(await t.notesNow()).toEqual([NOTE]);
    expect(await t.journal()).toHaveLength(1);
  });

  it('A SEND THE SERVICE REFUSED CHANGES NOTHING AND SAYS SO; A SEND THAT MAY HAVE LANDED SAYS THE MONEY MAY HAVE MOVED', async () => {
    /* RED WHEN: a failure the service did not mark as nothing sent is passed through as it came - a screen then says
     * the payment did not finish and offers the person again. */
    const t = await setUp();
    const refused = Object.assign(new Error('this is not a private payment. Nothing was sent.'), {
      nothingWasSent: true
    });
    await expect(
      payPrivatelyFromCompanyVault(
        t.doors({
          payout: async () => {
            throw refused;
          }
        }),
        order()
      )
    ).rejects.toThrow('this is not a private payment. Nothing was sent.');
    const lost = Object.assign(new Error('the node did not answer'), { nothingWasSent: false });
    const e = await payPrivatelyFromCompanyVault(
      t.doors({
        payout: async () => {
          throw lost;
        }
      }),
      order()
    ).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(e.message).toMatch(/the node did not answer/);
    expect(await t.notesNow()).toEqual([NOTE]);
  });

  it('A PAYMENT THE CHAIN NEVER SHOWS, OR A RECORD THAT CANNOT BE WRITTEN AFTER IT LANDED, SAYS THE MONEY MAY HAVE MOVED', async () => {
    /* RED WHEN: a failure after the send reaches the screen as an ordinary error. */
    const unnamed = await setUp();
    const e1 = await payPrivatelyFromCompanyVault(unnamed.doors({ payout: async () => undefined }), order()).catch(
      (x) => x
    );
    expect(e1).toBeInstanceOf(PaymentNotYetSeen);
    expect(e1.message).toMatch(/it may still land\. [\s\S]*sends this same payment, never a second one/);
    expect(await unnamed.notesNow()).toEqual([NOTE]);
    const unwritable = await setUp();
    const b = unwritable.doors(landsWhenSent());
    b.builder.afterPayment = async () => {
      throw new Error('the pool refused the write');
    };
    const e2 = await payPrivatelyFromCompanyVault(b, order()).catch((x) => x);
    /* A part of this page that stops answering after the send is not a payment that did not happen. */
    const stopped = await setUp();
    const c = stopped.doors(landsWhenSent());
    c.builder.confirmPayment = async () => {
      throw new Error('the part of this page that builds vault transactions stopped');
    };
    const e3 = await payPrivatelyFromCompanyVault(c, order()).catch((x) => x);
    expect(e3).toBeInstanceOf(PaymentNotYetSeen);
    expect(e3.message).toMatch(/stopped/);
    /* RED WHEN: a write that fails after the payment was confirmed is reported as a payment not seen. */
    expect(e2).toBeInstanceOf(PaymentLandedUnrecorded);
    expect(e2.message).toMatch(/the pool refused the write/);
    expect(e2.message).toMatch(/The person is paid/);
  });

  it('A PAYMENT SENT IS STILL CONFIRMED WHEN ONE CHECK OF IT FAILS, AND A PAYMENT NOT YET SEEN NEVER SAYS TRY AGAIN', async () => {
    /* RED WHEN: a failed check of the payment's events ends the wait - a payment that landed is reported as not seen. */
    const once = await setUp();
    const d = once.doors(landsWhenSent());
    const confirm = d.builder.confirmPayment;
    let failed = 0;
    d.builder.confirmPayment = async (input) => {
      if (failed === 0) {
        failed += 1;
        throw new VaultAskFailed(
          'confirm-payment',
          'stopped',
          'the part of this page that builds and proves vault transactions stopped before it answered. Try again; if it happens again, reload the page.'
        );
      }
      return confirm(input);
    };
    const done = await payPrivatelyFromCompanyVault(d, order());
    expect(failed).toBe(1);
    expect(await once.notesNow()).toEqual([{ ...CHANGE, createdIn: PAID_IN }]);
    expect(done.spent).toBe(NOTE.nonce);
    /* RED WHEN: the worker's own sentence is put inside the notice - a notice whose job is to stop a second payment tells the person to try again. */
    const never = await setUp();
    const n = never.doors(landsWhenSent());
    n.builder.confirmPayment = async () => {
      throw new VaultAskFailed(
        'confirm-payment',
        'took-too-long',
        'the part of this page that builds and proves vault transactions said nothing for 10 minutes, so this page stopped it. Try again with this page open in front and other heavy work closed.'
      );
    };
    const e = await payPrivatelyFromCompanyVault(n, order()).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentNotYetSeen);
    expect(e.message).toMatch(/took-too-long/);
    expect(e.message).not.toMatch(/try again/i);
    expect(await never.notesNow()).toEqual([NOTE]);
    /* RED WHEN: a refusal the worker answered with is not named in the notice - the person cannot tell which check could not be made. */
    const refusing = await setUp();
    const r = refusing.doors(landsWhenSent());
    r.builder.confirmPayment = async () => {
      throw new VaultAskFailed('confirm-payment', 'answered', 'the indexer could not be read. Try again.', {
        name: 'NoteIndexUnreadable'
      });
    };
    const refused = await payPrivatelyFromCompanyVault(r, order()).catch((x) => x);
    expect(refused).toBeInstanceOf(PaymentNotYetSeen);
    expect(refused.message).toMatch(/answered, NoteIndexUnreadable/);
    expect(refused.message).not.toMatch(/try again/i);
  });

  it('A MERGE IS WRITTEN DOWN AS A MERGE ONCE IT IS BUILT AND BEFORE IT IS SENT, SPENDS EXACTLY THE NOTES NAMED, AND THE POOL KEEPS ONE NOTE WORTH THEM UNDER ITS OWN TRANSACTION', async () => {
    const t = await twoNotes();
    const b = t.doors(mergeLandsWhenSent());
    let journalledAtBuild = -1;
    let journalledWhenSent = -1;
    let keptWhileSending: PaymentInFlight | null = null;
    const build = b.builder.mergeNotes;
    b.builder.mergeNotes = async (i) => {
      journalledAtBuild = (await t.journal()).length;
      return build(i);
    };
    const send = b.service.merge;
    b.service.merge = async (v, tx) => {
      journalledWhenSent = (await t.journal()).length;
      keptWhileSending = await b.inFlight.get(v);
      return send(v, tx);
    };
    const done = await mergeNotesInCompanyVault(b, { vault: VAULT, notes: [wireNote(A), wireNote(B)] });
    /* RED WHEN: the journal line moves below the send or above the build, or the merge is not kept on this device before it is sent. */
    expect([journalledAtBuild, journalledWhenSent]).toEqual([0, 1]);
    expect(keptWhileSending).toMatchObject({
      spent: { nonce: A.nonce },
      further: [{ nonce: B.nonce }],
      amount: '0',
      change: { ...wireNote(MERGED) },
      merge: true
    });
    /* RED WHEN: a note is chosen again rather than the ones named, any fact is read anywhere but here, or the pool is
     * advanced before the merge's own events are read. */
    expect(t.log).toEqual([
      'read events of 0e here',
      'read events of 0f here',
      'read the block here',
      'build merge spending 02+03 with 1+1 event(s) at B1',
      expect.stringMatching(/^found [0-9a-f]{4} in dc$/u)
    ]);
    expect(done).toEqual({
      transactionHash: MERGED_IN,
      spent: [A.nonce, B.nonce],
      kept: wireNote(MERGED),
      seenAs: 'its-own-transaction'
    });
    /* RED WHEN: the merged note is recorded under anything but the merge's own transaction - the next payment could not read its place. */
    expect(await t.notesNow()).toEqual([{ ...MERGED, createdIn: MERGED_IN }]);
    const lines = await t.journal();
    expect(lines).toEqual([
      expect.objectContaining({
        spent: { nonce: A.nonce, token: TOKEN, value: 120n },
        further: [{ nonce: B.nonce, token: TOKEN, value: 100n }],
        step: 'merge',
        amount: 0n
      })
    ]);
    /* RED WHEN: a merge that landed is left kept on this device, so every later step from this browser waits on it. */
    expect(t.kept.size).toBe(0);
  });

  it('A MERGE REFUSES NOTES THE RECORD DOES NOT HOLD AS NAMED, FEWER THAN TWO OR MORE THAN FOUR, ONE NAMED TWICE, OR TWO TOKENS: NOTHING IS WRITTEN, BUILT OR SENT', async () => {
    const OTHER = { nonce: '04'.repeat(32), token: 'cd'.repeat(32), value: 50n, createdIn: '0d'.repeat(32) };
    const t = await setUp([B, A, OTHER], [`h${A.nonce.slice(1)}`, `h${B.nonce.slice(1)}`, `h${OTHER.nonce.slice(1)}`]);
    const b = t.doors(mergeLandsWhenSent());
    for (const [why, notes, refusal] of [
      [
        'a note the record does not hold',
        [wireNote(A), wireNote({ ...B, nonce: '09'.repeat(32) })],
        /does not hold as named/
      ],
      ['a note named at another value', [wireNote(A), wireNote({ ...B, value: 99n })], /does not hold as named/],
      ['one note', [wireNote(A)], /two to 4 notes/],
      ['five notes', [A, B, A, B, A].map(wireNote), /two to 4 notes/],
      ['one note twice', [wireNote(A), wireNote(A)], /names one note twice/],
      ['two tokens', [wireNote(A), wireNote(OTHER)], /notes of one token/]
    ] as const) {
      /* RED WHEN: any of these reaches the journal, the builder or the service. */
      await expect(mergeNotesInCompanyVault(b, { vault: VAULT, notes }), why).rejects.toThrow(refusal);
    }
    expect(t.log.filter((l) => l.startsWith('build') || l.startsWith('sent'))).toEqual([]);
    expect(await t.journal()).toEqual([]);
  });

  it('A MERGE WHOSE TRANSACTION PAYS SOMEBODY IS NOT A MERGE: NOTHING IS RECORDED FROM IT', async () => {
    const t = await twoNotes();
    const e = await mergeNotesInCompanyVault(t.doors(mergeLandsWhenSent(true)), {
      vault: VAULT,
      notes: [wireNote(A), wireNote(B)]
    }).catch((x) => x);
    /* RED WHEN: a transaction under the merge's name that pays a person is judged as the merge - money out read as money kept. */
    expect(e).toBeInstanceOf(MergeNotAsBuilt);
    expect(messageOf(e)).toMatch(/pays somebody, and a merge pays nobody/);
    expect(await t.notesNow()).toEqual([B, A]);
  });

  it('A MERGE SENT WITHOUT A NAME, ON A PAGE THAT STOPPED WATCHING, IS RECORDED BY THE NEXT STEP ONCE ITS COIN IS ON THE CHAIN', async () => {
    const t = await twoNotes();
    const lost = t.doors({
      merge: async () => {
        throw new Error('the connection dropped');
      }
    });
    const e = await mergeNotesInCompanyVault(lost, { vault: VAULT, notes: [wireNote(A), wireNote(B)] }).catch((x) => x);
    /* RED WHEN: a merge that may have been sent is reported as one that was not, or worded as a person's payment. */
    expect(e).toBeInstanceOf(MergeNotYetSeen);
    expect(messageOf(e)).not.toMatch(/pay this person/);
    expect(t.kept.size).toBe(1);
    /* It landed after all: its coin is on the chain, under its own transaction. */
    paymentEvents.set(MERGED_IN, await eventsOfAMerge(MERGED_IN));
    const real = t.doors().builder;
    const { held } = await real.commitments({ vault: VAULT, coin: wireNote(MERGED) });
    const shows = view({ heldByCommittee: true, started: true, notes: [held] });
    const d = { ...t.doors({}, [shows]), builder: { ...t.doors().builder, commitments: real.commitments } };
    /* RED WHEN: a merge kept on this device is not settled as one - its two notes stay in the record after the chain spent them. */
    expect(await settlePaymentInFlight(d, VAULT)).toEqual({ state: 'recorded', createdIn: MERGED_IN });
    expect(await t.notesNow()).toEqual([{ ...MERGED, createdIn: MERGED_IN }]);
  });

  it('A MERGE BUILT OVER OTHER NOTES THAN THE ONES NAMED IS NOT SENT', async () => {
    const t = await twoNotes();
    const b = t.doors(mergeLandsWhenSent());
    const build = b.builder.mergeNotes;
    for (const spent of [[B.nonce, A.nonce], [A.nonce, '09'.repeat(32)], [A.nonce]]) {
      b.builder.mergeNotes = async (i) => ({ ...(await build(i)), spent });
      /* RED WHEN: the page sends whatever the worker built, without checking it spends exactly the notes named, in order. */
      await expect(mergeNotesInCompanyVault(b, { vault: VAULT, notes: [wireNote(A), wireNote(B)] })).rejects.toThrow(
        /spends other notes than the ones named/
      );
    }
    expect(t.log.filter((l) => l.startsWith('sent'))).toEqual([]);
    expect(t.kept.size).toBe(0);
    /* RED WHEN: a line is written in the journal before the built merge is checked, so it names a merge never sent. */
    expect(await t.journal()).toEqual([]);
  });

  it("A MERGE THAT FAILS AFTER IT WAS SENT SAYS IT MAY HAVE LANDED, IN A MERGE'S WORDS", async () => {
    const t = await twoNotes();
    const b = t.doors({ merge: async () => undefined });
    const commitments = b.builder.commitments;
    let sent = false;
    b.service.merge = async () => {
      sent = true;
    };
    b.builder.commitments = async (i) => {
      if (sent) throw new Error('the worker stopped');
      return commitments(i);
    };
    const e = await mergeNotesInCompanyVault(b, { vault: VAULT, notes: [wireNote(A), wireNote(B)] }).catch((x) => x);
    /* RED WHEN: a failure after the send is reported with a payment's words, or as anything but a merge that may have landed. */
    expect(e).toBeInstanceOf(MergeNotYetSeen);
    expect(messageOf(e)).toMatch(/the worker stopped/);
    expect(messageOf(e)).not.toMatch(/pay this person/);
  });

  it("A PAYMENT GIVEN THE PLAN'S NOTES SPENDS EXACTLY THOSE AND CHOOSES NONE, AND REFUSES ONE THE RECORD DOES NOT HOLD AS NAMED", async () => {
    const t = await twoNotes();
    const change = { nonce: 'cc'.repeat(32), token: TOKEN, value: 20n };
    /* B alone does not cover 200; the plan named A and B. RED WHEN: the payment chooses its notes again. */
    const done = await payPrivatelyFromCompanyVault(t.doors(landsWhenSent(change)), {
      ...order(),
      notes: [wireNote(A), wireNote(B)]
    });
    expect(done.spent).toBe(A.nonce);
    expect(t.log.includes('choose')).toBe(false);
    expect(t.log).toContain('build payout spending 02+03 with 1+1 event(s) at B1');
    const u = await twoNotes();
    await expect(
      payPrivatelyFromCompanyVault(u.doors(landsWhenSent(change)), {
        ...order(),
        notes: [wireNote({ ...A, value: 121n }), wireNote(B)]
      })
    ).rejects.toThrow(/does not hold as named/);
    expect(u.log.filter((l) => l.startsWith('build') || l === 'choose')).toEqual([]);
    expect(await u.journal()).toEqual([]);
  });
});
