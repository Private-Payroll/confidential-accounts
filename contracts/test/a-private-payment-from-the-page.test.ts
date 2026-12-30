/**
 * One person paid privately out of a company's vault from a signer's device, through the routes the page calls, on the
 * ledger's own state machine; then the account, vault, pool and payee's coin read back. Stand-ins are named where used.
 */
import { randomBytes } from 'node:crypto';

import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { fromHex } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import { SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { refusalForPayout } from 'vaults-core/wiring/payout-submission.js';
import { PersonPaidAlready } from 'vaults-web-shared/line-paid-here.js';
import { NO_COINS_COMPARED } from 'vaults-web-shared/vault-operation.test-support.js';
import {
  mergeNotesInCompanyVault,
  payPrivatelyFromCompanyVault
} from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { type PaymentInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { depositIntoCompanyVault } from 'vaults-web-shared/vault-private-deposit.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { readsUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  accountCircuits,
  accountLedgerOf,
  anAdminsSeat,
  aVaultPayingThroughThePage,
  calledAt,
  hex,
  inFlightInMemory,
  isOutput,
  LABEL,
  paymentsInFlight,
  type ThisTest,
  TOKEN,
  vaultLedgerOf
} from './a-vault-paying-through-the-page.test-support.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a private payment was not made out of a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

/* A device that cannot read whether a person is paid. */
const neverRead = async (): Promise<never> => {
  throw new Error('the account was not read');
};

describe.skipIf(!KEYS_ON_DISK)(
  "A PRIVATE PAYMENT OUT OF A COMPANY VAULT, FROM THE SIGNER'S DEVICE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const page = aVaultPayingThroughThePage();
    const {
      builder,
      service,
      handOver,
      records,
      walletReads,
      signers,
      wallet,
      aFundedVault,
      theSecretReadBack,
      anApprovedRun,
      pacing
    } = page;
    let chain: ThisTest['chain'];
    let company: ThisTest['company'];
    let me: ThisTest['me'];
    let founder: ThisTest['founder'];
    let signing: ThisTest['signing'];
    let wrapping: ThisTest['wrapping'];
    let sent: ThisTest['sent'];
    let arrivals: ThisTest['arrivals'];
    beforeEach(() => {
      ({ chain, company, me, founder, signing, wrapping, sent, arrivals } = page.thisTest());
    });

    it('ONE PERSON IS PAID: THE ACCOUNT RECORDS IT, THE VAULT SPENDS ITS NOTE AND KEEPS THE CHANGE, THE POOL SAYS SO, AND THE PAYEE HOLDS A COIN', async () => {
      const { vault, note } = await aFundedVault();
      /* The deploy, the five calls of the vault's start and the deposit, seven in all, every one applied; no hand-over of either contract.
       * RED WHEN: a step of the start is skipped or sent twice, the raiser approves its own raise again, or a hand-over is sent. */
      expect(chain.applied.map((a) => a.ok)).toEqual(Array(7).fill(true));
      const run = await anApprovedRun(vault, 250n);
      expect(accountLedgerOf(chain.held(company)).proposals.member(fromHex(run.id))).toBe(true);
      const order = run.order();
      expect(order.payments.map((p) => p.paid)).toEqual([false]);
      const before = chain.applied.length;
      const done = await payPrivatelyFromCompanyVault(
        {
          ...pacing,
          handOver,
          service,
          me,
          myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
          signers,
          records,
          account: readAccountAddress(company)!,
          onChain: walletReads,
          builder: builder(),
          inFlight: paymentsInFlight(),
          seatHere: anAdminsSeat
        },
        { order, payment: order.payments[0]! }
      );

      /* ---- the chain applied exactly one more transaction ---- */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('payout');
      /* ---- the account records this person paid, against the run its signers approved ---- */
      const account = accountLedgerOf(chain.held(company));
      expect(account.movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))).toBe(true);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      /* ---- the vault: the spent note is gone and the change is held, by the vault's own commitments ---- */
      const held = async (n: { nonce: string; token: string; value: bigint }) =>
        (await builder().commitments({ vault, coin: { nonce: n.nonce, token: n.token, value: n.value.toString() } }))
          .held;
      const notesNow = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));
      expect(done.change).not.toBeNull();
      expect(notesNow).toEqual([await held({ ...done.change!, value: BigInt(done.change!.value) })]);
      expect(notesNow).not.toContain(await held(note));
      expect(vaultLedgerOf(chain.held(vault)).payments).toBe(1n);
      /* ---- the pool: the note gone, the change of 750 recorded with the transaction that made it ---- */
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes).toEqual([
        { nonce: done.change!.nonce, token: TOKEN, value: 750n, createdIn: chain.applied.at(-1)!.name }
      ]);
      expect(done.transactionHash).toBe(chain.applied.at(-1)!.name);
      /* ---- the journal wrote the payment down ---- */
      const journal = await new PaymentJournalInStore(
        records('payment-journal'),
        vault,
        { id: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).open();
      expect(journal.attempts).toEqual([
        expect.objectContaining({ spent: { nonce: note.nonce, token: TOKEN, value: 1_000n }, amount: 250n })
      ]);
      /* ---- the payee: one output that is not a contract's, of 250 in this token, and their own keys can read it ---- */
      const payTx = chain.events.get(chain.applied.at(-1)!.name)!;
      const toPeople = payTx.filter((e) => isOutput(e.content) && e.content.contract === undefined);
      expect(toPeople).toHaveLength(1);
      /* RED WHEN: the payment is encrypted to any key but the payee's own - their wallet would then never see it. */
      const paidWith = chain.applied.at(-1)!.tx;
      const offers = [
        paidWith.guaranteedOffer,
        ...(paidWith.fallibleOffer ? [...paidWith.fallibleOffer.values()] : [])
      ].filter((o) => o !== undefined);
      const found = (sk: L.ZswapSecretKeys) =>
        offers.flatMap((o) =>
          [...new L.ZswapLocalState().applyWithChanges(sk, o).changes].flatMap((c) =>
            [...c.receivedCoins].map((r) => [String(r.type), r.value])
          )
        );
      expect(found(run.payeeKeys)).toEqual([[TOKEN, 250n]]);
      expect(found(L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32))))).toEqual([]);
      /* ---- nothing the service received carried a key this device keeps ---- */
      for (const secret of [hex(me.companyKey), wrapping.secret, signing.secret, hex(founder.secretKey)]) {
        expect(sent.some((b) => b.includes(secret))).toBe(false);
      }
    });

    it('ONE PERSON PAID THE WHOLE NOTE: THE PAYMENT KEEPS NO CHANGE, IS KEPT ON THIS DEVICE BY ITS OWN TRANSACTION BEFORE IT IS SENT, AND IS RECORDED ONLY WHEN THE CHAIN SHOWS THAT TRANSACTION', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 1_000n);
      const order = run.order();
      const real = builder();
      /* What the vault worker reads of the payout the page sends, and every answer it gives about that payout on the chain. */
      const reads: Awaited<ReturnType<NonNullable<typeof real.readTransaction>>>[] = [];
      const looks: string[] = [];
      const watched = {
        ...real,
        readTransaction: async (i: { transaction: string; finish?: true }) => {
          const r = await real.readTransaction!(i);
          reads.push(r);
          return r;
        },
        vaultCallOnChain: async (i: Parameters<NonNullable<typeof real.vaultCallOnChain>>[0]) => {
          const seen = await real.vaultCallOnChain!(i);
          looks.push(seen.of);
          return seen;
        }
      };
      const inFlight = paymentsInFlight();
      const keptAtTheSend: (PaymentInFlight | null)[] = [];
      const before = chain.applied.length;
      const done = await payPrivatelyFromCompanyVault(
        {
          ...pacing,
          me,
          myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
          signers,
          records,
          account: readAccountAddress(company)!,
          onChain: walletReads,
          builder: watched,
          inFlight,
          seatHere: anAdminsSeat,
          service,
          handOver: {
            ...handOver,
            toChain: async (tx, call) => {
              keptAtTheSend.push(await inFlight.get(vault));
              await handOver.toChain(tx, call);
            }
          }
        },
        { order, payment: order.payments[0]! }
      );

      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(done.change).toBeNull();
      /* RED WHEN: the payout the page builds cannot be read for its identifiers, its time to live or its one call to this vault's payout. */
      expect(reads).toHaveLength(1);
      const read = reads[0]!;
      expect(read).not.toBeNull();
      expect(read!.identifiers.length).toBeGreaterThan(0);
      expect(typeof read!.timeToLive).toBe('number');
      expect(
        read!.calls.filter((c) => c.address === vault.toLowerCase().replace(/^0x/u, '') && c.entryPoint === 'payout')
      ).toHaveLength(1);
      /* RED WHEN: the record kept before the send does not name the payment's own transaction. */
      expect(keptAtTheSend).toHaveLength(1);
      expect(keptAtTheSend[0]).toMatchObject({
        change: null,
        identifiers: read!.identifiers,
        timeToLive: read!.timeToLive
      });
      /* RED WHEN: the identifiers read before the send are not among those of the transaction the chain applied. */
      const onChain = (chain.applied.at(-1)!.tx.identifiers() as string[]).map((i) => String(i).toLowerCase());
      expect(read!.identifiers.every((i) => onChain.includes(String(i).toLowerCase()))).toBe(true);
      /* RED WHEN: the payment is recorded on anything but the chain showing its own transaction take effect. */
      expect(looks.at(-1)).toBe('landed');
      expect([done.seenAs, done.transactionHash]).toEqual(['its-own-transaction', chain.applied.at(-1)!.name]);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes).toEqual([]);
      expect([...vaultLedgerOf(chain.held(vault)).notes]).toHaveLength(0);
      expect(await inFlight.get(vault)).toBeNull();
    });

    it("TWO NOTES ARE MERGED FROM THE DEVICE: WRITTEN DOWN, PAID FOR AS THE VAULT'S OWN COINS, KEPT AS ONE, AND A PAYMENT NEITHER COVERED SPENDS IT WITH NO REBUILD", async () => {
      const { vault, note } = await aFundedVault();
      const doors = {
        ...pacing,
        handOver,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        account: readAccountAddress(company)!,
        onChain: walletReads,
        builder: builder(),
        inFlight: paymentsInFlight(),
        seatHere: anAdminsSeat
      };
      const second = await depositIntoCompanyVault(
        {
          ...NO_COINS_COMPARED,
          ...doors,
          builder: { ...doors.builder, ...readsUnproven },
          company: LABEL,
          pay: wallet,
          inFlight: inFlightInMemory()
        },
        vault,
        { token: TOKEN, value: 500n }
      );
      const poolOf = async () =>
        new SealedNotePool(records('pool'), { signerId: me.signerId, wrappingSecret: wrapping.secret }, signers).load(
          vault
        );
      const named = (await poolOf()).notes
        .map((n) => ({ nonce: n.nonce, token: n.token, value: n.value.toString() }))
        .sort((a, b) => Number(BigInt(b.value) - BigInt(a.value)));
      expect(named.map((n) => n.nonce)).toEqual([note.nonce, second.note.nonce]);
      const before = chain.applied.length;
      const merged = await mergeNotesInCompanyVault(doors, { vault, notes: named });

      /* ---- one transaction, applied, paid for as the vault moving its own coins ---- */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('merge');
      /* ---- the vault holds one note, worth both, and pays nobody: RED WHEN the merged coin is not the vault's or not the sum ---- */
      const held = async (n: { nonce: string; token: string; value: string }) =>
        (await builder().commitments({ vault, coin: n })).held;
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual([
        await held(merged.kept)
      ]);
      expect(merged.kept.value).toBe('1500');
      expect(
        chain.events
          .get(chain.applied.at(-1)!.name)!
          .filter((e) => isOutput(e.content) && e.content.contract === undefined)
      ).toEqual([]);
      /* ---- the pool: both notes gone, the merged one recorded under the merge's own transaction ---- */
      expect((await poolOf()).notes).toEqual([
        { nonce: merged.kept.nonce, token: TOKEN, value: 1_500n, createdIn: chain.applied.at(-1)!.name }
      ]);
      expect([merged.transactionHash, merged.seenAs]).toEqual([chain.applied.at(-1)!.name, 'its-own-transaction']);
      /* ---- the journal wrote the merge down as a merge, sending nothing out ---- */
      const journal = await new PaymentJournalInStore(
        records('payment-journal'),
        vault,
        { id: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).open();
      expect(journal.attempts.at(-1)).toEqual(
        expect.objectContaining({
          spent: { nonce: note.nonce, token: TOKEN, value: 1_000n },
          further: [{ nonce: second.note.nonce, token: TOKEN, value: 500n }],
          step: 'merge',
          amount: 0n
        })
      );

      /* ---- the merged note pays a person neither note could: read from the pool as advanced, nothing rebuilt ---- */
      const run = await anApprovedRun(vault, 1_200n);
      const order = run.order();
      const paid = await payPrivatelyFromCompanyVault(doors, {
        order,
        payment: order.payments[0]!,
        notes: [merged.kept]
      });
      expect(paid.spent).toBe(merged.kept.nonce);
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      expect((await poolOf()).notes.map((n) => n.value)).toEqual([300n]);
    });

    it('A MERGE WHOSE BUILD KEEPS A COIN WORTH LESS THAN THE NOTES IT SPENDS IS NOT SENT, AND THE VAULT AND ITS POOL ARE UNCHANGED', async () => {
      const { vault } = await aFundedVault();
      const doors = {
        ...pacing,
        handOver,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        account: readAccountAddress(company)!,
        onChain: walletReads,
        builder: builder(),
        inFlight: paymentsInFlight(),
        seatHere: anAdminsSeat
      };
      await depositIntoCompanyVault(
        { ...NO_COINS_COMPARED, ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
        vault,
        {
          token: TOKEN,
          value: 500n
        }
      );
      const poolOf = async () =>
        new SealedNotePool(records('pool'), { signerId: me.signerId, wrappingSecret: wrapping.secret }, signers).load(
          vault
        );
      const before = (await poolOf()).notes;
      const named = before
        .map((n) => ({ nonce: n.nonce, token: n.token, value: n.value.toString() }))
        .sort((a, b) => Number(BigInt(b.value) - BigInt(a.value)));
      /* The stand-in hands back a kept coin worth one less than the notes, which the real ledger never builds: the build's own check must refuse it. */
      const short = builder({
        createUnprovenCallTxFromInitialStates: async (
          ...args: Parameters<typeof contracts.createUnprovenCallTxFromInitialStates>
        ) => {
          const built = await contracts.createUnprovenCallTxFromInitialStates(...args);
          if (args[1]?.circuitId !== 'mergeNotes') return built;
          const next = built.private.nextZswapLocalState;
          const outputs = [...next.outputs].map((o) => {
            const c = o.coinInfo;
            return o.recipient.is_left
              ? o
              : {
                  recipient: o.recipient,
                  coinInfo: { nonce: c.nonce, type: c.type, value: BigInt(c.value) - 1n }
                };
          });
          return { ...built, private: { ...built.private, nextZswapLocalState: { outputs } } };
        }
      });
      const applied = chain.applied.length;
      const refused = await mergeNotesInCompanyVault({ ...doors, builder: short }, { vault, notes: named }).catch(
        (e: Error) => e
      );
      /* RED WHEN: a merge is sent though the coin it keeps is not worth every note it spends - the difference leaves the vault's record. */
      expect(refused).toBeInstanceOf(Error);
      expect(refused instanceof Error ? refused.message : refused).toMatch(
        /does not keep one coin worth every note it spends/u
      );
      expect(chain.applied.length).toBe(applied);
      expect((await poolOf()).notes).toEqual(before);
    });

    it("A PAYMENT NO ONE NOTE COVERS DRAWS ON TWO OF THE VAULT'S NOTES, AND THE SERVICE PAYS ITS FEE AS THE VAULT'S OWN COINS", async () => {
      const { vault } = await aFundedVault();
      const doors = {
        ...pacing,
        handOver,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        account: readAccountAddress(company)!,
        onChain: walletReads,
        builder: builder(),
        inFlight: paymentsInFlight(),
        seatHere: anAdminsSeat
      };
      await depositIntoCompanyVault(
        { ...NO_COINS_COMPARED, ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
        vault,
        {
          token: TOKEN,
          value: 500n
        }
      );
      const run = await anApprovedRun(vault, 1_200n);
      const order = run.order();
      const before = chain.applied.length;
      /* RED WHEN: the fee payer refuses a payment that spends two of the vault's coins, which the contract and the planner allow. */
      await payPrivatelyFromCompanyVault(doors, { order, payment: order.payments[0]! });
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('payout');
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes.map((n) => n.value)).toEqual([300n]);
    });

    it('THE SAME PERSON IS NOT OFFERED TWICE, AND A SECOND PAYMENT BUILT ANYWAY IS REFUSED BY THE ACCOUNT', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 100n);
      const doors = {
        ...pacing,
        handOver,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        account: readAccountAddress(company)!,
        onChain: walletReads,
        builder: builder(),
        inFlight: paymentsInFlight(),
        seatHere: anAdminsSeat
      };
      const first = run.order();
      await payPrivatelyFromCompanyVault(doors, { order: first, payment: first.payments[0]! });
      /* RED WHEN: `paid` is not read back from the account - the device would be offered the person again. */
      const again = run.order();
      await expect(payPrivatelyFromCompanyVault(doors, { order: again, payment: again.payments[0]! })).rejects.toThrow(
        /already records this person paid/
      );
      /* Built anyway from the stale order: the account's own record refuses it on this device, so nothing reaches the service or chain. */
      const poolBefore = await new SealedNotePool(
        records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      const applied = chain.applied.length;
      const payoutsSent = arrivals.length;
      await expect(
        payPrivatelyFromCompanyVault(doors, { order: first, payment: first.payments[0]! })
      ).rejects.toBeInstanceOf(PersonPaidAlready);
      const cannotAsk = { ...doors, builder: { ...doors.builder, lineAtABlock: neverRead } };
      await expect(
        payPrivatelyFromCompanyVault(cannotAsk, { order: first, payment: first.payments[0]! })
      ).rejects.toThrow(/there is no open proposal with that id/);
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.length).toBe(payoutsSent);
      const poolAfter = await new SealedNotePool(
        records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(poolAfter.notes).toEqual(poolBefore.notes);
    });

    it('A PAYMENT FOR SOMEBODY THE SIGNERS DID NOT APPROVE IS BUILT AND REFUSED BY THE ACCOUNT, AND THE SERVICE READS IT AS A PAYMENT OUT', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 100n);
      const order = run.order();
      /* Another amount for the same person: the leaf is no longer the approved one. */
      const forged = { ...order.payments[0]!, amount: '999' };
      const applied = chain.applied.length;
      await expect(
        payPrivatelyFromCompanyVault(
          {
            ...pacing,
            handOver,
            service,
            me,
            myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
            signers,
            records,
            account: readAccountAddress(company)!,
            onChain: walletReads,
            builder: builder(),
            inFlight: paymentsInFlight(),
            seatHere: anAdminsSeat
          },
          { order, payment: forged }
        )
      ).rejects.toThrow();
      /* The account's own check stops it inside the call, before anything reaches the service. */
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.filter((a) => a === 'payout' || a === 'merge')).toEqual([]);
    });

    /** The payout of a funded vault to one person, built on the device for the chain as it stands and not sent. */
    const aPayoutBuilt = async () => {
      const { vault, note } = await aFundedVault();
      const run = await anApprovedRun(vault, 250n);
      const order = run.order();
      const { payments: _p, ...round } = order;
      const createdIn = (
        await new SealedNotePool(
          records('pool'),
          { signerId: me.signerId, wrappingSecret: wrapping.secret },
          signers
        ).load(vault)
      ).notes[0]!.createdIn!;
      const built = await builder().payout({
        vault,
        account: company,
        order: round,
        payment: order.payments[0]!,
        note: { nonce: note.nonce, token: note.token, value: note.value.toString(), createdIn },
        events: await builder().eventsOf({
          transactionHash: createdIn,
          indexer: {
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          }
        }),
        chain: (await builder().chainAtOneBlock({
          vault,
          account: company,
          indexer: {
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          }
        }))!,
        /* The vault's secret, read back from the company's records and opened on this device, as a payment out opens it. */
        secret: await theSecretReadBack(vault)
      });
      const tx = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        Buffer.from(built.tx, 'base64')
      );
      return { vault, run, tx };
    };

    it("THE SERVICE'S READER ACCEPTS THE PAYMENT THE DEVICE BUILT, AND ONLY FOR THIS VAULT AND THIS COMPANY", async () => {
      const { vault, tx } = await aPayoutBuilt();
      /* RED WHEN: the reader's shape stops matching what the SDK builds - two calls, one contract-owned input, a payee and a change. */
      expect(refusalForPayout(tx, { vault, account: company })).toBeNull();
      expect(refusalForPayout(tx, { vault, account: 'c1'.repeat(32) })).toMatch(/must call this vault's payout/);
      expect(refusalForPayout(tx, { vault: 'ee'.repeat(32), account: company })).toMatch(
        /must call this vault's payout/
      );
      /* Exactly these two calls. The SDK adds the account's first and the vault's last, and the transaction read back
       * lists them the other way round, which is why the reader compares them as a set. */
      expect([...(tx.intents?.values() ?? [])][0]!.actions.map(calledAt).sort()).toEqual(
        [`${company}/recordPaymentFromVault`, `${vault}/payout`].sort()
      );
      /* One of the vault's coins in; one person's coin and the vault's change out. */
      const offer = (tx.guaranteedOffer ?? [...(tx.fallibleOffer?.values() ?? [])][0])!;
      expect(offer.inputs.map((i) => String(i.contractAddress).toLowerCase())).toEqual([vault]);
      expect(
        offer.outputs
          .map((o) => (o.contractAddress === undefined ? 'person' : String(o.contractAddress).toLowerCase()))
          .sort()
      ).toEqual(['person', vault].sort());
    });

    it("THE LEDGER REFUSES THE ACCOUNT'S PAYMENT RECORD CALLED AT TOP LEVEL, AND RUN TWICE UNDER THE VAULT'S ONE CLAIM", async () => {
      const { vault, run, tx } = await aPayoutBuilt();
      const record = `${company}/recordPaymentFromVault`;
      /** The payout with its one intent holding `actions`, and with no coins moving when `offers` is false. */
      const reshaped = (
        actions: (all: L.ContractAction<L.PreProof>[]) => L.ContractAction<L.PreProof>[],
        offers = true
      ) => {
        const copy = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
          'signature',
          'pre-proof',
          'pre-binding',
          tx.serialize()
        );
        const [segment, intent] = [...(copy.intents ?? new Map())][0]!;
        intent.actions = actions(intent.actions);
        copy.intents = new Map([[segment, intent]]);
        if (!offers) {
          copy.guaranteedOffer = undefined;
          copy.fallibleOffer = undefined;
        }
        return copy;
      };
      const paid = () =>
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)));
      const before = chain.state;
      const alone = reshaped((all) => all.filter((a) => calledAt(a) === record), false);
      expect([...(alone.intents?.values() ?? [])][0]?.actions.map(calledAt)).toEqual([record]);
      /* RED WHEN: the account's record of a payment is taken with no vault calling it: the chain reads no caller where the
       * call was built with the vault as its caller. */
      expect(chain.apply(alone)).toEqual({
        ok: false,
        error: expect.stringMatching(/mismatch between expected .* read/u)
      });
      expect(paid()).toBe(false);
      const twice = reshaped((all) => all.flatMap((a) => (calledAt(a) === record ? [a, a] : [a])));
      expect([...(twice.intents?.values() ?? [])][0]?.actions.map(calledAt)).toEqual([
        `${vault}/payout`,
        record,
        record
      ]);
      /* RED WHEN: the vault's one claim on the account carries two runs of its record: the ledger's own sequencing check
       * refuses two calls answering one claim. */
      expect(() => chain.apply(twice)).toThrow(/sequencing correlation violation/u);
      expect(chain.state).toBe(before);
      expect(paid()).toBe(false);
      /* The payout as built lands on the same chain, so each refusal above is the reshaping's alone. */
      expect(chain.apply(tx)).toEqual({ ok: true, error: '' });
      expect(paid()).toBe(true);
    });
  }
);
