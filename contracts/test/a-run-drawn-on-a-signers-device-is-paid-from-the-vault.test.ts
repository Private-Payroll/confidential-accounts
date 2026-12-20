/** A payroll run drawn, raised and approved on a signer's device and paid from the company's vault through the routes the
 * page calls, with and without a spending policy on the vault; on the ledger's own state machine. */
import { randomBytes } from 'node:crypto';

import * as L from '@midnightntwrk/ledger-v9';
import { identityFromWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { spendingPolicyKeysOf } from 'vaults-web-shared/governed-call-builder.js';
import { openTheRoundHere } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { raisesARun } from 'vaults-web-shared/governed-call-wire.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import { payAnApprovedLeg } from 'vaults-web-shared/leg-paid-here.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import type { ChargeInFlight } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { chainReadThroughTheWallet, setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import { spendingPolicyHere } from 'vaults-web-shared/spending-policy-read-here.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { attestedIn, directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { depositIntoCompanyVault } from 'vaults-web-shared/vault-private-deposit.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { base64FromBytes } from '../../apps/wallet/src/chain/balance-for-page.js';
import {
  accountFieldsIn,
  paymentsInAccountState,
  rolesInAccountState
} from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { newStateBlinding, openAccount, sealState } from '../../src/core/account.js';
import { type Asset, StaticAssetRegistry } from '../../src/core/assets.js';
import { fromHex, type Hex, newWrappingKeypair, toHex } from '../../src/core/crypto.js';
import { signedFoundingState } from '../../src/core/founding-state.js';
import { newProposalId } from '../../src/core/proposal-filing.js';
import { openSealedRun } from '../../src/core/run-legs.js';
import type { PayrollRun, RosterEmployee } from '../../src/core/types.js';
import type { CompanyReads } from '../../src/db/company-at.js';
import { assetBlindingOf } from '../../src/midnight/commitments.js';
import { recordsKeypairFrom } from '../../src/midnight/company-nonce-secret.js';
import { buildRetryRun, buildRun, rootOfPayments } from '../../src/midnight/payout-tree.js';
import { companyRecordEntry } from '../../src/midnight/record-manifest.js';
import { type SealedCompanyRecord, signCompanyFiling } from '../../src/midnight/sealed-record-wire.js';
import { PaymentJournalInStore } from '../../src/midnight/vault-journal.js';
import { SealedNotePool } from '../../src/midnight/vault-pool.js';
import { accountAddressFrom } from '../../src/testing/branded-ids.js';
import { leavesOfTheContract, noRetirementOnChain } from '../../src/testing/directory-seats.js';
import { noOneOffsHere } from '../../src/testing/no-one-offs.js';
import { payeeAddressFromKeys } from '../../src/testing/payees.js';
import { anchoredOver, roundsOnATestChain } from '../../src/testing/record-tree-double.js';
import { vaultDetails } from '../../src/testing/vault-details.js';
import { viewOver } from '../../src/testing/writes-over-a-send.js';
import {
  ACCOUNT_ID,
  accountCircuits,
  accountLedgerOf,
  anAdminsSeat,
  asRuntime,
  aVaultPayingThroughThePage,
  hex,
  inFlightInMemory,
  LABEL,
  NET,
  paymentsInFlight,
  type ThisTest,
  TOKEN
} from './a-vault-paying-through-the-page.test-support.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { leafOfDevice, PAY_RECORD_KEY, raiseHeadOf, ZERO_32 } from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a run drawn on a signer's device was not paid from a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  "A RUN DRAWN ON A SIGNER'S DEVICE, PAID FROM A COMPANY VAULT [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const page = aVaultPayingThroughThePage();
    const {
      builder,
      accountZk,
      accountCompiled,
      service,
      pacing,
      api,
      enteredThrough,
      records,
      walletReads,
      signers,
      wallet,
      aFundedVault
    } = page;
    let chain: ThisTest['chain'];
    let companyAt: ThisTest['companyAt'];
    let companyScope: ThisTest['companyScope'];
    let companyRecords: ThisTest['companyRecords'];
    let viewingKey: ThisTest['viewingKey'];
    let company: ThisTest['company'];
    let words: ThisTest['words'];
    let me: ThisTest['me'];
    let founder: ThisTest['founder'];
    let signing: ThisTest['signing'];
    let wrapping: ThisTest['wrapping'];
    /* The company's records of every vault's spending policy, as the seats filed them. */
    let policyRecords: SealedCompanyRecord[] = [];
    /* The company's first state, as its founding seat signed it, made once per test. */
    let firstStateKept: ReturnType<typeof signedFoundingState> | undefined;
    beforeEach(() => {
      ({ chain, companyAt, companyScope, companyRecords, viewingKey, company, words, me, founder, signing, wrapping } =
        page.thisTest());
      policyRecords = [];
      firstStateKept = undefined;
    });

    /* A run drawn, raised and approved on a signer's device, and paid from the vault; the people the device believes are a stand-in. */
    const PAY_ROW: Asset = {
      code: TOKEN,
      symbol: 'tPAY',
      name: 'Test Pay',
      decimals: 0,
      ledger: { shielded: TOKEN, unshielded: TOKEN } as Asset['ledger'],
      enabled: true,
      sortOrder: 1
    };
    const aPersonPaidPrivately = (n: number, name: string, amount: bigint): RosterEmployee => {
      const k = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      return {
        id: `emp_${n}`,
        accountId: ACCOUNT_ID,
        name,
        email: `${name.toLowerCase()}@acme.example`,
        title: 'Eng',
        asset: TOKEN,
        baseAmount: amount,
        startDate: '2026-09-01',
        status: 'active',
        wrappingPublicKey: newWrappingKeypair().publicKey,
        handedOverBy: `usr_${n}`,
        admittedBy: 'ada',
        admittedAt: '2026-09-02T00:00:00.000Z',
        selfRaised: false,
        address: payeeAddressFromKeys(
          { coinPublicKey: k.coinPublicKey as Hex, encryptionPublicKey: k.encryptionPublicKey as Hex },
          NET
        )
      };
    };
    /* Where each proposal stands, as the wallet's indexer shows this file's chain to every device: each proposal the account holds, with its approvals. */
    const watching = roundsOnATestChain(async () => {
      const l = accountLedgerOf(chain.held(company));
      return [...l.proposals].map(([id]) => ({
        id: hex(id),
        approvals: Number(l.approvalCounts.lookup(id).read())
      }));
    });
    /** The company's records as the founding signer's device opens them: the directory, the people, the first state, the runs and proposals, and the wallet's read of the account. */
    const recordsHere = (
      people: readonly RosterEmployee[]
    ): CompanyRecordsHere & { proposals: () => ReturnType<CompanyReads['listProposals']> } => {
      const registry = new StaticAssetRegistry([PAY_ROW]);
      /* One first state per company: every device reads the same blinding the founding seat signed. */
      const firstState = (firstStateKept ??= signedFoundingState(
        ACCOUNT_ID,
        sealState({ entries: [] }, newStateBlinding(assetBlindingOf, toHex(PAY_RECORD_KEY)), viewingKey, 0),
        signing.secret
      ));
      /* Where this device keeps the heads its reads checked: what a raise seals and an approval is checked against. */
      const checkedHere = checkedHeadsInMemory();
      const directory: CompanyRecordsHere['directory'] = async (asked) =>
        directoryHere(
          {
            accountId: ACCOUNT_ID,
            label: LABEL,
            viewingKey,
            filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
            holders: async () => ({ ...(await walletReads()).holders, account: accountAddressFrom(company) }),
            attested: async () => attestedIn(openAccount((await companyAt.read((r) => r.getAccount()))!, viewingKey)),
            leaves: leavesOfTheContract,
            retiredOnChain: noRetirementOnChain,
            /* The company's records over the service's own manifest route, after the batch the founding device anchored. */
            anchored: anchoredOver(
              api,
              ACCOUNT_ID,
              undefined,
              undefined,
              {
                seat: hex(leafOfDevice(founder)),
                signingSecret: signing.secret as Hex,
                records: [firstState],
                committee: [committeeKeyFor(identityFromWords(words), LABEL)],
                directory: (await companyAt.read((r) => r.directoryFilingsOf())).slice(0, 1)
              },
              checkedHere
            )
          },
          asked
        );
      return {
        oneOffs: noOneOffsHere(),
        directory,
        people: async () => ({
          people: people.map((person) => ({ person, version: 1, handedOver: true })),
          notBelieved: [],
          notPayable: []
        }),
        state: async (id) => (id === '0' ? firstState : null),
        runs: async () => companyAt.read((r) => r.listRuns()),
        proposals: async () => companyAt.read((r) => r.listProposals()),
        /* The heads of the company's records this device checked: the raiser seals its latest, an approver approves over one of them. */
        checked: async () => {
          await directory();
          return checkedHere.read(ACCOUNT_ID);
        },
        roundsOnChain: watching,
        registry,
        roundIdentity: accountCircuits,
        payments: {
          payKeyCircuits: accountCircuits,
          paidOnceOf: accountCircuits.paidOnceOf,
          paidMovementOf: accountCircuits.paidMovementOf,
          /* What the person's own wallet reads off the account: the entries it holds, its open proposals, how many payments left. */
          read: async (entries) => paymentsInAccountState(accountLedgerOf(chain.held(company)), entries)
        },
        policy: async () => ({ threshold: 1, limitsByRole: {} }),
        /* Stand-in: the vault's spending-policy records are the list above; the account's map of roles is read by the wallet's own reader. */
        spendingPolicies: {
          versions: async (id) => policyRecords.filter((r) => r.id === id),
          /* Filed as the product's records mount files one: kept, then entered in the company's records by this device's seat. */
          file: async (rec) => {
            const signed = signCompanyFiling(rec, signing.secret as Hex);
            policyRecords = [...policyRecords, signed];
            await companyRecords.under(companyScope).put(signed);
            await enteredThrough().enter([companyRecordEntry(signed)]);
          },
          me: { signerId: hex(leafOfDevice(founder)), wrappingSecret: recordsKeypairFrom(me.companyKey).secret as Hex },
          keys: async (input) => spendingPolicyKeysOf({ accountPure: accountCircuits }, input),
          grantReaders: async () => [],
          onChain: chainReadThroughTheWallet(async (asked) => ({
            roles: rolesInAccountState(await accountFieldsIn(chain.held(company).serialize()), asked)
          }))
        }
      };
    };
    /** The founding signer's device raising a leg: the proving is the account's own call, built from their private state with the device's order. */
    const raisingOn = (here: ReturnType<typeof recordsHere>): LegRaiseDoors => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({ account: company, blockHash: 'b1'.repeat(32), accountState: '', parameters: '' })
      },
      builder: {
        governedCall: async ({ order, opened }) => {
          if (!raisesARun(order)) throw new Error('this device raises only a run here');
          const { raiseBy } = opened;
          if (raiseBy === undefined) throw new Error('a run is raised only by the time its record names');
          const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
          const staged = {
            ...founder,
            assetId: fromHex(order.half.assetId),
            assetBlinding: fromHex(order.half.assetBlinding),
            changeAmount: BigInt(order.half.changeAmount),
            changeBatchDigest: fromHex(order.half.changeBatchDigest),
            proposalSalt: fromHex(order.half.proposalSalt)
          };
          const built = await callsTheProductBuilds().buildCall(
            accountZk,
            {
              compiledContract: accountCompiled,
              circuitId: 'propose',
              contractAddress: company,
              coinPublicKey: keys.coinPublicKey,
              network: NET,
              read: readFrom(asRuntime(chain.held(company))),
              initialPrivateState: staged,
              args: [
                ZERO_32,
                fromHex(order.run.root),
                BigInt(order.run.payees),
                BigInt(order.run.opensAt),
                BigInt(order.run.closesAt),
                BigInt(order.run.required ?? '0'),
                true,
                fromHex(order.run.vault),
                BigInt(raiseBy),
                raiseHeadOf(chain.held(company))
              ]
            },
            keys.encryptionPublicKey
          );
          return { tx: base64FromBytes(built.private.unprovenTx.serialize()) };
        }
      },
      material: { signingSecret: signing.secret as Hex, blinding: hex(founder.blinding) as Hex },
      accountId: ACCOUNT_ID,
      records: here,
      holdings: { held: async () => ({ of: 'held', amount: 1n << 100n }), fits: async () => ({ of: 'fits' }) },
      filing: {
        seat: hex(leafOfDevice(founder)),
        keyEpoch: 0,
        salt: () => toHex(new Uint8Array(randomBytes(32))),
        newId: () => newProposalId()
      },
      company: { account: company, label: LABEL },
      runs: {
        detailsOf: vaultDetails,
        runPayload: accountCircuits.runPayload,
        proposalIdOf: accountCircuits.proposalIdOf,
        noVault: accountCircuits.noVault,
        retrySaltOf: accountCircuits.retrySaltOf,
        buildRun,
        buildRetryRun,
        rootOfPayments
      },
      assets: here.registry!,
      waitMs: 50,
      everyMs: 10,
      sleep: async () => undefined,
      /* The filings entered where this file watches them, and the anchor recorded, never proved here. */
      recorded: { entered: enteredThrough(), anchor: async () => ({ anchored: 0, head: '00'.repeat(32) }) }
    });

    it(
      "A RUN DRAWN AND RAISED ON A SIGNER'S DEVICE AND APPROVED BY THE BAR IS PAID FROM THE VAULT, MERGING FIRST FOR THE PERSON NO TWO NOTES COVER: EVERY PERSON RECORDED PAID, EVERY STEP JOURNALLED, AND PAYING AGAIN PAYS NOBODY",
      { timeout: 90_000 },
      async () => {
        const { vault } = await aFundedVault();
        const doors = {
          ...pacing,
          service,
          me,
          myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
          signers,
          records,
          account: readAccountAddress(company)!,
          onChain: walletReads,
          builder: builder(),
          inFlight: paymentsInFlight(),
          seatHere: anAdminsSeat,
          filer: signing.publicKey,
          paidYet: async () => null
        };
        /* The vault holds 1,000, 500 and 400: no two of them cover 1,600. */
        for (const value of [500n, 400n])
          await depositIntoCompanyVault(
            { ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
            vault,
            { token: TOKEN, value }
          );
        const people = [aPersonPaidPrivately(1, 'Dana', 1_600n), aPersonPaidPrivately(2, 'Eve', 250n)];
        const here = recordsHere(people);

        /* ---- drawn on the device and filed signed by its seat ---- */
        const drawn: PayrollRun = await drawRunHere(
          {
            view: viewOver(api, ACCOUNT_ID),
            accountId: ACCOUNT_ID,
            viewingKey,
            keyEpoch: 0,
            signingSecret: signing.secret as Hex,
            company: { account: company, label: LABEL },
            records: here,
            by: 'ada',
            registry: here.registry!,
            entered: enteredThrough()
          },
          { period: '2026-10' }
        );
        /* ---- raised on the device, and the chain holds it ---- */
        const now = Math.floor(Date.now() / 1000);
        const round = await raiseRunOnDevice(raisingOn(here), {
          runId: drawn.id,
          viewingKey,
          vault,
          opensAt: String(now - 600),
          closesAt: String(now + 3_600)
        });
        expect(round.raisedAt, 'RED WHEN: the raise the device built does not reach the chain').toBeTruthy();
        /* ---- approved by the bar: the founding signer's raise is its approval; the approving device opens it and runs every raise check ---- */
        const proposal = (await companyAt.read((r) => r.getProposal(round.id)))!;
        await expect(
          openTheRoundHere(
            {
              ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
              sealedProposals: async () => companyAt.read((r) => r.listProposals())
            },
            ACCOUNT_ID,
            round.id,
            viewingKey,
            false,
            here
          )
        ).resolves.toMatchObject({ vault, chainId: proposal.chainId });

        /* ---- paid from the vault by one function, from what the device made of the records ---- */
        const paidAmong = async (leaves: readonly Hex[]) => {
          const l = accountLedgerOf(chain.held(company));
          return {
            known: true,
            paid: leaves.filter((leaf) => l.movements.member(accountCircuits.paidMovementOf(fromHex(leaf))))
          };
        };
        const leg = {
          records: here,
          accountId: ACCOUNT_ID,
          runId: drawn.id,
          viewingKey,
          deps: {
            detailsOf: vaultDetails,
            runPayload: accountCircuits.runPayload,
            proposalIdOf: accountCircuits.proposalIdOf,
            paidAmong
          }
        };
        const before = chain.applied.length;
        const done = await payAnApprovedLeg(doors, leg);

        /* RED WHEN: the person no two notes cover is refused, or paid before the merge that covers them. */
        expect(done.steps.map((st) => st.kind)).toEqual(['merge', 'payment', 'payment']);
        expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
          [true, ''],
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: anybody on the run is not recorded paid by the account: each leaf the device made, recorded once. */
        expect([...done.paid].sort()).toEqual([0, 1]);
        const raised = openSealedRun(
          (await companyAt.read((r) => r.listRuns())).find((r) => r.id === drawn.id)!,
          viewingKey
        );
        const leaves = Object.values(raised.payout ?? {}).flatMap((l) => [...l!.leaves]);
        expect(leaves).toHaveLength(2);
        expect((await paidAmong(leaves as Hex[])).paid).toEqual(leaves);
        /* RED WHEN: a step is sent without being written down first: the merge as a merge, then each person's payment. */
        const journal = await new PaymentJournalInStore(
          records('payment-journal'),
          vault,
          { id: me.signerId, wrappingSecret: wrapping.secret },
          signers
        ).open();
        expect(journal.attempts.map((a) => [a.step, a.amount])).toEqual([
          ['merge', 0n],
          ['payment', 1_600n],
          ['payment', 250n]
        ]);
        /* The pool follows the chain: one note left, worth what nobody was paid. */
        const pool = await new SealedNotePool(
          records('pool'),
          { signerId: me.signerId, wrappingSecret: wrapping.secret },
          signers
        ).load(vault);
        expect(pool.notes.map((n) => n.value)).toEqual([50n]);

        /* ---- paying again pays nobody ---- */
        const again = await payAnApprovedLeg(doors, leg);
        /* RED WHEN: a person the account records paid is paid, or anything is sent, a second time. */
        expect(again).toMatchObject({ paid: [], sentNotNamed: [], alreadyPaid: [0, 1], steps: [] });
        expect(chain.applied.length).toBe(before + 3);
      }
    );

    /* A vault's spending policy set from a device, and runs from that vault raised, approved, charged and paid. */
    const DAY = 86_400n;
    /* Four bands of one approval each - the company has one signer - a limit of 2,000 a period, and a period ending in two hours. */
    const policyTermsAt = (now: bigint) => ({
      bands: ['1000', '10000', '100000', '1000000'].map((ceiling) => ({ ceiling, approvals: '1' })),
      periodLimit: '2000',
      periodStart: String(now + 7_200n - 30n * DAY),
      periodLength: String(30n * DAY)
    });
    /** The founding signer's device setting a policy: the governance doors over the product's routes and this chain. */
    const governingOn = (here: ReturnType<typeof recordsHere>) => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({
          account: company,
          blockHash: '00'.repeat(32),
          accountState: base64FromBytes(chain.held(company).serialize()),
          parameters: base64FromBytes(L.LedgerParameters.initialParameters().serialize())
        }),
        sealedProposals: async () => companyAt.read((r) => r.listProposals())
      },
      builder: builder(),
      material: { signingSecret: hex(founder.secretKey), blinding: hex(founder.blinding), scope: hex(founder.scope) },
      accountId: ACCOUNT_ID,
      records: here,
      filing: {
        seat: hex(leafOfDevice(founder)),
        keyEpoch: 0,
        salt: () => toHex(new Uint8Array(randomBytes(32))),
        newId: () => newProposalId(),
        entered: enteredThrough()
      },
      approvers: pacing.approvers,
      vaultName: (v: Hex) => v,
      sleep: async () => undefined,
      waitMs: 50,
      everyMs: 1
    });
    /** A second device of the signer: its own worker, its own reads, its own store for a charge on its way, and the routes. */
    const aSecondDevice = () => ({
      ...pacing,
      service,
      me,
      myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
      signers,
      records,
      account: readAccountAddress(company)!,
      onChain: walletReads,
      builder: builder(),
      inFlight: paymentsInFlight(),
      seatHere: anAdminsSeat,
      paidYet: async () => null,
      charge: (id: string, body: { tx: string; filer: string }) =>
        governedCallServiceThrough(viewOver(api, ACCOUNT_ID)).charge!(id, body),
      filer: signing.publicKey,
      chargesInFlight: sealedOnThisDevice<ChargeInFlight>(
        inFlightRecordsInMemory(),
        { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
        'charge'
      )
    });
    const paidAmongNow = async (leaves: readonly Hex[]) => {
      const l = accountLedgerOf(chain.held(company));
      return {
        known: true,
        paid: leaves.filter((leaf) => l.movements.member(accountCircuits.paidMovementOf(fromHex(leaf))))
      };
    };
    /** A run drawn on the founding signer's device for `people` and raised there in `[opensAt, closesAt)`. */
    const drawnAndRaised = async (
      people: readonly RosterEmployee[],
      period: string,
      vault: Hex,
      opensAt: bigint,
      closesAt: bigint
    ) => {
      const here = recordsHere(people);
      const drawn: PayrollRun = await drawRunHere(
        {
          view: viewOver(api, ACCOUNT_ID),
          accountId: ACCOUNT_ID,
          viewingKey,
          keyEpoch: 0,
          signingSecret: signing.secret as Hex,
          company: { account: company, label: LABEL },
          records: here,
          by: 'ada',
          registry: here.registry!,
          entered: enteredThrough()
        },
        { period }
      );
      const round = raiseRunOnDevice(raisingOn(here), {
        runId: drawn.id,
        viewingKey,
        vault,
        opensAt: String(opensAt),
        closesAt: String(closesAt)
      });
      return { drawn, round };
    };
    /** Approved: the founding signer's raise met the bar; the approving device still opens it and runs every raise check. */
    const approved = async (roundId: string, here: CompanyRecordsHere, vault: Hex) => {
      const proposal = (await companyAt.read((r) => r.getProposal(roundId)))!;
      const opened = await openTheRoundHere(
        {
          ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
          sealedProposals: async () => companyAt.read((r) => r.listProposals())
        },
        ACCOUNT_ID,
        roundId,
        viewingKey,
        false,
        here
      );
      expect(toHex(accountCircuits.proposalIdOf(fromHex(opened.digest), fromHex(vault), fromHex(opened.salt)))).toBe(
        proposal.chainId.toLowerCase()
      );
      return proposal;
    };

    it(
      "A SPENDING POLICY SET FROM ONE DEVICE: A RUN RAISED AT ITS BAND, APPROVED, CHARGED ON A SECOND DEVICE THAT DID NOT SET IT, AND PAID; A RUN ACROSS THE PERIOD'S END REFUSED AT RAISE, AND A RUN PAST THE PERIOD'S LIMIT REFUSED BEFORE ANY FEE",
      /* Its own time: every step is a proven call on the real ledger, past the suite's default while other files run beside it. */
      { timeout: 90_000 },
      async () => {
        const { vault } = await aFundedVault();
        const now = BigInt(Math.floor(Date.now() / 1000));
        const dana = aPersonPaidPrivately(1, 'Dana', 600n);
        const fay = aPersonPaidPrivately(3, 'Fay', 1_500n);

        /* ---- the policy, set from the founding signer's device: raised, approved and carried out through the routes ---- */
        const set = await setSpendingPolicyOnDevice(governingOn(recordsHere([dana])), {
          viewingKey,
          vault,
          asset: TOKEN,
          terms: policyTermsAt(now)
        });
        /* RED WHEN: a policy cannot be set from a device - nothing in the product would write one. */
        expect(set.state).toBe('done');
        /* The second device reads it from the company's records and the chain, having set nothing. */
        const second = recordsHere([dana, fay]);
        const read = await spendingPolicyHere(
          { records: second, accountId: ACCOUNT_ID, viewingKey },
          { vault, asset: TOKEN }
        );
        /* RED WHEN: the record the setting device filed cannot be opened on another device against what the chain holds. */
        expect(read.state).toBe('set');

        /* ---- a run of 600, raised at its band ---- */
        const first = await drawnAndRaised([dana], '2026-10', vault, now - 600n, now + 3_600n);
        const round = await first.round;
        const raised = openSealedRun(
          (await companyAt.read((r) => r.listRuns())).find((r) => r.id === first.drawn.id)!,
          viewingKey
        );
        const leg = Object.values(raised.payout ?? {})[0]!;
        /* RED WHEN: a run from a policy vault is raised needing no approvals of its band (the charge then refuses it). */
        expect(leg.required).toBe(1n);
        expect((await companyAt.read((r) => r.getProposal(round.id)))!.digest).toBe(
          hex(accountCircuits.runPayload(fromHex(leg.root), leg.payees, leg.opensAt, leg.closesAt, 1n))
        );
        await approved(round.id, second, vault);

        /* ---- charged and paid on the second device ---- */
        const device = aSecondDevice();
        const legHere = {
          records: second,
          accountId: ACCOUNT_ID,
          runId: first.drawn.id,
          viewingKey,
          deps: {
            detailsOf: vaultDetails,
            runPayload: accountCircuits.runPayload,
            proposalIdOf: accountCircuits.proposalIdOf,
            paidAmong: paidAmongNow
          }
        };
        const before = chain.applied.length;
        const done = await payAnApprovedLeg(device, legHere);
        /* RED WHEN: a run from a policy vault is paid without being charged, or charged after its payment. */
        expect(done.steps.map((st) => st.kind)).toEqual(['charge', 'payment']);
        expect(done.steps[0]).toEqual({ kind: 'charge', spentBefore: 0n });
        expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
          [true, ''],
          [true, '']
        ]);
        expect(done.paid).toEqual([0]);
        expect((await paidAmongNow([...leg.leaves] as Hex[])).paid).toEqual([...leg.leaves]);
        /* Paying again charges nothing and pays nobody. */
        const again = await payAnApprovedLeg(aSecondDevice(), legHere);
        /* RED WHEN: paying a run that has paid everybody sends anything - a charge the chain refuses after a fee, or a payment. */
        expect(again).toMatchObject({ paid: [], steps: [] });
        expect(chain.applied.length).toBe(before + 2);

        /* ---- a run whose window crosses the period's end is refused at raise ---- */
        const filed = (await companyAt.read((r) => r.listProposals())).length;
        const across = await drawnAndRaised([fay], '2026-11', vault, now - 600n, now + 10_000n);
        /* RED WHEN: a run whose window lies in no single period is raised - its approvals and fees are spent on a run no charge can clear. */
        await expect(across.round).rejects.toThrow(/period/u);
        expect((await companyAt.read((r) => r.listProposals())).length).toBe(filed);
        expect(chain.applied.length).toBe(before + 2);

        /* ---- a run that takes the period past its limit is refused before any fee ---- */
        await depositIntoCompanyVault(
          { ...aSecondDevice(), company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
          vault,
          { token: TOKEN, value: 2_000n }
        );
        const past = await drawnAndRaised([fay], '2026-12', vault, now - 600n, now + 3_600n);
        const pastRound = await past.round;
        await approved(pastRound.id, second, vault);
        const sentBefore = chain.applied.length;
        /* RED WHEN: a run past the period's limit is charged or paid - the chain refuses the charge after a fee, or the vault pays past its limit. */
        await expect(payAnApprovedLeg(aSecondDevice(), { ...legHere, runId: past.drawn.id })).rejects.toThrow(
          /past its limit for the period/u
        );
        expect(chain.applied.length).toBe(sentBefore);
      }
    );
  }
);
