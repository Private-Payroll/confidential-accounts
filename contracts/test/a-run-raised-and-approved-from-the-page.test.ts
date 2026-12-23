/**
 * A payroll run raised and approved from a signer's device, through the page's worker client and the worker's own
 * handler, read by the service's own check and applied by the ledger's own state machine. No proof is made.
 */
import { randomBytes } from 'node:crypto';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { buildRun, type PaymentFacts } from 'vaults-core/midnight/payout-tree.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor, payFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { refusalForProven } from 'vaults-core/wiring/proven-submission.js';
import { paymentsInAccountState } from 'vaults-wallet/chain/company-label-on-chain';
import type { GovernedCallOrder, OpenedRound, SignerMaterial } from 'vaults-web-shared/governed-call-builder.js';
import { paymentEntriesOf } from 'vaults-web-shared/payment-entries.js';
import { workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { type AccountCallChainOnTheWire } from 'vaults-web-shared/vault-worker-client.js';
import type { RunMadeHere } from 'vaults-web-shared/what-this-device-made.js';
import { beforeEach, describe, expect, it } from 'vitest';

import * as accountModule from '../managed/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { Chain } from './a-chain-of-one-transaction-a-block.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { accountDeployOf, change, PAY_RECORD_KEY, privateStateFor } from './simulator.js';
import { callsBuiltBy } from './the-calls-the-product-builds.js';

const NET = 'undeployed';
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
const accountLedgerOf = (state: { serialize(): Uint8Array }) => accountModule.ledger(asRuntime(state).data);
const circuits = accountModule.pureCircuits;
/* Every circuit of the account and of the vault has its verifier key on disk, and each is the key this build compiled. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(`  NOT CHECKED HERE: a run was not raised and approved from a device, because ${KEYS.why}`);
}

describe.skipIf(!KEYS_ON_DISK)(
  "A PAYROLL RUN RAISED AND APPROVED FROM THE SIGNER'S OWN DEVICE [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    let chain: Chain;
    let company: string;
    let founder: AccountPrivateState;
    let asked: string[];
    let handed: AccountPrivateState[];

    const accountZk = new NodeZkConfigProvider(new URL('../managed', import.meta.url).pathname);
    const accountCompiled = CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    );

    /**
     * The call builders the worker is given: any name but the one value builder throws (a private-state store among
     * them), and each record handed to that one is kept to be read after.
     */
    const onlyTheValueBuilder = () =>
      new Proxy(contracts, {
        get: (_t, name) => {
          asked.push(String(name));
          if (name !== 'createUnprovenCallTxFromInitialStates') throw new Error(`the builder reached ${String(name)}`);
          return async (zk: unknown, options: { initialPrivateState: AccountPrivateState }, ...rest: unknown[]) => {
            handed.push(options.initialPrivateState);
            return Reflect.apply(contracts.createUnprovenCallTxFromInitialStates, contracts, [zk, options, ...rest]);
          };
        }
      });

    /** What a signer's device opens from the company's records for each run written down, handed to every call as the page does. */
    const opened = new Map<string, OpenedRound>();
    /* Who is already paid and the pay key epochs, as the signer's own wallet reads them: the wallet's own parser, over the chain's bytes. */
    const walletRead = (made: RunMadeHere): RunMadeHere => {
      const entries = paymentEntriesOf(made, circuits.paidOnceOf);
      const read = paymentsInAccountState(accountLedgerOf(chain.contract(company)), entries);
      return {
        ...made,
        wallet: {
          payKeyCommitments: [...read.payKeyCommitments],
          asked: entries,
          held: [...read.held],
          heldBefore: [...read.heldBefore],
          openRounds: [...read.openRounds],
          entries: read.entries
        }
      };
    };
    const openedFor = (order: GovernedCallOrder): OpenedRound => {
      const { half, made, ...record } = opened.get(order.proposal)!;
      /* A run is raised as this device made it again, with every round the company's records hold to check the chain against. */
      const raising = { period: '2026-09', knownRounds: [...opened.keys()], knownLeaves: [], knownNonces: [] };
      return order.circuit === 'propose'
        ? /* A raise carries the deadline its record would: a day after it is written down. */
          {
            ...record,
            half: half!,
            raiseBy: String(Math.floor(Date.now() / 1000) + 86_400),
            ...(made?.kind !== 'payroll' ? {} : { made: walletRead({ ...made, raising }) })
          }
        : { ...record, ...(made === undefined ? {} : { made: made.kind === 'payroll' ? walletRead(made) : made }) };
    };

    const builder = () => {
      const deps = async () =>
        workerDepsWith({
          contracts: callsBuiltBy(onlyTheValueBuilder()),
          accountCompiled,
          accountZkConfig: accountZk,
          vaultDetails,
          /* No proof is made here: what the chain is handed is the unproven call. */
          prove: async (unproven: Provable) => unproven
        });
      const client = aWorkerInThisProcess(deps, NET);
      return {
        governedCall: (input: Omit<Parameters<typeof client.governedCall>[0], 'opened'>) =>
          client.governedCall({ ...input, opened: openedFor(input.order) }),
        client
      };
    };

    /** The account as the chain holds it now, the way the service hands it over. */
    const callState = (): AccountCallChainOnTheWire => ({
      blockHash: '00'.repeat(32),
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });

    /** The signer's material, in the shape the keyring holds it. */
    const keyringOf = (s: AccountPrivateState): SignerMaterial => ({
      signingSecret: hex(s.secretKey),
      blinding: hex(s.blinding),
      scope: hex(s.scope)
    });

    /** What the device sent, read by the service's own reader and check, then applied. */
    const send = (tx: string) => {
      const read = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        Buffer.from(tx, 'base64')
      );
      const refusal = refusalForProven(read, company);
      if (refusal !== null) throw new Error(`the service refused it: ${refusal}`);
      return chain.apply(read);
    };

    /** A run's order and the id the chain will hold it under. */
    const aRun = (seed: number) => {
      /* The head of the company's records is random here and marked checked: this file proves the call built from it. */
      const vouched = { head: hex(new Uint8Array(randomBytes(32))), r: hex(new Uint8Array(randomBytes(32))) };
      const c = {
        ...change(BigInt(1_000 + seed), seed),
        salt: circuits.retrySaltOf(NO_LEG(), Buffer.from(vouchedFreshOf(vouched.head, vouched.r), 'hex'))
      };
      const now = BigInt(Math.floor(Date.now() / 1000));
      /* A real run, as the approving device makes it again: three payees, from a payout seed and the pay-record key. */
      const facts: PaymentFacts[] = [0, 1, 2].map((i) => ({
        payee: payeeFor(`a${i + 1}`.repeat(32), NET),
        token: TEST_TOKEN,
        amount: BigInt(100 + seed + i)
      }));
      const pay = payFor(facts, { key: hex(PAY_RECORD_KEY), people: ['p1', 'p2', 'p3'] });
      const identity = { accountId: 'acc_page', runId: `run_${seed}`, payKeyEpoch: 0 };
      const tree = buildRun(identity, facts, vaultDetails, pay, TEST_TOKEN).tree;
      const run = {
        root: tree.root,
        payees: String(tree.payees),
        opensAt: String(now - 60n),
        closesAt: String(now + 3_600n),
        vault: hex(new Uint8Array(randomBytes(32)))
      };
      const made: RunMadeHere = {
        kind: 'payroll',
        payKeys: [pay.key],
        identity,
        facts,
        records: pay.records,
        asset: TEST_TOKEN,
        opensAt: run.opensAt,
        closesAt: run.closesAt,
        required: '0'
      };
      const payload = circuits.runPayload(
        Buffer.from(run.root, 'hex'),
        3n,
        BigInt(run.opensAt),
        BigInt(run.closesAt),
        0n
      );
      const id = hex(circuits.proposalIdOf(payload, Buffer.from(run.vault, 'hex'), c.salt));
      const order: GovernedCallOrder = {
        circuit: 'propose',
        run,
        proposal: id,
        half: {
          assetId: hex(c.asset),
          assetBlinding: hex(founder.assetBlinding),
          proposalSalt: hex(c.salt),
          changeAmount: c.amount.toString(),
          changeBatchDigest: hex(c.batch)
        }
      };
      opened.set(id, {
        chainId: id,
        digest: hex(payload),
        vault: run.vault,
        salt: hex(c.salt),
        summary: '',
        half: { assetId: hex(c.asset), changeAmount: c.amount.toString(), changeBatchDigest: hex(c.batch) },
        made,
        vouched: { ...vouched, checkedHere: true }
      });
      return { order, id, made };
    };
    const ledgerNow = () => accountLedgerOf(chain.contract(company));
    const approvalsOf = (id: string): bigint | null => {
      const l = ledgerNow();
      const key = Buffer.from(id, 'hex');
      return l.approvalCounts.member(key) ? l.approvalCounts.lookup(key).read() : null;
    };

    beforeEach(async () => {
      chain = new Chain(NET);
      asked = [];
      handed = [];
      founder = privateStateFor(1);
      const deploy = await accountDeployOf(founder);
      const seeded = chain.apply(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy)
        )
      );
      if (!seeded.ok) throw new Error(`the company account was not deployed: ${seeded.error}`);
      company = String(deploy.address).toLowerCase();
    });

    it('A RUN IS RAISED FROM THE DEVICE AND THE CHAIN HOLDS IT UNDER THE ID ITS OWN PARTS MAKE', async () => {
      const run = aRun(1);
      const built = await builder().governedCall({
        account: company,
        order: run.order,
        material: keyringOf(founder),
        chain: callState()
      });
      /* RED WHEN: the builder drops the salt or the vault from the call, or builds another branch - the id then differs. */
      expect(send(built.tx)).toEqual({ ok: true, error: '' });
      expect(ledgerNow().proposals.member(Buffer.from(run.id, 'hex'))).toBe(true);
      /* RED WHEN: the raise stops counting a raiser who may approve on the run's vault. */
      expect(approvalsOf(run.id)).toBe(1n);
    });

    it("AND THE RAISE IS THE RAISER'S APPROVAL: THE CHAIN COUNTS ONE, AND A SECOND ONE FROM THE SAME SIGNER IS REFUSED", async () => {
      const run = aRun(2);
      const b = builder();
      expect(
        send(
          (
            await b.governedCall({
              account: company,
              order: run.order,
              material: keyringOf(founder),
              chain: callState()
            })
          ).tx
        ).ok
      ).toBe(true);
      const approve: GovernedCallOrder = { circuit: 'approve', proposal: run.id };
      expect(approvalsOf(run.id)).toBe(1n);
      /* The contract's own duplicate guard, reached from the device's own build: the raise spent this signer's nullifier. */
      await expect(
        b.governedCall({ account: company, order: approve, material: keyringOf(founder), chain: callState() })
      ).rejects.toThrow(/already approved/u);
    });

    it('AN APPROVAL IS NOT BUILT FOR A RUN OTHER THAN THE ONE THIS DEVICE MADE AGAIN, READ AGAINST THE CHAIN ITSELF', async () => {
      const run = aRun(5);
      const b = builder();
      expect(
        send(
          (
            await b.governedCall({
              account: company,
              order: run.order,
              material: keyringOf(founder),
              chain: callState()
            })
          ).tx
        ).ok
      ).toBe(true);
      const approve: GovernedCallOrder = { circuit: 'approve', proposal: run.id };
      const honest = opened.get(run.id)!;
      const others: [string, RunMadeHere, RegExp][] = [
        [
          'another amount',
          { ...run.made, facts: run.made.facts.map((f, i) => (i === 0 ? { ...f, amount: f.amount + 1n } : f)) },
          /is not what this device rebuilt/u
        ],
        [
          'a pay-record key the company did not commit to',
          { ...run.made, payKeys: ['5b'.repeat(32)] },
          /a pay key that the chain does not hold/u
        ]
      ];
      for (const [why, made, says] of others) {
        opened.set(run.id, { ...honest, made });
        /* RED WHEN: the worker proves an approval of a run it did not make again, or under a pay-record key the chain lacks. */
        await expect(
          b.governedCall({ account: company, order: approve, material: keyringOf(founder), chain: callState() }),
          why
        ).rejects.toThrow(says);
      }
      expect(approvalsOf(run.id)).toBe(1n);
      opened.set(run.id, honest);
      /* RED WHEN: the device refuses the run it made, read against the chain: only the contract may refuse, as a second approval. */
      await expect(
        b.governedCall({ account: company, order: approve, material: keyringOf(founder), chain: callState() })
      ).rejects.toThrow(/already approved/u);
      expect(approvalsOf(run.id)).toBe(1n);
    });

    it('FOUR GOVERNED CALLS IN A ROW THROUGH ONE CLIENT EACH LAND AS THEMSELVES: nothing one call staged is seen, or put back, by the next', async () => {
      const b = builder();
      const first = aRun(3);
      const second = aRun(4);
      const third = aRun(9);
      const fourth = aRun(10);
      for (const order of [first.order, second.order, third.order, fourth.order]) {
        const built = await b.governedCall({
          account: company,
          order,
          material: keyringOf(founder),
          chain: callState()
        });
        expect(send(built.tx).ok).toBe(true);
      }
      /* RED WHEN: a record is kept between calls and the second raise is built with the first's salt - its id is then wrong. */
      expect(first.id).not.toBe(second.id);
      expect(approvalsOf(first.id)).toBe(1n);
      expect(approvalsOf(second.id)).toBe(1n);
      expect(new Set([first.id, second.id, third.id, fourth.id]).size).toBe(4);
      /* Four calls, four records, none of them the same object. */
      expect(handed).toHaveLength(4);
      expect(new Set(handed).size).toBe(4);
    });

    it("REACHES ONE CALL BUILDER AND NO PRIVATE-STATE STORE, AND OVERWRITES THE SIGNER'S THREE WHEN THE CALL IS DONE", async () => {
      const run = aRun(5);
      await builder().governedCall({
        account: company,
        order: run.order,
        material: keyringOf(founder),
        chain: callState()
      });
      /* RED WHEN: the worker is given, or reaches for, any other entry point of the package. */
      expect(new Set(asked)).toEqual(new Set(['createUnprovenCallTxFromInitialStates']));
      /* RED WHEN: the record keeps the signer's key after the call. */
      const [record] = handed;
      expect(record!.secretKey.every((x) => x === 0)).toBe(true);
      expect(record!.blinding.every((x) => x === 0)).toBe(true);
      expect(record!.scope.every((x) => x === 0)).toBe(true);
      /* And the keyring's own values are untouched: the record was composed from copies. */
      expect(keyringOf(founder).signingSecret).not.toBe('00'.repeat(32));
    });

    it('KEY MATERIAL SAVED BEFORE SCOPES WERE RECORDED IS REFUSED BY NAME, BEFORE ANYTHING IS BUILT', async () => {
      const run = aRun(6);
      const { scope: _none, ...beforeScopes } = keyringOf(founder);
      /* RED WHEN: the absence is read as some value - the build is then reached and fails as "not a signer", or worse, lands. */
      await expect(
        builder().governedCall({ account: company, order: run.order, material: beforeScopes, chain: callState() })
      ).rejects.toThrow(/written before vault scopes were recorded/u);
      expect(handed).toHaveLength(0);
    });

    it('AND A SCOPE READ AS THIRTY-TWO ZERO BYTES IS NOT A SIGNER: this is the failure the refusal above stands in front of', async () => {
      const run = aRun(7);
      /* RED WHEN: a zero scope proves membership - the refusal above would then be protecting nothing. */
      await expect(
        builder().governedCall({
          account: company,
          order: run.order,
          material: { ...keyringOf(founder), scope: '00'.repeat(32) },
          chain: callState()
        })
      ).rejects.toThrow(/not a signer/u);
      expect(ledgerNow().proposals.member(Buffer.from(run.id, 'hex'))).toBe(false);
    });

    it('SOMEBODY WHO IS NOT A SIGNER CANNOT RAISE, AND A PROPOSAL THAT IS NOT OPEN CANNOT BE APPROVED', async () => {
      const run = aRun(8);
      await expect(
        builder().governedCall({
          account: company,
          order: run.order,
          material: keyringOf(privateStateFor(9)),
          chain: callState()
        })
      ).rejects.toThrow(/not a signer/u);
      await expect(
        builder().governedCall({
          account: company,
          order: { circuit: 'approve', proposal: run.id },
          material: keyringOf(founder),
          chain: callState()
        })
      ).rejects.toThrow(/no open proposal/u);
    });
  }
);
