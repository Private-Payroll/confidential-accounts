/**
 * Payments out of a vault proved at the company's own server, on the ledger's own state machine: whatever that server does,
 * each person is paid once, and what the chain, the journal and the device then hold agree.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseContractKeyLocation } from '@midnightntwrk/compact-js/effect/ContractKeyLocation';
import * as L from '@midnightntwrk/ledger-v9';
import {
  createProverKey,
  createVerifierKey,
  createZKIR,
  type ZKConfig,
  ZKConfigRegistry
} from '@midnightntwrk/midnight-js-types';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { remoteProverOfPayments, SecretProvedOnlyOnTheDevice } from 'vaults-core/midnight/remote-prover.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import { SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { provingProviderFor } from 'vaults-core/testing/proving-from-files.js';
import { keysOfPayments, proofServerAnswers, proofServerAt } from 'vaults-wallet/chain/proof-server';
import { vaultBuilderDeps } from 'vaults-wallet/chain/vault-builder';
import { type CallKept, MayStillLand, refusedBeforeSending, refusedForItsProof } from 'vaults-web-shared/hand-over.js';
import { PersonPaidAlready } from 'vaults-web-shared/line-paid-here.js';
import { NotProvedHere, type NotProvedThere, paymentsProving } from 'vaults-web-shared/payment-proved-where-chosen.js';
import type { NoteOnTheWire } from 'vaults-web-shared/vault-builder.js';
import { NO_COINS_COMPARED } from 'vaults-web-shared/vault-operation.test-support.js';
import {
  mergeNotesInCompanyVault,
  payPrivatelyFromCompanyVault
} from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { PaymentNotYetSeen, type PayoutDoors } from 'vaults-web-shared/vault-payment-in-flight.js';
import { settlePaymentInFlight } from 'vaults-web-shared/vault-payment-settled.js';
import { depositIntoCompanyVault } from 'vaults-web-shared/vault-private-deposit.js';
import { type Provable, provedTransaction } from 'vaults-web-shared/vault-proof-workers.js';
import { NotesMovedUnderAStep } from 'vaults-web-shared/vault-step-out-refused.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { arrivesFinished, readsUnproven, unprovenWhereProven } from './a-ledger-reading-unproven-transactions.js';
import { aProofServerStandingIn, type AskedToProve } from './a-proof-server-standing-in.test-support.js';
import {
  accountCircuits,
  accountLedgerOf,
  anAdminsSeat,
  aVaultPayingThroughThePage,
  hex,
  inFlightInMemory,
  LABEL,
  NET,
  paymentsInFlight,
  type ThisTest,
  TOKEN,
  vaultLedgerOf
} from './a-vault-paying-through-the-page.test-support.js';
import { workersInThisProcess } from './a-vault-worker-in-this-process.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';

const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK)
  console.log(`  NOT CHECKED HERE: no payment was proved at a server standing in, because ${keysOnDisk().why}`);

describe.skipIf(!KEYS_ON_DISK)(
  'A PAYMENT PROVED AT A SERVER LANDS ONCE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    const ROOT = join(import.meta.dirname, '..');
    /** This build's own files for a circuit, its proving key cut short: a server standing in proves nothing with it. */
    const filesOf = async (keyLocation: string) => {
      const circuit = /\/([A-Za-z]+)\?vk=/u.exec(keyLocation)?.[1];
      if (circuit === undefined) return undefined;
      const at = join(ROOT, circuit.startsWith('record') ? 'managed' : 'managed-vault');
      return {
        proverKey: new Uint8Array(readFileSync(join(at, 'keys', `${circuit}.prover`)).subarray(0, 4_000)),
        verifierKey: new Uint8Array(readFileSync(join(at, 'keys', `${circuit}.verifier`))),
        ir: new Uint8Array(readFileSync(join(at, 'zkir', `${circuit}.bzkir`)))
      };
    };
    /* What checks a circuit on this device, and would prove one. */
    const thisDevice = provingProviderFor({ lookupKey: filesOf, getParams: async () => new Uint8Array(0) });

    /** Those files as a wallet's own registry holds them. */
    class OwnFiles extends ZKConfigRegistry {
      constructor() {
        super([]);
      }
      override async resolveKeyLocation(keyLocation: string): Promise<ZKConfig<string> | undefined> {
        const circuitId = parseContractKeyLocation(keyLocation)?.circuitId;
        const files = await filesOf(keyLocation);
        return files === undefined || circuitId === undefined
          ? undefined
          : {
              circuitId,
              proverKey: createProverKey(files.proverKey),
              verifierKey: createVerifierKey(files.verifierKey),
              zkir: createZKIR(files.ir)
            };
      }
    }

    const KEYS_AT = 'http://wallet.test/keys';
    /** What the wallet's own server answers: this build's whole files, which the wallet checks against what it pins. */
    const servingTheWalletsKeys = (): void => {
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const [, contract = '', file = ''] =
          /^http:\/\/wallet\.test\/keys\/(vault|account)\/(.+)$/u.exec(String(input)) ?? [];
        if (contract === '') return real(input, init);
        return new Response(
          new Uint8Array(readFileSync(join(ROOT, contract === 'vault' ? 'managed-vault' : 'managed', file)))
        );
      });
    };

    /** The wallet's own builder over its own served files: what it hands a payment to a server with. */
    const theWalletsBuilder = vaultBuilderDeps({
      keysAt: KEYS_AT,
      provers: {
        run: async (op, keyLocation, preimage) => {
          if (op !== 'check') throw new Error('this device was asked to prove a payment its server proves');
          return thisDevice.check(preimage, keyLocation);
        },
        stop: () => undefined,
        idle: 0
      }
    });
    const proves = (asked: AskedToProve) => asked.proof();

    const page = aVaultPayingThroughThePage();
    let chain: ThisTest['chain'];
    let company: ThisTest['company'];
    let me: ThisTest['me'];
    let wrapping: ThisTest['wrapping'];
    let server: Awaited<ReturnType<typeof aProofServerStandingIn>> | null = null;
    beforeEach(() => {
      ({ chain, company, me, wrapping } = page.thisTest());
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await server?.close();
      server = null;
    });

    const serving = async (...how: Parameters<typeof aProofServerStandingIn>) =>
      (server = await aProofServerStandingIn(...how));
    type Run = Awaited<ReturnType<typeof page.anApprovedRun>>;
    const lineOf = (run: Run, order = run.order()) => ({ order, payment: order.payments[0]! });
    const isPaid = (run: Run) =>
      accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)));
    /* The transactions this chain took since `from`. */
    const landed = (from: number) => chain.applied.slice(from).filter((a) => a.ok).length;
    const poolValues = async (vault: Hex) =>
      (
        await new SealedNotePool(
          page.records('pool'),
          { signerId: me.signerId, wrappingSecret: wrapping.secret },
          page.signers
        ).load(vault)
      ).notes
        .map((n) => n.value)
        .sort((a, b) => Number(a - b));
    const journal = async (vault: Hex) =>
      (
        await new PaymentJournalInStore(
          page.records('payment-journal'),
          vault,
          { id: me.signerId, wrappingSecret: wrapping.secret },
          page.signers
        ).open()
      ).attempts;
    /* The commitments the chain holds for the vault, and those its record names. */
    const theRecordAgrees = async (vault: Hex) => {
      const { notes } = await new SealedNotePool(
        page.records('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        page.signers
      ).load(vault);
      const named = await Promise.all(
        notes.map(async (n) => {
          const coin = { nonce: n.nonce, token: n.token, value: n.value.toString() };
          return (await page.builder().commitments({ vault, coin })).held;
        })
      );
      const held = [...vaultLedgerOf(chain.held(vault)).notes].map(hex);
      return named.sort().join() === held.sort().join();
    };

    /* Every payment a server was asked to prove, as this device built it. */
    let builtHere: L.Transaction<L.SignatureEnabled, L.PreProof, L.PreBinding>[] = [];
    let handles: Provable[] = [];
    beforeEach(() => {
      builtHere = [];
      handles = [];
    });
    /**
     * The person's wallet: puts what it is handed on this chain. The proofs of a server standing in are none, so the ledger
     * itself refuses them; with `proofsHold` the chain takes them as good, by the same transaction as it was built.
     */
    const sends = (
      before: (kept: CallKept | undefined) => Promise<void> = async () => undefined,
      proofsHold = true
    ): PayoutDoors['handOver'] => ({
      path: 'chain',
      toChain: async (tx, { kind }, kept) => {
        await before(kept);
        const binding = arrivesFinished(kind) ? 'binding' : 'pre-binding';
        const read = unprovenWhereProven.Transaction.deserialize('signature', 'proof', binding, fromBase64(tx));
        const names = read.identifiers().join();
        const same = proofsHold ? builtHere.find((b) => b.identifiers().join() === names) : undefined;
        const { ok, error } = chain.apply(same === undefined ? read : same.bind());
        if (!ok) throw new Error(`the chain refused it: ${error}`);
      }
    });

    /** One act of a signer's wallet over the company's server, and what it asked of the person. */
    const anAct = (
      at: string,
      o: {
        says?: boolean;
        box?: boolean;
        withinMs?: number;
        walletsOwn?: boolean;
        inFlight?: PayoutDoors['inFlight'];
        handOver?: PayoutDoors['handOver'];
      } = {}
    ) => {
      const asked: NotProvedThere[] = [];
      const stopped = new AbortController();
      const ended = { workers: 0 };
      const said: (string | null)[] = [];
      let held: number | null = null;
      const deps = async () => ({
        ...(await page.workerDeps()()),
        proveAt: ({ at: named }: { at: string }, of: { vault: string; account: string }) => {
          const prover = proofServerAt(
            named,
            { keys: keysOfPayments(new OwnFiles()), check: thisDevice.check },
            { withinMs: o.withinMs ?? 20_000 }
          );
          return async (unproven: Provable) => {
            if (unproven instanceof L.Transaction) throw new Error('a payment is handed over as Midnight.js built it');
            builtHere.push(unproven.deserialize({ v9: L.Transaction }));
            handles.push(unproven);
            if (o.walletsOwn === true) return (await theWalletsBuilder()).proveAt!({ at: named }, of)(unproven);
            return provedTransaction(remoteProverOfPayments(prover, of), unproven);
          };
        }
      });
      const doors: PayoutDoors = {
        ...page.pacing,
        handOver: o.handOver ?? sends(),
        service: page.service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers: page.signers,
        records: page.records,
        account: readAccountAddress(company)!,
        onChain: page.walletReads,
        builder: {
          ...workersInThisProcess(deps, NET, () => {
            ended.workers += 1;
          }),
          ...readsUnproven
        },
        inFlight: o.inFlight ?? paymentsInFlight(),
        seatHere: anAdminsSeat,
        proving: paymentsProving({
          onThisDevice: o.box === true,
          chosen: async () => ({ prover: 'own', at }),
          network: NET,
          answers: proofServerAnswers,
          ask: async (failed) => {
            asked.push(failed);
            return o.says ?? true;
          },
          working: (service) => said.push(service),
          heldByAService: (notSentHere) => void (held = notSentHere),
          signal: stopped.signal
        })
      };
      return {
        doors,
        asked,
        ended,
        said,
        held: () => held !== null,
        notSentHere: () => held,
        stop: () => stopped.abort()
      };
    };

    /** The payment as the server can make it from what it was sent: a transaction of its own, spending `notes`. */
    const landsItself = async (vault: Hex, run: Run, notes: readonly NoteOnTheWire[]) => {
      const { order, payment } = lineOf(run);
      const { payments: _all, ...round } = order;
      const b = page.builder();
      const indexer = await page.pacing.indexer();
      const chainNow = (await b.chainAtOneBlock({ vault, account: company, indexer }))!;
      const withEvents = await Promise.all(
        notes.map(async (note) => ({ note, events: await b.eventsOf({ transactionHash: note.createdIn!, indexer }) }))
      );
      const built = await b.payout({
        vault,
        account: company,
        order: round,
        payment,
        note: notes[0]!,
        events: withEvents[0]!.events,
        ...(notes.length === 1 ? {} : { further: withEvents.slice(1) }),
        secret: await page.theSecretReadBack(vault),
        chain: chainNow
      });
      const tx = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', fromBase64(built.tx)).bind();
      const { ok, error } = chain.apply(tx);
      if (!ok) throw new Error(`the server's own payment was refused: ${error}`);
    };
    const wireOf = (n: { nonce: Hex; token: Hex; value: bigint; createdIn?: Hex }): NoteOnTheWire => ({
      nonce: n.nonce,
      token: n.token,
      value: n.value.toString(),
      ...(n.createdIn === undefined ? {} : { createdIn: n.createdIn })
    });
    const deposited = async (vault: Hex, value: bigint) =>
      (
        await depositIntoCompanyVault(
          {
            ...NO_COINS_COMPARED,
            ...anAct('http://unused').doors,
            handOver: page.handOver,
            builder: { ...page.builder(), ...readsUnproven },
            company: LABEL,
            pay: page.wallet,
            inFlight: inFlightInMemory()
          },
          vault,
          { token: TOKEN, value }
        )
      ).note;

    it('IT ANSWERS: THE PERSON IS PAID ONCE, THE LINE WRITTEN DOWN BEFORE IT WAS ASKED, AND NOBODY IS ASKED ANYTHING', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      let linesWhenAsked = -1;
      const s = await serving((asked) => {
        void (async () => {
          if (linesWhenAsked < 0) linesWhenAsked = (await journal(vault)).length;
          asked.proof();
        })();
      });
      const from = chain.applied.length;
      const act = anAct(s.at);
      const kept: unknown[] = [];
      const heldThen: (number | null)[] = [];
      const doors = {
        ...act.doors,
        handOver: sends(async () => {
          heldThen.push(act.notSentHere());
          kept.push(await act.doors.inFlight.get(vault));
        })
      };
      await payPrivatelyFromCompanyVault(doors, lineOf(run));
      expect([isPaid(run), landed(from), await poolValues(vault)]).toEqual([true, 1, [750n]]);
      /* RED WHEN: the line is written once the proof is back, so a payment the server sends itself leaves a change no record names. */
      expect(linesWhenAsked).toBe(1);
      expect((await journal(vault)).map((a) => [a.spent.value, a.amount])).toEqual([[1_000n, 250n]]);
      /* RED WHEN: what is kept of the payment does not say a server proved it, so a bad proof is sent again for ever. */
      expect(kept).toEqual([expect.objectContaining({ provedAt: s.at })]);
      /* RED WHEN: the network's own or a contract's proof is made here, or anything but a proof is asked of the server. */
      expect(s.seen).toEqual({ versions: 1, proofs: 5, others: 0 });
      expect([act.asked, act.said]).toEqual([[], [s.at, null]]);
      /* RED WHEN: a payment a server was given is not said to be held until it is seen landed, or still is after that. */
      expect([heldThen, act.held()]).toEqual([[0], false]);
    });

    it("BY THE WALLET'S OWN BUILDER, FROM ITS PINNED FILES: ONLY THIS VAULT'S PAYMENT REACHES THE SERVER, AND IT LANDS", async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves);
      const from = chain.applied.length;
      servingTheWalletsKeys();
      const act = anAct(s.at, { walletsOwn: true });
      await payPrivatelyFromCompanyVault(act.doors, lineOf(run));
      expect([isPaid(run), landed(from), s.seen.proofs, act.asked]).toEqual([true, 1, 5, []]);
      const { proveAt } = await theWalletsBuilder();
      const elsewhere = { vault: 'e1'.repeat(32), account: company };
      /* RED WHEN: the wallet hands a server what is not one payment out of the vault this action pays from. */
      await expect(proveAt!({ at: s.at }, elsewhere)(handles[0]!)).rejects.toBeInstanceOf(SecretProvedOnlyOnTheDevice);
      expect(s.seen.proofs).toBe(5);
    });

    it("ITS TIME IS THE PAYMENT'S: NO REQUEST IS GIVEN MORE THAN WHAT IS LEFT, AND THE WAIT ENDS EVEN IF MIDNIGHT.JS NEVER DOES", async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves);
      await payPrivatelyFromCompanyVault(anAct(s.at).doors, lineOf(run));
      const keys = keysOfPayments(new OwnFiles());
      const given = vi.spyOn(AbortSignal, 'timeout');
      const never = { keys, check: () => new Promise<never>(() => undefined) };
      const asked = provedTransaction(proofServerAt(s.at, never, { withinMs: 700 }), handles[0]!);
      /* RED WHEN: a wait inside Midnight.js that never ends holds the payment, and the vault with it, for good. */
      await expect(asked).rejects.toMatchObject({ kind: 'no-proof' });
      const limits = given.mock.calls.map(([ms]) => ms);
      given.mockRestore();
      expect(limits.length).toBeGreaterThan(0);
      /* RED WHEN: an upload goes on after the payment's time is over. */
      expect(Math.max(...limits)).toBeLessThanOrEqual(700);
    });

    it('KEYS SLOW TO LOAD START NO REQUEST: NOT PAST THE LIMIT, NOT AFTER A FAILURE, AND A REQUEST GETS WHAT IS LEFT AFTER THEM', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves);
      await payPrivatelyFromCompanyVault(anAct(s.at).doors, lineOf(run));
      const { proofs } = s.seen;
      const pinned = keysOfPayments(new OwnFiles());
      const slow = (ms: number, of: (keyLocation: string) => boolean = () => true) => {
        const keys = keysOfPayments(new OwnFiles());
        vi.spyOn(keys, 'resolveKeyLocation').mockImplementation(async (keyLocation) => {
          if (of(keyLocation)) await new Promise((r) => setTimeout(r, ms));
          return pinned.resolveKeyLocation(keyLocation);
        });
        return keys;
      };
      const { check } = thisDevice;
      const late = provedTransaction(proofServerAt(s.at, { keys: slow(1_200), check }, { withinMs: 500 }), handles[0]!);
      /* RED WHEN: a server sent nothing is told as one that was asked and gave no proof. */
      await expect(late).rejects.toMatchObject({ kind: 'not-sent' });
      await new Promise((r) => setTimeout(r, 1_500));
      /* RED WHEN: a request leaves once the keys are in hand, though the payment's time is over. */
      expect(s.seen.proofs).toBe(proofs);

      /* The coins' own proofs are refused while a contract's keys load for its proof: the second time they are asked for. */
      let loading: () => void = () => undefined;
      const loads = new Promise<void>((r) => (loading = r));
      const refusing = await aProofServerStandingIn((a) => void loads.then(() => a.answer(400, 'bad input')));
      const times = new Map<string, number>();
      const keys = slow(1_000, (keyLocation) => {
        if (keyLocation.startsWith('midnight/')) return false;
        const n = (times.get(keyLocation) ?? 0) + 1;
        times.set(keyLocation, n);
        if (n > 1) loading();
        return n > 1;
      });
      const failed = provedTransaction(proofServerAt(refusing.at, { keys, check }, { withinMs: 15_000 }), handles[0]!);
      await expect(failed).rejects.toMatchObject({ kind: 'answered-otherwise' });
      await new Promise((r) => setTimeout(r, 2_000));
      const asked = refusing.seen.proofs;
      await refusing.close();
      /* RED WHEN: a load that ends after another proof failed still sends its own, so more than the coins' three are asked. */
      expect(asked).toBe(3);

      const given = vi.spyOn(AbortSignal, 'timeout');
      await provedTransaction(proofServerAt(s.at, { keys: slow(700), check }, { withinMs: 20_000 }), handles[0]!);
      const limits = given.mock.calls.map(([ms]) => ms);
      given.mockRestore();
      expect(limits.length).toBeGreaterThan(0);
      /* RED WHEN: the time a request is given is counted before its keys had loaded, so it runs on past the limit. */
      expect(Math.max(...limits)).toBeLessThanOrEqual(19_300);
    });

    it('A KEY OF THIS WALLET THAT DOES NOT LOAD IS TOLD AS THIS DEVICE FAILING, AND SAYS WHETHER THE SERVER WAS ASKED ANYTHING', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves);
      await payPrivatelyFromCompanyVault(anAct(s.at).doors, lineOf(run));
      const { proofs } = s.seen;
      const missing = Object.assign(new Error('404'), { name: 'ZkArtifactFetchError' });
      const { check } = thisDevice;
      const none = keysOfPayments(new OwnFiles());
      vi.spyOn(none, 'resolveKeyLocation').mockRejectedValue(missing);
      const before = provedTransaction(proofServerAt(s.at, { keys: none, check }), handles[0]!);
      /* RED WHEN: a payment the server never heard of is told as one it could still send. */
      await expect(before).rejects.toMatchObject({
        name: 'ServerNotAsked',
        message: expect.stringMatching(/could not fetch a key/u)
      });
      await new Promise((r) => setTimeout(r, 500));
      expect(s.seen.proofs).toBe(proofs);

      const own = new OwnFiles();
      const some = keysOfPayments(own);
      vi.spyOn(some, 'resolveKeyLocation').mockImplementation(async (keyLocation) => {
        if (keyLocation.startsWith('midnight/')) return undefined;
        await vi.waitFor(() => expect(s.seen.proofs).toBeGreaterThan(proofs));
        throw missing;
      });
      const after = provedTransaction(proofServerAt(s.at, { keys: some, check }), handles[0]!);
      /* RED WHEN: a server that was sent part of the payment is said to hold nothing of it. */
      await expect(after).rejects.not.toMatchObject({ name: 'ServerNotAsked' });
    });

    it('A PUBLIC PAYMENT GOES THERE TOO, WITH NO LINE WRITTEN AND NO COIN OF THE VAULT', async () => {
      const { payPubliclyFromCompanyVault } = await import('vaults-web-shared/vault-public-payout.js');
      const { unshieldedPayeeFor } = await import('vaults-core/testing/payees.js');
      const { PUBLIC_TOKEN, USER } = await import('./a-vault-paying-through-the-page.test-support.js');
      const { vault } = await page.aFundedVault();
      await page.holdingPublicly(vault, 1_000n);
      const run = await page.anApprovedRun(vault, 250n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const s = await serving(proves);
      const act = anAct(s.at);
      const from = chain.applied.length;
      await payPubliclyFromCompanyVault(act.doors, lineOf(run));
      expect([isPaid(run), landed(from), page.publicBalance(vault)]).toEqual([true, 1, 750n]);
      expect([s.seen.proofs, (await journal(vault)).length]).toEqual([2, 0]);
      await expect(payPubliclyFromCompanyVault(act.doors, lineOf(run, run.order()))).rejects.toThrow(/paid/u);
    });

    it.each([
      ['REFUSES', (a: AskedToProve) => a.answer(400, 'bad input'), 'answered-otherwise'],
      [
        'IS A WEB PAGE THAT ANSWERS 200 TO ANYTHING BUT ITS VERSION',
        (a: AskedToProve) => a.answer(200, '<!doctype html>'),
        'answered-otherwise'
      ],
      ['NEVER ANSWERS', () => undefined, 'no-proof'],
      [
        'ANSWERS ONE REQUEST AND HANGS ON THE NEXT',
        ((n) => (a: AskedToProve) => (n++ === 0 ? a.proof() : undefined))(0),
        'no-proof'
      ]
    ] as const)(
      'IT %s: THE PERSON IS ASKED, AND ON THEIR YES IS PAID ONCE FROM THIS DEVICE',
      async (_what, how, why) => {
        const { vault } = await page.aFundedVault();
        const run = await page.anApprovedRun(vault, 250n);
        const s = await serving(how);
        const from = chain.applied.length;
        const act = anAct(s.at, why === 'no-proof' ? { withinMs: 1_500 } : {});
        await payPrivatelyFromCompanyVault(act.doors, lineOf(run));
        /* RED WHEN: the payment comes to this device unasked, or the person is told another reason. */
        expect(act.asked).toEqual([{ service: s.at, why }]);
        expect([isPaid(run), landed(from), await poolValues(vault), await theRecordAgrees(vault)]).toEqual([
          true,
          1,
          [750n],
          true
        ]);
        /* RED WHEN: the worker goes on with requests to a server that failed. */
        expect(act.ended.workers).toBe(1);
        const { proofs } = s.seen;
        await new Promise((r) => setTimeout(r, 1_200));
        expect(s.seen.proofs).toBe(proofs);
        expect(await act.doors.inFlight.get(vault)).toBeNull();
      }
    );

    it('IT IS SLOW AT EVERY REQUEST: THE PAYMENT HAS ONE TIME LIMIT, NOT ONE FOR EACH, AND A LATE PROOF CHANGES NOTHING', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      let busy: Promise<void> = Promise.resolve();
      const s = await serving((a) => {
        busy = busy.then(() => new Promise<void>((r) => setTimeout(r, 2_000))).then(() => a.proof());
      });
      const act = anAct(s.at, { withinMs: 4_500 });
      const from = chain.applied.length;
      await payPrivatelyFromCompanyVault(act.doors, lineOf(run));
      /* RED WHEN: each request is given a time of its own: five of two seconds each then end in a proof. */
      expect(act.asked.map((a) => a.why)).toEqual(['no-proof']);
      expect([isPaid(run), landed(from), await poolValues(vault)]).toEqual([true, 1, [750n]]);
      await busy;
      expect([landed(from), await poolValues(vault)]).toEqual([1, [750n]]);
    });

    it('IT DOES NOT ANSWER AS A PROOF SERVER: IT IS SENT NOTHING, AND A NO LEAVES THE PERSON UNPAID AND NOTHING WRITTEN', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves, (res) => res.end('<!doctype html><title>Welcome</title>'));
      const from = chain.applied.length;
      const act = anAct(s.at, { says: false });
      const e = await payPrivatelyFromCompanyVault(act.doors, lineOf(run)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(NotProvedHere);
      expect(act.asked.map((a) => a.why)).toEqual(['not-answering']);
      /* RED WHEN: a server that was sent nothing is said to be able to send the payment. */
      expect(act.held()).toBe(false);
      /* RED WHEN: an ordinary web page is given a payment and the vault's secret. */
      expect(s.seen.proofs).toBe(0);
      expect([isPaid(run), landed(from), (await journal(vault)).length]).toEqual([false, 0, 0]);
      expect(await act.doors.inFlight.get(vault)).toBeNull();
    });

    it('IT LANDS THE PAYMENT ITSELF AND GIVES NO PROOF: THE YES PAYS NOBODY TWICE, AND ITS CHANGE IS FOUND', async () => {
      const { vault, note } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      let sentItself: Promise<void> | null = null;
      const s = await serving((a) => {
        sentItself ??= landsItself(vault, run, [wireOf(note)]);
        void sentItself.then(() => a.answer(400, 'no'));
      });
      const from = chain.applied.length;
      const act = anAct(s.at);
      /* RED WHEN: the payment is built again here for a person the account already records as paid. */
      await expect(payPrivatelyFromCompanyVault(act.doors, lineOf(run))).rejects.toBeInstanceOf(PersonPaidAlready);
      expect([isPaid(run), landed(from), act.asked.length]).toEqual([true, 1, 1]);
      /* RED WHEN: a payment already seen on the chain is still told as one the server may send. */
      expect(act.held()).toBe(false);
      /* RED WHEN: no line named it, so the 750 the server's payment left are lost to the company's records. */
      expect([await poolValues(vault), await theRecordAgrees(vault)]).toEqual([[750n], true]);
      expect(await act.doors.inFlight.get(vault)).toBeNull();
      /* The vault pays the next person from that change. */
      const next = await page.anApprovedRun(vault, 100n, undefined, { runId: 'run_2', changeSeed: 42, person: 'p2' });
      await payPrivatelyFromCompanyVault(anAct(s.at, { box: true }).doors, lineOf(next));
      expect([isPaid(next), await poolValues(vault)]).toEqual([true, [650n]]);
    });

    it('IT LANDS IT ITSELF FROM ANOTHER COIN: NOBODY IS PAID TWICE, AND THE NEXT PERSON IS PAID', async () => {
      const { vault } = await page.aFundedVault();
      const other = await deposited(vault, 500n);
      const run = await page.anApprovedRun(vault, 250n);
      let sentItself: Promise<void> | null = null;
      const s = await serving((a) => {
        sentItself ??= landsItself(vault, run, [wireOf(other)]);
        void sentItself.then(() => a.answer(503));
      });
      const act = anAct(s.at);
      const from = chain.applied.length;
      const notes = [
        (
          await new SealedNotePool(
            page.records('pool'),
            { signerId: me.signerId, wrappingSecret: wrapping.secret },
            page.signers
          ).load(vault)
        ).notes.find((n) => n.value === 1_000n)!
      ].map(wireOf);
      await expect(payPrivatelyFromCompanyVault(act.doors, { ...lineOf(run), notes })).rejects.toBeInstanceOf(
        PersonPaidAlready
      );
      expect([isPaid(run), landed(from)]).toEqual([true, 1]);
      const next = await page.anApprovedRun(vault, 100n, undefined, { runId: 'run_2', changeSeed: 42, person: 'p2' });
      await payPrivatelyFromCompanyVault(anAct(s.at, { box: true }).doors, lineOf(next));
      expect(isPaid(next)).toBe(true);
      /* The coin the server spent is out of the record; its change is one no record of ours names yet. */
      expect(await poolValues(vault)).toEqual([900n]);
    });

    it("IT HOLDS ONE PERSON'S PAYMENT WHILE THEIR COIN IS SPENT BY ANOTHER SIGNER'S STEP: THE NEXT PERSON PAID DOES NOT CLEAR IT", async () => {
      const { vault, note } = await page.aFundedVault();
      const other = await deposited(vault, 500n);
      const ana = await page.anApprovedRun(vault, 250n);
      const ben = await page.anApprovedRun(vault, 100n, undefined, { runId: 'run_2', changeSeed: 42, person: 'p2' });
      const theirs = await page.anApprovedRun(vault, 50n, undefined, { runId: 'run_3', changeSeed: 43, person: 'p3' });
      let spent: Promise<void> | null = null;
      const s = await serving((a) => {
        spent ??= landsItself(vault, theirs, [wireOf(note)]);
        void spent.then(() => a.answer(400, 'no'));
      });
      const act = anAct(s.at);
      await expect(
        payPrivatelyFromCompanyVault(act.doors, { ...lineOf(ana), notes: [wireOf(note)] })
      ).rejects.toBeInstanceOf(NotesMovedUnderAStep);
      await payPrivatelyFromCompanyVault(act.doors, { ...lineOf(ben), notes: [wireOf(other)] });
      /* RED WHEN: Ben's payment landing says the server holds nothing, though it was given Ana's and could still send it. */
      expect([isPaid(ana), isPaid(ben), act.asked.length, act.notSentHere()]).toEqual([false, true, 1, 1]);
      await payPrivatelyFromCompanyVault(act.doors, lineOf(ana));
      expect([isPaid(ana), act.held()]).toEqual([true, false]);
    });

    describe('A PROOF THE CHAIN DOES NOT TAKE', () => {
      /** The payer was asked and may have sent it; the ledger refuses the proof. */
      const badProof = () => sends(async (kept) => kept?.feeAdded(null), false);

      it('AND THE NETWORK SAYS SO: NOTHING IS KEPT, THE SERVER IS STILL SAID TO HOLD ITS OWN, AND THE BOX PAYS ONCE', async () => {
        const { vault } = await page.aFundedVault();
        const run = await page.anApprovedRun(vault, 250n);
        const s = await serving(proves);
        const inFlight = paymentsInFlight();
        const from = chain.applied.length;
        const refusedForItself: PayoutDoors['handOver'] = {
          path: 'chain',
          toChain: async (tx, call, kept) => {
            const e = await badProof().toChain!(tx, call, kept).catch((x: unknown) => x);
            /* The control: the ledger itself refused it. */
            expect(e).toBeInstanceOf(Error);
            throw refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid')));
          }
        };
        const first = anAct(s.at, { inFlight, handOver: refusedForItself });
        const told = payPrivatelyFromCompanyVault(first.doors, lineOf(run));
        await expect(told).rejects.toThrow(/Tick "Prove on this device this time" and pay again/u);
        /* RED WHEN: bytes that can never land hold the vault, or the server's own copy is no longer warned of. */
        expect([await inFlight.get(vault), first.held(), first.notSentHere()]).toEqual([null, true, 1]);
        const box = anAct(s.at, { inFlight, box: true });
        await payPrivatelyFromCompanyVault(box.doors, lineOf(run));
        await expect(payPrivatelyFromCompanyVault(box.doors, lineOf(run))).rejects.toThrow(/paid/u);
        expect([isPaid(run), landed(from), await poolValues(vault), await theRecordAgrees(vault)]).toEqual([
          true,
          1,
          [750n],
          true
        ]);
      });

      it('IS KEPT; WITH THE BOX ON THE SAME COINS ARE PROVED HERE, AND THE PERSON IS PAID ONCE', async () => {
        const { vault, note } = await page.aFundedVault();
        const run = await page.anApprovedRun(vault, 250n);
        const s = await serving(proves);
        const inFlight = paymentsInFlight();
        const from = chain.applied.length;
        const first = anAct(s.at, { inFlight, handOver: badProof() });
        await expect(payPrivatelyFromCompanyVault(first.doors, lineOf(run))).rejects.toBeInstanceOf(PaymentNotYetSeen);
        const kept = (await inFlight.get(vault))!;
        expect(kept).toMatchObject({ provedAt: s.at, spent: { nonce: note.nonce } });
        expect(kept.feeUntil).toBeGreaterThan(0);
        /* Without the box the very bytes kept go again. */
        const again: string[] = [];
        const same = anAct(s.at, { inFlight, handOver: badProof() });
        await expect(
          payPrivatelyFromCompanyVault(
            {
              ...same.doors,
              handOver: {
                path: 'chain',
                toChain: async (tx) => {
                  again.push(tx);
                  throw new MayStillLand('no');
                }
              }
            },
            lineOf(run)
          )
        ).rejects.toBeInstanceOf(PaymentNotYetSeen);
        expect(again).toEqual([kept.transaction]);
        /* A proof this device cannot make leaves what is kept as it was. */
        const cannot = anAct(s.at, { inFlight, box: true });
        await expect(
          payPrivatelyFromCompanyVault(
            {
              ...cannot.doors,
              builder: {
                ...cannot.doors.builder,
                payout: async () => {
                  throw new Error('out of memory');
                }
              }
            },
            lineOf(run)
          )
        ).rejects.toThrow('out of memory');
        /* RED WHEN: this device's own failure hides that a server was given the payment before. */
        expect([first.held(), same.held(), cannot.held()]).toEqual([true, true, true]);
        /* RED WHEN: the record is changed before this device's proof is back. */
        expect((await inFlight.get(vault))?.transaction).toBe(kept.transaction);

        const asSent: unknown[] = [];
        const box = anAct(s.at, { inFlight, box: true });
        const asked = s.seen.proofs;
        await payPrivatelyFromCompanyVault(
          { ...box.doors, handOver: sends(async () => void asSent.push(await inFlight.get(vault))) },
          lineOf(run)
        );
        /* RED WHEN: a bad proof is sent again though the person said this device, or the box asks the server all the same. */
        expect([isPaid(run), landed(from), s.seen.proofs]).toEqual([true, 1, asked]);
        expect(asSent).toEqual([expect.objectContaining({ spent: kept.spent, change: kept.change })]);
        /* RED WHEN: the new bytes are kept with the old ones' payer, or as a server's. */
        expect(asSent[0]).not.toHaveProperty('feeUntil');
        expect(asSent[0]).not.toHaveProperty('provedAt');
        expect(asSent[0]).not.toHaveProperty('transaction', kept.transaction);
        expect([await poolValues(vault), await inFlight.get(vault), await theRecordAgrees(vault)]).toEqual([
          [750n],
          null,
          true
        ]);
      });

      it('AND THE SERVER THEN LANDS IT FROM ANOTHER COIN: WHAT IS KEPT IS FORGOTTEN AT ONCE, AND THE NEXT PERSON IS PAID', async () => {
        const { vault } = await page.aFundedVault();
        const other = await deposited(vault, 500n);
        const run = await page.anApprovedRun(vault, 750n);
        const s = await serving(proves);
        const inFlight = paymentsInFlight();
        const from = chain.applied.length;
        const first = anAct(s.at, { inFlight, handOver: badProof() });
        await expect(payPrivatelyFromCompanyVault(first.doors, lineOf(run))).rejects.toBeInstanceOf(PaymentNotYetSeen);
        const kept = (await inFlight.get(vault))!;
        expect(kept.spent.value).toBe('1000');
        const more = await deposited(vault, 400n);
        await landsItself(vault, run, [wireOf(other), wireOf(more)]);
        const next = await page.anApprovedRun(vault, 100n, undefined, { runId: 'run_2', changeSeed: 42, person: 'p2' });
        const act = anAct(s.at, { inFlight, box: true });
        await payPrivatelyFromCompanyVault(act.doors, lineOf(next));
        /* RED WHEN: a payment that can never land holds the vault for the half hour its bytes last. */
        expect([isPaid(run), isPaid(next), await inFlight.get(vault)]).toEqual([true, true, null]);
        await expect(payPrivatelyFromCompanyVault(act.doors, lineOf(run))).rejects.toThrow(/paid/u);
        expect(landed(from)).toBe(3 + 1);
      });

      it('AND THE SERVER THEN LANDS IT FROM ONE OF ITS COINS AND ANOTHER: THE RECORD IS PUT RIGHT, THEN IT IS FORGOTTEN', async () => {
        const { vault, note } = await page.aFundedVault();
        const run = await page.anApprovedRun(vault, 250n);
        const s = await serving(proves);
        const inFlight = paymentsInFlight();
        const first = anAct(s.at, { inFlight, handOver: badProof() });
        await expect(payPrivatelyFromCompanyVault(first.doors, lineOf(run))).rejects.toBeInstanceOf(PaymentNotYetSeen);
        const other = await deposited(vault, 500n);
        await landsItself(vault, run, [wireOf(other), wireOf(note)]);
        const act = anAct(s.at, { inFlight, box: true });
        expect(await settlePaymentInFlight(act.doors, vault)).toEqual({ state: 'paid-otherwise' });
        /* RED WHEN: it is forgotten while the record still names a coin the chain no longer holds. */
        expect([await poolValues(vault), await inFlight.get(vault)]).toEqual([[], null]);
      });
    });

    it("A MERGE OF THE VAULT'S COINS IS NEVER GIVEN TO IT, NOR IS ANY PAYMENT BY A BUILDER THAT PROVES ONLY HERE", async () => {
      const { vault, note } = await page.aFundedVault();
      const other = await deposited(vault, 500n);
      const s = await serving(proves);
      const act = anAct(s.at);
      await mergeNotesInCompanyVault(act.doors, { vault, notes: [wireOf(note), wireOf(other)] });
      /* RED WHEN: a merge, which is no payment and holds the vault's secret, is proved at the server. */
      expect([await poolValues(vault), s.seen]).toEqual([[1_500n], { versions: 0, proofs: 0, others: 0 }]);
      const run = await page.anApprovedRun(vault, 250n);
      const thePages = { ...act.doors, builder: { ...page.builder(), ...readsUnproven } };
      await expect(payPrivatelyFromCompanyVault(thePages, lineOf(run))).rejects.toThrow(/on this device alone here/u);
      expect([isPaid(run), s.seen.proofs]).toEqual([false, 0]);
    });

    it('THE BOX WINS OVER THE CHOICE OF THE COMPANY: THE SERVER IS NOT EVEN ASKED ITS VERSION', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const s = await serving(proves);
      await payPrivatelyFromCompanyVault(anAct(s.at, { box: true }).doors, lineOf(run));
      expect([isPaid(run), s.seen]).toEqual([true, { versions: 0, proofs: 0, others: 0 }]);
    });

    it('STOP WHILE IT WORKS: THE WORKER IS ENDED AT ONCE, NOBODY IS ASKED, NOTHING IS SENT, AND A LATE PROOF CHANGES NOTHING', async () => {
      const { vault } = await page.aFundedVault();
      const run = await page.anApprovedRun(vault, 250n);
      const waiting: AskedToProve[] = [];
      let atWork: () => void = () => undefined;
      const working = new Promise<void>((r) => (atWork = r));
      const s = await serving((a) => {
        waiting.push(a);
        atWork();
      });
      const act = anAct(s.at);
      const from = chain.applied.length;
      const paying = payPrivatelyFromCompanyVault(act.doors, lineOf(run)).catch((e: unknown) => e);
      await working;
      act.stop();
      /* RED WHEN: Stop waits for the server, or the worker and its requests outlive it. */
      expect(await paying).toMatchObject({ reason: 'stopped' });
      expect(act.ended.workers).toBe(1);
      /* RED WHEN: a Stop while the server holds the payment is told as if nobody could still send it. */
      expect(act.held()).toBe(true);
      waiting.forEach((a) => a.proof());
      await new Promise((r) => setTimeout(r, 300));
      expect([act.asked, isPaid(run), landed(from), await act.doors.inFlight.get(vault)]).toEqual([[], false, 0, null]);
      /* The next press pays them, once. */
      await payPrivatelyFromCompanyVault(anAct(s.at, { box: true }).doors, lineOf(run));
      expect([isPaid(run), landed(from), await poolValues(vault)]).toEqual([true, 1, [750n]]);
    });
  }
);
