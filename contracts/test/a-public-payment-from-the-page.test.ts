/** People paid publicly out of a company's vault from a signer's device, alone or beside a private run of the same
 * payroll, through the routes the page calls, on the ledger's own state machine. */
import { randomBytes } from 'node:crypto';

import * as L from '@midnightntwrk/ledger-v9';
import { drawCompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { type Asset, StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, newWrappingKeypair, toHex } from 'vaults-core/core/crypto.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import {
  assetOfLeg,
  factsOfThePaid,
  formOfLeg,
  legEmployees,
  legsOfRun,
  openSealedRun,
  payRecordsOf,
  runIdForLeg,
  runLegOf
} from 'vaults-core/core/run-legs.js';
import type { PayrollRun, RosterEmployee, RunLeg } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import type { Payee } from 'vaults-core/midnight/payee-address.js';
import { buildRun } from 'vaults-core/midnight/payout-tree.js';
import { assemblePrivatePayments } from 'vaults-core/midnight/private-payment-wire.js';
import { unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { payeeAddressFromKeys, payFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { refusalForPayout, refusalForPublicPayout } from 'vaults-core/wiring/payout-submission.js';
import { payPrivatelyFromCompanyVault } from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { payPubliclyFromCompanyVault } from 'vaults-web-shared/vault-public-payout.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { AccountService } from '../../src/core/account-service.js';
import { freshStore } from '../../src/testing/fresh-store.js';
import {
  aRunDrawnHere,
  type CompanyHere,
  payeeHere,
  payingStateOf
} from '../../src/testing/payslips-of-a-run-drawn-here.js';
import {
  ACCOUNT_ID,
  accountCircuits,
  accountLedgerOf,
  anAdminsSeat,
  asRuntime,
  aVaultPayingThroughThePage,
  calledAt,
  hex,
  NET,
  paymentsInFlight,
  PUBLIC_TOKEN,
  theTransaction,
  type ThisTest,
  TOKEN,
  USER,
  vaultLedgerOf
} from './a-vault-paying-through-the-page.test-support.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { change, raiseHeadOf, rootOfTestLeaves, ZERO_32 } from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a public payment was not made out of a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  "A PUBLIC PAYMENT OUT OF A COMPANY VAULT, FROM THE SIGNER'S DEVICE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const page = aVaultPayingThroughThePage();
    const {
      builder,
      callAccount,
      vaultZk,
      vaultCompiled,
      service,
      handOver,
      records,
      walletReads,
      signers,
      aFundedVault,
      theSecretReadBack,
      anApprovedRun,
      publicBalance,
      publicDoors,
      pacing
    } = page;
    let chain: ThisTest['chain'];
    let company: ThisTest['company'];
    let me: ThisTest['me'];
    let arrivals: ThisTest['arrivals'];
    let readAsHandedOver: ThisTest['readAsHandedOver'];
    let founder: ThisTest['founder'];
    beforeEach(() => {
      ({ chain, company, me, arrivals, readAsHandedOver, founder } = page.thisTest());
    });

    /**
     * A vault that already holds public money, put there by its public deposit circuit straight onto this chain, which does not
     * check balance: how the test gets public money in, not how a company does.
     */
    const holdingPublicly = async (vault: Hex, amount: bigint, token: Hex = PUBLIC_TOKEN) => {
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const built = await callsTheProductBuilds().buildCall(
        vaultZk,
        {
          compiledContract: vaultCompiled({
            noteToSpend: () => {
              throw new Error('nothing here spends');
            },
            nonceSecret: () => {
              throw new Error('nothing here spends');
            }
          }),
          circuitId: 'depositUnshielded',
          contractAddress: vault,
          coinPublicKey: keys.coinPublicKey,
          network: NET,
          read: readFrom(asRuntime(chain.held(vault))),
          args: [fromHex(token), amount]
        },
        keys.encryptionPublicKey
      );
      const r = chain.apply(theTransaction(built.private.transaction));
      if (!r.ok) throw new Error(`the chain refused the public deposit: ${r.error}`);
      chain.applied.pop();
    };

    it("ONE PERSON IS PAID PUBLICLY: THE VAULT'S PUBLIC PAYOUT PAYS THEIR PUBLIC ADDRESS, AND THE ACCOUNT RECORDS IT", async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      expect(publicBalance(vault)).toBe(1_000n);
      const run = await anApprovedRun(vault, 250n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const order = run.order();
      expect(order.payments.map((p) => [p.kind, p.paid])).toEqual([['unshielded', false]]);
      const before = chain.applied.length;
      const notesBefore = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));

      await payPubliclyFromCompanyVault(publicDoors(run), { order, payment: order.payments[0]! });

      /* RED WHEN: the payment does not reach the chain through the public door, or the chain refuses it. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('public-payout');
      const tx = chain.applied.at(-1)!.tx;
      /* RED WHEN: a public payee is paid through anything but the vault's public payout. */
      expect([...(tx.intents?.values() ?? [])][0]!.actions.map(calledAt).sort()).toEqual(
        [`${company}/recordPaymentFromVault`, `${vault}/payoutUnshielded`].sort()
      );
      /* RED WHEN: the money goes anywhere but the payee's public address, or in another amount or token. */
      const outs = [...(tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.type).toLowerCase(), o.value])).toEqual([
        [USER, PUBLIC_TOKEN, 250n]
      ]);
      /* The vault's public money went down by the payment, and its private notes were not touched. */
      expect(publicBalance(vault)).toBe(750n);
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual(notesBefore);
      /* RED WHEN: the account does not record the public payee paid - a second payment would then be offered. */
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      /* RED WHEN: the service's reader for a public payment stops matching what the SDK builds, or its reader for a
       * private payment would take a public one. */
      const read = readAsHandedOver.at(-1)!;
      expect(refusalForPublicPayout(read, { vault, account: company })).toBeNull();
      expect(refusalForPayout(read, { vault, account: company })).toMatch(
        /^this is not a private payment out of this company's vault/
      );
    });

    it('A PUBLIC PAYEE IS NOT PAID TWICE: NOT OFFERED AGAIN, AND A SECOND PAYMENT BUILT ANYWAY IS REFUSED BY THE ACCOUNT', async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      const run = await anApprovedRun(vault, 100n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const first = run.order();
      await payPubliclyFromCompanyVault(publicDoors(run), { order: first, payment: first.payments[0]! });
      const again = run.order();
      /* RED WHEN: `paid` is not read back from the account for a public payee. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(run), { order: again, payment: again.payments[0]! })
      ).rejects.toThrow(/already records this person paid/);
      const applied = chain.applied.length;
      const sentBefore = arrivals.length;
      /* Built anyway from the order read before: the account refuses it while it is built, so nothing is sent. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(run), { order: first, payment: first.payments[0]! })
      ).rejects.toThrow(/there is no open proposal with that id/);
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.length).toBe(sentBefore);
      expect(publicBalance(vault)).toBe(900n);
    });

    it('A PRIVATE PAYEE IS NEVER PAID PUBLICLY, AND A PUBLIC PAYEE NEVER PRIVATELY', async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      const privateRun = await anApprovedRun(vault, 100n);
      const priv = privateRun.order();
      const applied = chain.applied.length;
      const sentBefore = arrivals.length;
      /* RED WHEN: the public door takes a payment the leg names private. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), { order: priv, payment: priv.payments[0]! })
      ).rejects.toThrow(/not a public one/);
      /* RED WHEN: the public builder takes a private address because the payment was relabelled public. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), {
          order: priv,
          payment: { ...priv.payments[0]!, kind: 'unshielded' }
        })
      ).rejects.toThrow(/is not a public payee address for undeployed/);
      /* RED WHEN: the account pays a private payee's approved leaf to a public address - the leaf is built by kind. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), {
          order: priv,
          payment: {
            ...priv.payments[0]!,
            kind: 'unshielded',
            payee: unshieldedPayeeFor(USER, NET).bech32,
            token: PUBLIC_TOKEN
          }
        })
      ).rejects.toThrow(/that payee is not in the approved run/);
      /* RED WHEN: the device's public builder takes a payment the leg names private, whatever the page asked. */
      const chainNow = await builder().chainAtOneBlock({
        vault,
        account: company,
        indexer: {
          indexerUri: 'https://indexer.example/api/v3/graphql',
          indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
        }
      });
      if (chainNow === null) throw new Error('the chain holds no such vault');
      const { payments: _p, ...round } = priv;
      await expect(
        builder().payoutPublicly({ vault, account: company, order: round, payment: priv.payments[0]!, chain: chainNow })
      ).rejects.toThrow(/^this payment is not a public one, so it is not built as one\. Nothing was built\.$/);
      expect(privateRun.order().payments.map((p) => p.paid)).toEqual([false]);

      const publicRun = await anApprovedRun(vault, 100n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const pub = publicRun.order();
      const privateDoors = {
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
      /* RED WHEN: the device's private builder takes a payment the leg names public, whatever the page asked. */
      const { payments: _q, ...pubRound } = pub;
      await expect(
        builder().payout({
          vault,
          account: company,
          order: pubRound,
          payment: pub.payments[0]!,
          note: { nonce: '01'.repeat(32), token: PUBLIC_TOKEN, value: '1000', createdIn: '02'.repeat(32) },
          events: [],
          chain: chainNow,
          secret: await theSecretReadBack(vault)
        })
      ).rejects.toThrow(/^this payment is not a private one, so it is not built as one\. Nothing was built\.$/);
      /* RED WHEN: the private door takes a payment the leg names public. */
      await expect(
        payPrivatelyFromCompanyVault(privateDoors, { order: pub, payment: pub.payments[0]! })
      ).rejects.toThrow(/not a private one/);
      /* RED WHEN: the private builder takes a public address relabelled private (named in the private token, so the decode refuses). */
      await expect(
        payPrivatelyFromCompanyVault(privateDoors, {
          order: pub,
          payment: { ...pub.payments[0]!, kind: 'shielded', token: TOKEN }
        })
      ).rejects.toThrow(/is not a payee address for undeployed[\s\S]*It must be a shield-addr/);
      expect(publicRun.order().payments.map((p) => p.paid)).toEqual([false]);
      /* Only the public run's raise (propose) was sent since `applied`: the raise is the approval, and every refused payment above sent nothing. */
      expect(chain.applied.length).toBe(applied + 1);
      expect(arrivals.length).toBe(sentBefore);
      expect(publicBalance(vault)).toBe(1_000n);
    });

    /* A company with these people admitted on a signer's device, and one month's run drawn over them as the device draws it. */
    const aPayrollWithBothKinds = async (people: readonly { name: string; amount: bigint; payee: Payee }[]) => {
      const drawnIn = await freshStore();
      const row: Asset = {
        code: TOKEN,
        symbol: 'tPAY',
        name: 'Test Pay',
        decimals: 0,
        ledger: { shielded: TOKEN, unshielded: TOKEN } as Asset['ledger'],
        enabled: true,
        sortOrder: 1
      };
      const registry = new StaticAssetRegistry([row]);
      const ledger = new SimulatedLedger(MidnightCommitments);
      const accounts = new AccountService(drawnIn, ledger, MidnightCommitments);
      const label = drawCompanyLabel();
      const created = await accounts.create(
        'Acme',
        [{ name: 'Ada', role: 'admin', userId: 'usr_founder' }],
        1,
        undefined,
        label
      );
      const here: CompanyHere = {
        accountId: created.account.id,
        viewingKey: created.viewingKey as Hex,
        label,
        registry,
        ...payingStateOf((await ledger.fetch(created.account.id, 0))!.sealedState, created.viewingKey as Hex)
      };
      const roster = people.map(({ name, amount, payee }) =>
        payeeHere(here, {
          name,
          email: `${name.toLowerCase()}@acme.example`,
          asset: TOKEN,
          baseAmount: amount,
          address: payee,
          payslipKey: newWrappingKeypair().publicKey,
          keyFrom: null
        })
      );
      const drawnAt = drawnIn.at(created.scope);
      const runId = await aRunDrawnHere(drawnAt, here, '2026-09', roster, null);
      return { run: openSealedRun((await drawnAt.read((r) => r.getRun(runId)))!, here.viewingKey), roster, here };
    };

    /** What a signer's device raises one leg of `run` from: its people's payments, its identity and the company's paying state. */
    const legInputsHere = (here: CompanyHere, run: PayrollRun, roster: readonly RosterEmployee[], leg: RunLeg) => {
      const paid = legEmployees(run, leg);
      return {
        accountId: here.accountId,
        runId: runIdForLeg(run, leg),
        payKeyEpoch: 0,
        facts: factsOfThePaid(paid, (id) => roster.find((p) => p.id === id), here.registry),
        pay: { key: here.payKey, records: payRecordsOf(run, paid) },
        asset: assetOfLeg(leg),
        form: formOfLeg(leg),
        leg
      };
    };

    /** One leg of the product's run, built by the product's own builder from the payroll service's own material, raised and approved on the account. */
    const aRaisedLeg = async (vault: Hex, inputs: ReturnType<typeof legInputsHere>, changeSeed: number) => {
      const token = inputs.asset as Hex;
      const amounts = inputs.facts.map((f) => f.amount);
      const run = buildRun(
        {
          accountId: inputs.accountId,
          runId: inputs.runId,
          payKeyEpoch: inputs.payKeyEpoch
        },
        inputs.facts,
        vaultDetails,
        inputs.pay,
        token
      );
      const now = BigInt(Math.floor(Date.now() / 1000));
      const window = { from: now - 600n, until: now + 3_600n };
      const c = change(0n, changeSeed);
      const idFrom = (leaves: Hex[], w: { from: bigint; until: bigint }) =>
        toHex(
          accountCircuits.proposalIdOf(
            accountCircuits.runPayload(
              fromHex(rootOfTestLeaves(leaves, amounts, fromHex(token))),
              BigInt(leaves.length),
              w.from,
              w.until,
              0n
            ),
            fromHex(vault),
            c.salt
          )
        );
      const id = idFrom(run.tree.leaves, window);
      const staged = {
        ...founder,
        assetId: c.asset,
        changeAmount: c.amount,
        changeBatchDigest: c.batch,
        proposalSalt: c.salt
      };
      /* The founding signer's raise is its own approval, which meets the vault's bar. */
      await callAccount(
        'propose',
        [
          ZERO_32,
          fromHex(run.tree.root),
          run.tree.payees,
          window.from,
          window.until,
          0n,
          true,
          fromHex(vault),
          now + 86_400n,
          raiseHeadOf(chain.held(company))
        ],
        staged
      );
      const paidNow = () =>
        new Set(
          run.tree.leaves.filter((leaf) =>
            accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(leaf)))
          )
        );
      const order = () => {
        const out = assemblePrivatePayments({
          order: {
            asset: token,
            form: inputs.form,
            vault,
            proposal: id,
            salt: toHex(c.salt),
            root: run.tree.root,
            payees: run.tree.payees,
            opensAt: window.from,
            closesAt: window.until
          },
          leaves: run.tree.leaves,
          window,
          idFrom,
          built: run,
          facts: inputs.facts,
          paid: paidNow()
        });
        if ('refusal' in out) throw new Error(out.refusal);
        return out.order;
      };
      return { order, leaves: run.tree.leaves as Hex[], leaf: run.tree.leaves[0]! as Hex };
    };

    /*
     * A payroll with both kinds of payee in one token, raised as two runs side by side by the product's own split, each
     * approved on its own: every person paid exactly once, privately from notes or publicly from the balance.
     */
    it('A PAYROLL WITH BOTH KINDS OF PAYEE IS TWO RUNS, AND EVERY PERSON IS PAID: THE PRIVATE RUN PRIVATELY, THE PUBLIC RUN PUBLICLY', async () => {
      const { vault } = await aFundedVault();
      /* The same token, held publicly too. */
      await holdingPublicly(vault, 1_000n, TOKEN);
      expect(publicBalance(vault, TOKEN)).toBe(1_000n);
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const privatePayee = payeeAddressFromKeys(
        { coinPublicKey: keys.coinPublicKey as Hex, encryptionPublicKey: keys.encryptionPublicKey as Hex },
        NET
      );
      const publicPayee = unshieldedPayeeFor(USER, NET);
      const mixed = [
        { payee: privatePayee, token: TOKEN, amount: 250n },
        { payee: publicPayee, token: TOKEN, amount: 100n }
      ];
      /* RED WHEN one run is built over both kinds of payee, so one approval covers two kinds of money. */
      expect(() =>
        buildRun(
          { accountId: ACCOUNT_ID, runId: 'run_both', payKeyEpoch: 0 },
          mixed,
          vaultDetails,
          payFor(mixed),
          TOKEN
        )
      ).toThrow(/^This run has both private and public payments/);

      /* ---- the product's split: one month's run, raised as one leg per form ---- */
      /* Robin hands over a public address; Dana and Eve private ones. */
      const aPrivateAddress = () => {
        const k = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
        return payeeAddressFromKeys(
          { coinPublicKey: k.coinPublicKey as Hex, encryptionPublicKey: k.encryptionPublicKey as Hex },
          NET
        );
      };
      const { run, roster, here } = await aPayrollWithBothKinds([
        { name: 'Robin', amount: 100n, payee: publicPayee },
        { name: 'Dana', amount: 250n, payee: aPrivateAddress() },
        { name: 'Eve', amount: 150n, payee: aPrivateAddress() }
      ]);
      const privately = runLegOf(TOKEN, 'shielded');
      const publicly = runLegOf(TOKEN, 'unshielded');
      const legs = legsOfRun(run).map((leg) => {
        const people = legEmployees(run, leg);
        return {
          leg,
          form: formOfLeg(leg),
          total: people.reduce((sum, e) => sum + e.amount, 0n),
          people: people.map((e) => e.id)
        };
      });
      /* RED WHEN the device draws a payroll with both kinds of payee as one run, or as anything but one leg per form. */
      expect(
        legs.map((l) => [l.leg, l.form, l.total]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      ).toEqual(
        [
          [privately, 'shielded', 400n],
          [publicly, 'unshielded', 100n]
        ].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      );
      /* RED WHEN somebody is on both legs, or on neither: paid twice, or never. */
      const onALeg = legs.flatMap((l) => l.people);
      expect(onALeg.slice().sort()).toEqual(run.employees.map((e) => e.id).sort());
      expect(new Set(onALeg).size).toBe(run.employees.length);
      const privateInputs = legInputsHere(here, run, roster, privately);
      const publicInputs = legInputsHere(here, run, roster, publicly);
      expect([privateInputs.facts.map((f) => f.payee.kind), publicInputs.facts.map((f) => f.payee.kind)]).toEqual([
        ['shielded', 'shielded'],
        ['unshielded']
      ]);
      expect(publicInputs.facts[0]!.payee.bech32).toBe(publicPayee.bech32);

      /* ---- each leg raised and approved on its own, and every payment of each paid ---- */
      const privateRun = await aRaisedLeg(vault, privateInputs, 51);
      const publicRun = await aRaisedLeg(vault, publicInputs, 52);
      expect([privateRun.order().payments.map((p) => p.kind), publicRun.order().payments.map((p) => p.kind)]).toEqual([
        ['shielded', 'shielded'],
        ['unshielded']
      ]);

      const before = chain.applied.length;
      const privateDoors = () => ({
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
      });
      for (let i = 0; i < 2; i += 1) {
        const priv = privateRun.order();
        const next = priv.payments.find((p) => !p.paid)!;
        await payPrivatelyFromCompanyVault(privateDoors(), { order: priv, payment: next });
      }
      const pub = publicRun.order();
      await payPubliclyFromCompanyVault(publicDoors(publicRun), { order: pub, payment: pub.payments[0]! });

      /* RED WHEN any payment of either run does not reach the chain, or the chain refuses it: three people, three payments. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
        [true, ''],
        [true, ''],
        [true, '']
      ]);
      /* RED WHEN anybody on the payroll is not recorded paid: every person is paid, each by their own run's leaf. */
      const account = accountLedgerOf(chain.held(company));
      expect(
        [...privateRun.leaves, ...publicRun.leaves].map((leaf) =>
          account.movements.member(accountCircuits.paidMovementOf(fromHex(leaf)))
        )
      ).toEqual([true, true, true]);
      expect([...privateRun.order().payments, ...publicRun.order().payments].map((p) => p.paid)).toEqual([
        true,
        true,
        true
      ]);
      /* The public run moved the vault's public balance of the token; the private run spent notes of it. */
      expect(publicBalance(vault, TOKEN)).toBe(900n);
      expect(vaultLedgerOf(chain.held(vault)).payments).toBe(3n);
      /* RED WHEN a person already paid can be paid again: the account refuses a second payment of the same leaf, and nothing lands. */
      const again = privateRun.order();
      await expect(
        payPrivatelyFromCompanyVault(privateDoors(), { order: again, payment: again.payments[0]! })
      ).rejects.toThrow();
      expect(chain.applied.length).toBe(before + 3);
    });
  }
);
