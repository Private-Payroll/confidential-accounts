/* A vault's spending policy and the approvals a policy change needs, set and opened on signers' devices, and an approved
 * run charged to its period on a device. No proof is made; the company's service is an object in this file. */

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { holdersInAccountState } from 'midnight-identity/profile/account-state';
import { assetIdHex } from 'vaults-core/core/assets.js';
import { canonical, newWrappingKeypair, seal, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { policyOpeningFromWire, sealSpendingPolicy } from 'vaults-core/midnight/spending-policy-record.js';
import { periodOf, type PolicyOpeningOnTheWire } from 'vaults-core/midnight/spending-policy-record.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { refusalForProven } from 'vaults-core/wiring/proven-submission.js';
import type { GovernedCallOrder, OpenedRound, SignerMaterial } from 'vaults-web-shared/governed-call-builder.js';
import type { GovernedCallService } from 'vaults-web-shared/governed-call-on-device.js';
import type { RoundChangeOnTheWire } from 'vaults-web-shared/governed-call-wire.js';
import type { RecordsEntered } from 'vaults-web-shared/record-entered-here.js';
import type { RunToChargeOnTheWire, RunTreeOnTheWire } from 'vaults-web-shared/run-charge-builder.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import type { PolicyGovernanceDoors } from 'vaults-web-shared/spending-policy-here.js';
import {
  approveSpendingPolicyOnDevice,
  setPolicyBarOnDevice,
  setSpendingPolicyOnDevice
} from 'vaults-web-shared/spending-policy-here.js';
import { spendingPolicyHere } from 'vaults-web-shared/spending-policy-read-here.js';
import { workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import { type FiledBy, heldEntering, roundsOnATestChain } from 'vaults-web-shared/testing/record-tree-double.js';
import { enteringInto } from 'vaults-web-shared/testing/records-entered.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import type { DirectoryBelieved } from 'vaults-web-shared/vault-page-doors.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import type { AccountCallChainOnTheWire } from 'vaults-web-shared/vault-worker-client.js';
import { beforeEach, describe, expect, it } from 'vitest';

import * as accountModule from '../managed/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { Chain } from './a-chain-of-one-transaction-a-block.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { inviteeSeatCall } from './an-invitee-takes-the-seat.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import {
  accountDeployOf,
  change,
  invitedAddressCommitmentOf,
  invitedAddressFor,
  leafOfDevice,
  privateStateFor,
  raiseHeadOf
} from './simulator.js';
import { type Applied, closedByTheNewestCall } from './the-calls-that-closed-a-proposal.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';

const NET = 'undeployed';
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
const accountLedgerOf = (state: { serialize(): Uint8Array }) => accountModule.ledger(asRuntime(state).data);
const circuits = accountModule.pureCircuits;

const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) console.log(`  NOT CHECKED HERE: no spending policy was set from a device, because ${KEYS.why}`);

/** Four bands - up to 1,000 at one approval, up to 10,000 at two - a limit of 50,000 a period, periods of thirty days. */
const TERMS = {
  bands: [
    { ceiling: '1000', approvals: '1' },
    { ceiling: '10000', approvals: '2' },
    { ceiling: '100000', approvals: '2' },
    { ceiling: '1000000', approvals: '2' }
  ],
  periodLimit: '50000',
  periodStart: '1767225600',
  periodLength: String(30 * 24 * 3600)
};
const VAULT = 'fa'.repeat(32);

/* Several tests build three to six device calls in a row, over half a minute on a busy machine: each gets two minutes,
 * so a slow build is not read as a hang. */
describe.skipIf(!KEYS_ON_DISK)(
  "A VAULT'S SPENDING POLICY, SET FROM SIGNERS' DEVICES [needs contracts/managed/keys; `npm run compact` builds them]",
  { timeout: 120_000 },
  () => {
    let chain: Chain;
    let company: string;
    let founder: AccountPrivateState;
    let blake: AccountPrivateState;
    let proposals: SealedProposal[];
    let policies: SealedCompanyRecord[];
    const viewingKey = 'cd'.repeat(32);
    const wrapping = { ada: newWrappingKeypair(), blake: newWrappingKeypair() };

    const accountZk = new NodeZkConfigProvider(new URL('../managed', import.meta.url).pathname);
    const accountCompiled = CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    );
    const builder = () => {
      const deps = async () =>
        workerDepsWith({
          contracts: callsTheProductBuilds(),
          accountCompiled,
          accountZkConfig: accountZk,
          prove: async (unproven: Provable) => unproven
        });
      return aWorkerInThisProcess(deps, NET);
    };

    const ledgerNow = () => accountLedgerOf(chain.contract(company));
    const callState = (): AccountCallChainOnTheWire => ({
      blockHash: '00'.repeat(32),
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });
    /* Every call a device sent, as the indexer's history names what closed a proposal. */
    const sentHere: Applied[] = [];
    const send = (tx: string): void => {
      const read = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        Buffer.from(tx, 'base64')
      );
      const refusal = refusalForProven(read, company);
      if (refusal !== null) throw new Error(`the service refused it: ${refusal}`);
      const applied = chain.apply(read);
      sentHere.push({ ok: applied.ok, tx: read });
      if (!applied.ok) throw new Error(`the chain refused it: ${applied.error}`);
    };
    const keyringOf = (s: AccountPrivateState): SignerMaterial => ({
      signingSecret: hex(s.secretKey),
      blinding: hex(s.blinding),
      scope: hex(s.scope)
    });
    const roles = (key: string): string | null => {
      const k = Buffer.from(key, 'hex');
      return ledgerNow().signerRoles.member(k) ? hex(ledgerNow().signerRoles.lookup(k)) : null;
    };
    const barOnChain = (key: string): bigint | null => {
      const k = Buffer.from(key, 'hex');
      return ledgerNow().thresholds.member(k) ? ledgerNow().thresholds.lookup(k) : null;
    };

    /* ── a governance call made directly, for what this file sets up rather than tests ── */
    const directly = async (who: AccountPrivateState, order: GovernedCallOrder, opened: OpenedRound) =>
      send(
        (
          await builder().governedCall({
            account: company,
            order,
            material: keyringOf(who),
            chain: callState(),
            opened
          })
        ).tx
      );
    const raisedAndCarried = async (
      who: AccountPrivateState,
      governance: Exclude<RoundChangeOnTheWire, { kind: 'pay-key' }>,
      payload: Uint8Array,
      seed: number,
      carry: ((id: string, salt: string) => GovernedCallOrder) | null
    ) => {
      const c = change(0n, seed);
      const id = hex(circuits.proposalIdOf(payload, circuits.noVault(), c.salt));
      const opened: OpenedRound = {
        chainId: id,
        digest: hex(payload),
        vault: hex(circuits.noVault()),
        salt: hex(c.salt),
        summary: '',
        governance,
        half: { assetId: hex(c.asset), changeAmount: '0', changeBatchDigest: hex(c.batch) },
        raiseBy: String(Math.floor(Date.now() / 1000) + 86_400)
      };
      const half = {
        assetId: hex(c.asset),
        assetBlinding: hex(who.assetBlinding),
        proposalSalt: hex(c.salt),
        changeAmount: '0',
        changeBatchDigest: hex(c.batch)
      };
      await directly(
        who,
        governance.kind === 'adopt-vault'
          ? { circuit: 'propose', adoption: governance, proposal: id, half }
          : { circuit: 'propose', governance, proposal: id, half },
        opened
      );
      /* The raise is the raiser's approval: at the company's threshold of one nothing more is sent. */
      if (carry === null) return { id, salt: hex(c.salt), opened };
      await directly(who, carry(id, hex(c.salt)), opened);
      return { id, salt: hex(c.salt), opened };
    };

    /* ── the company's service, kept in memory: what a device sends is applied to the chain ── */
    const round = (p: SealedProposal) => ({
      id: p.id,
      chainId: p.chainId,
      status: p.status,
      approvalCount: p.approvalCount,
      ...(p.raisedAt ? { raisedAt: p.raisedAt } : {})
    });
    const counted = (p: SealedProposal): SealedProposal => {
      const k = Buffer.from(p.chainId, 'hex');
      const open = ledgerNow().proposals.member(k);
      const count = ledgerNow().approvalCounts.member(k) ? Number(ledgerNow().approvalCounts.lookup(k).read()) : 0;
      const next = {
        ...p,
        approvalCount: count,
        status: (open || !p.raisedAt ? 'open' : 'executed') as SealedProposal['status']
      };
      proposals = proposals.map((x) => (x.id === p.id ? next : x));
      return next;
    };
    const byId = (id: string) => counted(proposals.find((p) => p.id === id)!);
    const service: GovernedCallService = {
      callState: async () => ({ ...callState(), account: company }),
      standing: async (id) => round(byId(id)),
      file: async (_account, body) => {
        const f = body.proposal;
        const p: SealedProposal = {
          id: f.id,
          accountId: company,
          status: 'open',
          createdAt: f.createdAt,
          digest: f.digest,
          chainId: f.chainId,
          approvalCount: 0,
          raisedAt: new Date().toISOString(),
          keyEpoch: f.keyEpoch,
          filedBy: f.filedBy,
          sealed: f.sealed
        } as SealedProposal;
        proposals.push(p);
        return round(counted(p));
      },
      sealedProposals: async () => proposals.map(counted)
    };

    /* ── the company's records, as each signer's device reads them ── */
    /* Every filing entered in the company's records, with the key of the seat that entered it, kept here: no manifest
     * route is mounted, so every kind is proven whole (`heldEntering`). */
    let enteredBy: FiledBy[] = [];
    /* Where each proposal stands, as the wallet's indexer shows this chain: its approvals, and the seats whose approval
     * marker the account holds for it. */
    const watching = roundsOnATestChain(
      async () => {
        const l = ledgerNow();
        const approvedBy = (id: Uint8Array) =>
          [founder, blake]
            .filter((s) =>
              l.approvals.lookup(id).member(circuits.approvalNullifierOf(s.secretKey, Buffer.from(company, 'hex'), id))
            )
            .map((s) => hex(s.secretKey));
        return [...l.proposals].map(([id]: [Uint8Array, unknown]) => ({
          id: hex(id),
          approvals: Number(l.approvalCounts.lookup(id).read()),
          approvedBy: approvedBy(id)
        }));
      },
      closedByTheNewestCall(() => sentHere)
    );
    const enteredAs = (who: AccountPrivateState): RecordsEntered =>
      enteringInto(async (filed) => {
        for (const e of filed) {
          if ('run' in e) throw new Error('no run is filed from a device in this file');
          enteredBy.push({ entry: e, signingSecret: hex(who.secretKey) });
        }
      });
    const seatOf = (s: AccountPrivateState, person: 'ada' | 'blake') => ({
      seat: hex(leafOfDevice(s)),
      person,
      signingKey: signingPublicKeyOf(hex(s.secretKey)),
      wrappingKey: wrapping[person].publicKey,
      committeeKey: { tag: 'ed25519', value: person.repeat(8) },
      role: 'admin' as const,
      retired: null
    });
    const recordsFor = (who: AccountPrivateState, person: 'ada' | 'blake'): CompanyRecordsHere => {
      const seats = [seatOf(founder, 'ada'), seatOf(blake, 'blake')];
      const state = signedFoundingState(
        company,
        {
          keyEpoch: 0,
          sealed: seal(
            canonical({
              state: {},
              blinding: {
                assetBlinding: hex(founder.assetBlinding),
                payRecordKey: hex(founder.payKeys!['0']!)
              }
            }),
            viewingKey
          )
        },
        hex(founder.secretKey)
      );
      const notHere = async (): Promise<never> => {
        throw new Error('not read here');
      };
      return {
        oneOffs: noOneOffsHere(),
        directory: async () => {
          const believed: DirectoryBelieved = {
            dir: { company, version: 1, seats },
            holders: {
              /* The account as a wallet reads it off this chain, with the committee keys this file's seats are named by. */
              ...holdersInAccountState(chain.contract(company).serialize(), ledgerNow(), hex(circuits.policyBarKey())),
              committee: seats.map((s) => s.committeeKey),
              seats: seats.map((s) => s.seat),
              adoptedVaults: [VAULT],
              founding: seats[0]!.seat,
              foundingCommittee: [seats[0]!.committeeKey],
              account: accountAddressFrom(company)
            },
            another: new Set<string>(),
            at: () => null,
            leafOf: () => null,
            retiredOnChain: () => null
          };
          /* Every filing entered by the seat whose key signed it, after the batch the founding seat anchored with the first state. */
          const records = await heldEntering(
            company,
            enteredBy,
            {
              seat: seats[0]!.seat,
              signingSecret: hex(founder.secretKey),
              records: [state],
              committee: [seats[0]!.committeeKey]
            },
            believed
          );
          return { ...believed, records };
        },
        people: notHere,
        runs: notHere,
        policy: notHere,
        roundsOnChain: (ids: readonly string[]) => watching(ids, hex(who.secretKey)),
        state: async (id) => (id === '0' ? state : null),
        proposals: async () => proposals,
        roundIdentity: accountModule.pureCircuits,
        payments: {
          payKeyCircuits: accountModule.pureCircuits,
          paidOnceOf: () => {
            throw new Error('not read here');
          },
          paidMovementOf: () => {
            throw new Error('not read here');
          },
          read: notHere
        },
        spendingPolicies: {
          versions: async (id) => policies.filter((r) => r.id === id),
          file: async (rec) => {
            const newest = policies.filter((r) => r.id === rec.id).reduce((n, r) => Math.max(n, r.version), 0);
            if (rec.version !== newest + 1) throw new Error(`version ${rec.version} is not the next`);
            const signed = signCompanyFiling(rec, hex(who.secretKey));
            policies.push(signed);
            await enteredAs(who).enter([companyRecordEntry(signed)]);
          },
          me: { signerId: hex(leafOfDevice(who)), wrappingSecret: wrapping[person].secret },
          keys: (input) => builder().spendingPolicyKeys(input),
          grantReaders: async () => [],
          /* STAND-IN, NAMED: the wallet's read of the account's map of roles, answered from this file's ledger directly. */
          onChain: async (keys) => new Map(keys.map((k) => [k, roles(k)]))
        }
      };
    };
    const doorsFor = (who: AccountPrivateState, person: 'ada' | 'blake'): PolicyGovernanceDoors => ({
      service,
      builder: builder(),
      material: keyringOf(who),
      accountId: company,
      handOver: theWalletSends((tx) => send(tx)),
      records: recordsFor(who, person),
      filing: {
        seat: hex(leafOfDevice(who)),
        keyEpoch: 0,
        salt: () => hex(crypto.getRandomValues(new Uint8Array(32))),
        newId: () => newProposalId(),
        entered: enteredAs(who)
      },
      /* Both seats may approve every vault's runs: a policy is counted against them at its bands. */
      approvers: async () =>
        approverRosterFrom({
          threshold: 1,
          vaultThresholds: [],
          seated: [founder, blake].map((x) => ({ leaf: hex(leafOfDevice(x)), rights: EVERY_RIGHT })),
          adoptedVaults: [VAULT],
          companyWide: 'cc'.repeat(32)
        }),
      vaultName: () => 'the vault',
      sleep: () => Promise.resolve(),
      waitMs: 10,
      everyMs: 1
    });
    const readBy = (who: AccountPrivateState, person: 'ada' | 'blake') =>
      spendingPolicyHere(
        { records: recordsFor(who, person), accountId: company, viewingKey },
        { vault: VAULT, asset: TEST_TOKEN }
      );

    beforeEach(async () => {
      chain = new Chain(NET);
      proposals = [];
      enteredBy = [];
      policies = [];
      founder = privateStateFor(1);
      blake = privateStateFor(2);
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
      /* A second signer, invited at a threshold of one and seated by their own wallet, and the vault the policy is for, adopted. */
      const address = hex(invitedAddressCommitmentOf(invitedAddressFor(blake)));
      const invited = await raisedAndCarried(
        founder,
        { kind: 'add-signer', address, scope: hex(blake.scope) },
        circuits.signerInvitePayload(Buffer.from(address, 'hex'), blake.scope, 0n),
        11,
        null
      );
      send(
        await inviteeSeatCall({
          accountCompiled,
          accountZk,
          company,
          network: NET,
          accountState: chain.contract(company).serialize(),
          who: blake,
          proposal: invited.id,
          salt: invited.salt
        })
      );
      await raisedAndCarried(
        founder,
        { kind: 'adopt-vault', vault: VAULT },
        circuits.adoptVaultPayload(Buffer.from(VAULT, 'hex')),
        12,
        (id, salt) => ({ circuit: 'adopt', vault: VAULT, proposal: id, proposalSalt: salt })
      );
    });

    it("A POLICY IS SET FROM ONE SIGNER'S DEVICE, AND A SECOND SIGNER'S DEVICE OPENS IT FROM THE COMPANY'S RECORDS", async () => {
      expect(await readBy(blake, 'blake')).toMatchObject({ state: 'none' });
      const set = await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      /* RED WHEN: setPolicy cannot be raised, approved or carried out from a device - no vault ever has a policy. */
      expect(set.state).toBe('done');
      const read = await readBy(blake, 'blake');
      /* RED WHEN: the policy's record is not sealed to every signer - a second device cannot open the policy it must pay under. */
      expect(read.state).toBe('set');
      if (read.state !== 'set') return;
      expect(read.opening.terms).toEqual(TERMS);
      /* RED WHEN: the opening a second device takes is not the one whose commitment the chain holds. */
      expect(hex(circuits.policyCommitmentOf(policyOpeningFromWire(read.opening)))).toBe(roles(read.keys.policyKey));
      expect(roles(read.keys.onKey)).not.toBeNull();
      /* Setting a policy raises the approvals a policy change needs to its highest band. */
      expect(barOnChain(read.keys.barKey)).toBe(2n);
    });

    it('A VERSION OF THE RECORD THAT DOES NOT OPEN WHAT THE CHAIN HOLDS IS PASSED OVER, AND WITH NONE THAT DOES THE POLICY IS REFUSED', async () => {
      await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      const real = await readBy(blake, 'blake');
      if (real.state !== 'set') throw new Error('the policy was not set');
      /* A newer version, signed by a seat, with a lower limit: the chain does not hold its commitment. */
      const forged = sealSpendingPolicy({
        company,
        id: real.keys.policyKey,
        version: 2,
        keyEpoch: 0,
        secrets: {
          vault: VAULT,
          asset: TEST_TOKEN,
          opening: { terms: { ...TERMS, periodLimit: '1' }, blinding: 'ee'.repeat(32) }
        },
        signers: [
          { id: hex(leafOfDevice(founder)), wrappingPublicKey: wrapping.ada.publicKey },
          { id: hex(leafOfDevice(blake)), wrappingPublicKey: wrapping.blake.publicKey }
        ]
      });
      policies.push(signCompanyFiling(forged, hex(founder.secretKey)));
      const again = await readBy(blake, 'blake');
      /* RED WHEN: the newest version is believed for what it says - a device holds a policy the chain does not. */
      expect(again).toMatchObject({ state: 'set', version: 1 });
      if (again.state === 'set') expect(again.opening.terms.periodLimit).toBe('50000');
      /* With only the version the chain does not hold, nothing is guessed. */
      policies = policies.filter((r) => r.version === 2);
      /* RED WHEN: a record that opens no commitment the chain holds is taken as the vault's policy. */
      await expect(readBy(blake, 'blake')).rejects.toThrow(
        /None of the company's records of this vault's spending policy opens the policy the chain holds/u
      );
    });

    it('THE APPROVALS A POLICY CHANGE NEEDS ARE SET FROM A DEVICE, AND THE NEXT POLICY THEN WAITS FOR THEM', async () => {
      const barKey = await builder().policyBarKey();
      const bar = await setPolicyBarOnDevice(doorsFor(founder, 'ada'), { viewingKey, newBar: 2, seated: 2 });
      /* RED WHEN: setPolicyBar cannot be raised, approved or carried out from a device. */
      expect(bar.state).toBe('done');
      expect(barOnChain(barKey)).toBe(2n);
      const first = await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      /* RED WHEN: a policy change is carried out at the account's threshold of one rather than the bar of two. */
      expect(first.state).toBe('waiting-for-approvals');
      expect((await readBy(blake, 'blake')).state).toBe('none');
      /* The second signer's device sets the same terms: it opens the policy filed for them, approves it and carries it out. */
      const second = await setSpendingPolicyOnDevice(doorsFor(blake, 'blake'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      expect(second.state).toBe('done');
      expect(policies).toHaveLength(1);
      const read = await readBy(founder, 'ada');
      expect(read).toMatchObject({ state: 'set', version: 1 });
    });

    it('A SECOND SIGNER APPROVES AND CARRIES OUT A POLICY AND A BAR ANOTHER SEAT RAISED, AS EACH PROPOSAL OPENS, AND FILES NOTHING', async () => {
      const barKey = await builder().policyBarKey();
      expect((await setPolicyBarOnDevice(doorsFor(founder, 'ada'), { viewingKey, newBar: 2, seated: 2 })).state).toBe(
        'done'
      );
      const raised = await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      expect(raised.state).toBe('waiting-for-approvals');
      const waiting = raised.round!;
      const asked = {
        viewingKey,
        proposal: waiting.id,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS,
        approveOnly: String(waiting.chainId)
      };
      /* RED WHEN: a second signer's approval of a policy at its bar is not counted by the chain, or carries it out in the same call. */
      expect(
        (await approveSpendingPolicyOnDevice(doorsFor(blake, 'blake'), { ...asked, stopBeforeCarry: true })).state
      ).toBe('ready-to-carry');
      expect((await readBy(blake, 'blake')).state).toBe('none');
      /* RED WHEN: the policy approved by a second signer cannot be carried out on the chain as the version the raising seat filed. */
      expect((await approveSpendingPolicyOnDevice(doorsFor(blake, 'blake'), { ...asked, carryOnly: true })).state).toBe(
        'done'
      );
      expect(await readBy(blake, 'blake')).toMatchObject({ state: 'set', version: 1 });
      /* RED WHEN: approving or carrying out another seat's policy files a version of its record. */
      expect(policies).toHaveLength(1);
      /* The bar lowered to one: raised by the founding seat, approved and carried out by the second. */
      const lowered = await setPolicyBarOnDevice(doorsFor(founder, 'ada'), { viewingKey, newBar: 1, seated: 2 });
      expect(lowered.state).toBe('waiting-for-approvals');
      const bar = { viewingKey, newBar: 1, seated: 2, approveOnly: String(lowered.round!.chainId) };
      /* RED WHEN: a second signer cannot approve the approvals a policy change needs, or the approval carries it out in the same call. */
      expect((await setPolicyBarOnDevice(doorsFor(blake, 'blake'), { ...bar, stopBeforeCarry: true })).state).toBe(
        'ready-to-carry'
      );
      expect(barOnChain(barKey)).toBe(2n);
      /* RED WHEN: the bar approved by a second signer cannot be carried out on the chain. */
      expect((await setPolicyBarOnDevice(doorsFor(blake, 'blake'), { ...bar, carryOnly: true })).state).toBe('done');
      expect(barOnChain(barKey)).toBe(1n);
    });

    it("THE WORKER SAYS THE APPROVALS A RUN'S BAND NEEDS BY THE CONTRACT'S OWN FUNCTION, AND NONE FOR A TOTAL ABOVE EVERY BAND", async () => {
      const opening = { terms: TERMS, blinding: 'b1'.repeat(32) };
      const ask = (total?: string) =>
        builder().spendingPolicyKeys({
          vault: VAULT,
          asset: TEST_TOKEN,
          assetBlinding: hex(founder.assetBlinding),
          policy: opening,
          ...(total === undefined ? {} : { total })
        });
      /* RED WHEN: a total is put in another band than the contract's - at its ceiling, just over it, or in the last band. */
      expect((await ask('1000')).required).toBe('1');
      expect((await ask('1001')).required).toBe('2');
      expect((await ask('1000000')).required).toBe('2');
      expect((await ask('1000')).required).toBe(
        String(circuits.bandApprovals(policyOpeningFromWire(opening).terms.bands, 1000n))
      );
      /* RED WHEN: a total above every band is given any number of approvals - the chain would never charge it. */
      expect((await ask('1000001')).required).toBeNull();
      /* RED WHEN: a band is worked out when no total was asked about. */
      expect('required' in (await ask())).toBe(false);
    });

    it('A DEVICE ASKED TO CARRY OUT A POLICY WITH ANY OPENING BUT THE ONE APPROVED BUILDS NOTHING', async () => {
      const opening = { terms: TERMS, blinding: 'b1'.repeat(32) };
      const keys = await builder().spendingPolicyKeys({
        vault: VAULT,
        asset: TEST_TOKEN,
        assetBlinding: hex(founder.assetBlinding),
        policy: opening
      });
      const governance = {
        kind: 'spending-policy' as const,
        vault: VAULT,
        assetKey: keys.assetKey,
        commitment: keys.commitment!
      };
      const payload = circuits.setPolicyPayload(
        Buffer.from(VAULT, 'hex'),
        Buffer.from(keys.assetKey, 'hex'),
        Buffer.from(keys.commitment!, 'hex')
      );
      const r = await raisedAndCarried(founder, governance, payload, 31, null);
      const order = (
        policy: typeof opening,
        { assetBlinding = hex(founder.assetBlinding), vault = VAULT, commitment = keys.commitment! } = {}
      ): GovernedCallOrder => ({
        circuit: 'setPolicy',
        vault,
        commitment,
        proposal: r.id,
        proposalSalt: r.salt,
        asset: TEST_TOKEN,
        assetBlinding,
        payKey: hex(founder.payKeys!['0']!),
        policy
      });
      /* RED WHEN: the opening carried out is not checked against the commitment approved - the chain would refuse after a fee. */
      await expect(
        directly(founder, order({ terms: { ...TERMS, periodLimit: '1' }, blinding: opening.blinding }), r.opened)
      ).rejects.toThrow(
        /^the spending policy the service sent to this device does not match the company's own record/u
      );
      /* RED WHEN: the currency's key is made from an asset blinding the company's first pay key does not make. */
      await expect(directly(founder, order(opening, { assetBlinding: 'bb'.repeat(32) }), r.opened)).rejects.toThrow(
        /^the company's state on this device holds an asset blinding its first pay key does not make/u
      );
      /* RED WHEN: a policy is carried out on another vault, or under another commitment, than the one approved. */
      await expect(directly(founder, order(opening, { vault: 'fb'.repeat(32) }), r.opened)).rejects.toThrow(
        /^the spending policy the service sent to this device does not match the company's own record/u
      );
      await expect(directly(founder, order(opening, { commitment: 'cc'.repeat(32) }), r.opened)).rejects.toThrow(
        /^the spending policy the service sent to this device does not match the company's own record/u
      );
      expect(roles(keys.policyKey)).toBeNull();
      await directly(founder, order(opening), r.opened);
      expect(roles(keys.policyKey)).toBe(keys.commitment);
    });

    it('A DEVICE CARRIES OUT ONLY THE APPROVALS A POLICY CHANGE NEEDS THAT WERE APPROVED', async () => {
      const r = await raisedAndCarried(
        founder,
        { kind: 'policy-bar', bar: '2' },
        circuits.setPolicyBarPayload(2n),
        41,
        null
      );
      const barKey = await builder().policyBarKey();
      /* RED WHEN: a bar other than the one approved is carried out. */
      await expect(
        directly(founder, { circuit: 'setPolicyBar', bar: '1', proposal: r.id, proposalSalt: r.salt }, r.opened)
      ).rejects.toThrow(
        /^the number of approvals a change to a spending policy needs the service sent to this device does not match/u
      );
      expect(barOnChain(barKey)).toBeNull();
      await directly(founder, { circuit: 'setPolicyBar', bar: '2', proposal: r.id, proposalSalt: r.salt }, r.opened);
      expect(barOnChain(barKey)).toBe(2n);
    });

    it('A DEVICE SETTING ONE POLICY OR BAR NEVER APPROVES ANOTHER THAT IS WAITING', async () => {
      expect((await setPolicyBarOnDevice(doorsFor(founder, 'ada'), { viewingKey, newBar: 2, seated: 2 })).state).toBe(
        'done'
      );
      const a = await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: TERMS
      });
      expect(a.state).toBe('waiting-for-approvals');
      const b = await setSpendingPolicyOnDevice(doorsFor(blake, 'blake'), {
        viewingKey,
        vault: VAULT,
        asset: TEST_TOKEN,
        terms: { ...TERMS, periodLimit: '60000' }
      });
      /* RED WHEN: a device asked for one policy approves another waiting for the same vault - an approval for terms nobody on it chose. */
      expect(b.state).toBe('waiting-for-approvals');
      if (a.state !== 'waiting-for-approvals' || b.state !== 'waiting-for-approvals') return;
      expect(b.round.id).not.toBe(a.round.id);
      expect((await service.standing(a.round.id)).approvalCount).toBe(1);
      const lower = await setPolicyBarOnDevice(doorsFor(founder, 'ada'), { viewingKey, newBar: 1, seated: 2 });
      const same = await setPolicyBarOnDevice(doorsFor(blake, 'blake'), { viewingKey, newBar: 2, seated: 2 });
      /* RED WHEN: a device asked for one bar approves another bar waiting. */
      expect([lower.state, same.state]).toEqual(['waiting-for-approvals', 'waiting-for-approvals']);
      if (lower.state !== 'waiting-for-approvals' || same.state !== 'waiting-for-approvals') return;
      expect(same.round.id).not.toBe(lower.round.id);
      expect((await service.standing(lower.round.id)).approvalCount).toBe(1);
    });
    /* ── a run raised and approved on the chain, for the charge to be tested on ── */
    const ASSET = assetIdHex(TEST_TOKEN).toLowerCase();
    const callDirectly = async (
      who: AccountPrivateState,
      circuitId: string,
      args: unknown[],
      extra: Partial<AccountPrivateState> = {}
    ) => {
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(7));
      const built = await callsTheProductBuilds().buildCall(
        accountZk,
        {
          compiledContract: accountCompiled,
          circuitId,
          contractAddress: company,
          coinPublicKey: keys.coinPublicKey,
          network: NET,
          read: readFrom(asRuntime(chain.contract(company))),
          initialPrivateState: { ...who, ...extra },
          args
        },
        keys.encryptionPublicKey
      );
      send(b64(built.private.unprovenTx.serialize()));
    };
    /* The policy's first period starts a day before now, so a run's window (a minute before now to an hour after) lies
     * inside one period whenever this file runs. */
    const CHARGED_TERMS = { ...TERMS, periodStart: String(Math.floor(Date.now() / 1000) - 24 * 3600) };
    const windowNow = () => {
      const now = BigInt(Math.floor(Date.now() / 1000));
      return { opensAt: now - 60n, closesAt: now + 3600n };
    };
    const raiseARun = async (amounts: bigint[], seed: number, approvers: AccountPrivateState[], required: bigint) => {
      const leaves = amounts.map((_amount, i) =>
        hex(Uint8Array.from({ length: 32 }, (_byte, j) => (seed * 31 + i * 7 + j) & 0xff))
      );
      const tree = sumTreeOfLeaves(leaves, amounts, ASSET);
      const w = windowNow();
      /* Raised as every device raises a run of its own: its salt is retrySaltOf(no leg, fresh). */
      const fresh = Uint8Array.from({ length: 32 }, (_, j) => (seed * 13 + j) & 0xff);
      const c = { ...change(0n, seed), salt: circuits.retrySaltOf(new Uint8Array(32), fresh) };
      const root = Buffer.from(tree.root, 'hex');
      const vault = Buffer.from(VAULT, 'hex');
      const payload = circuits.runPayload(root, BigInt(leaves.length), w.opensAt, w.closesAt, required);
      const id = circuits.proposalIdOf(payload, vault, c.salt);
      await callDirectly(
        founder,
        'propose',
        [
          new Uint8Array(32),
          root,
          BigInt(leaves.length),
          w.opensAt,
          w.closesAt,
          required,
          true,
          vault,
          BigInt(Math.floor(Date.now() / 1000) + 86_400),
          raiseHeadOf(chain.contract(company))
        ],
        {
          assetId: c.asset,
          assetBlinding: founder.assetBlinding,
          proposalSalt: c.salt,
          changeAmount: 0n,
          changeBatchDigest: c.batch
        }
      );
      /* The founding signer's raise is their approval; the other approvers named approve. */
      for (const who of approvers.filter((a) => a !== founder)) {
        await callDirectly(who, 'approve', [id], { runOpenings: { [hex(id)]: { payload, vault, salt: c.salt } } });
      }
      const run: RunToChargeOnTheWire = {
        proposal: hex(id),
        vault: VAULT,
        salt: hex(c.salt),
        required: required.toString(),
        opensAt: w.opensAt.toString(),
        closesAt: w.closesAt.toString(),
        asset: ASSET,
        assetBlinding: hex(founder.assetBlinding),
        payKeys: [hex(founder.payKeys!['0']!)],
        policy: { terms: CHARGED_TERMS, blinding: '' },
        root: tree.root,
        leaves,
        amounts: amounts.map(String),
        fresh: hex(fresh)
      };
      return {
        run,
        tree: { root: tree.root, leaves, amounts: amounts.map(String) } satisfies RunTreeOnTheWire,
        total: tree.total
      };
    };
    /** The policy `who`'s device opens from the company's records. @throws unless one is set. */
    const policyReadBy = async (who: AccountPrivateState, person: 'ada' | 'blake') => {
      const read = await readBy(who, person);
      if (read.state !== 'set') throw new Error('the policy was not set');
      return read;
    };
    /** The policy set from Ada's device, as Blake's device opens it from the company's records. */
    const policySet = async () => {
      expect(
        (
          await setSpendingPolicyOnDevice(doorsFor(founder, 'ada'), {
            viewingKey,
            vault: VAULT,
            asset: TEST_TOKEN,
            terms: CHARGED_TERMS
          })
        ).state
      ).toBe('done');
      return policyReadBy(blake, 'blake');
    };
    const opened = (run: RunToChargeOnTheWire, opening: PolicyOpeningOnTheWire): RunToChargeOnTheWire => ({
      ...run,
      policy: opening
    });
    const charge = (run: RunToChargeOnTheWire, runs: RunTreeOnTheWire[]) =>
      builder().clearRun({
        account: company,
        run,
        runs,
        chain: { accountState: callState().accountState, parameters: callState().parameters }
      });
    const clearedOnChain = (id: string) => ledgerNow().proposalState.lookup(Buffer.from(id, 'hex')).charged;
    const standingNow = (proposal: string) =>
      builder().runCharged({ accountState: callState().accountState, proposal });

    it('AN APPROVED RUN IS CHARGED TO ITS PERIOD ON A DEVICE, ONCE, AND A SECOND DEVICE THAT CHARGED NOTHING CHARGES THE NEXT RUN OF THE SAME PERIOD', async () => {
      const policy = await policySet();
      const first = await raiseARun([300n, 400n], 51, [founder], 1n);
      const run1 = opened(first.run, policy.opening);
      const period = periodOf(policyOpeningFromWire(policy.opening), {
        opensAt: BigInt(run1.opensAt),
        closesAt: BigInt(run1.closesAt)
      });
      if (period === null)
        throw new Error("the run's window lies in no single period of the policy, so nothing here can be charged");
      const charged = await charge(run1, [first.tree]);
      /* RED WHEN: clearRun cannot be built and proved on a device - a run from a policy vault is never paid. */
      expect(charged.tx).not.toBeNull();
      expect(charged.spent).toBe('0');
      /* RED WHEN: the worker answers a run charged before the chain holds it so - a device then pays it on a read that does not show the charge. */
      expect(await standingNow(run1.proposal)).toBe('open');
      send(charged.tx!);
      expect(clearedOnChain(run1.proposal)).toBe(true);
      /* RED WHEN: the worker does not see the chain's own mark of a charged run - a device that relayed one waits for it for ever. */
      expect(await standingNow(run1.proposal)).toBe('charged');
      /* RED WHEN: a proposal the chain does not hold open is answered as open or charged - a device would wait on a run nothing can charge. */
      expect(await standingNow('0e'.repeat(32))).toBe('not-open');
      /* RED WHEN: a run the chain holds as charged is charged again - a fee for a call the chain refuses. */
      expect(await charge(run1, [first.tree])).toEqual({ tx: null, spent: null });

      /* Blake's device charged nothing and keeps nothing: it works the period's total out again from the chain and the records. */
      const second = await raiseARun([800n], 52, [founder], 1n);
      const run2 = opened(second.run, (await policyReadBy(blake, 'blake')).opening);
      /* RED WHEN: a device short of a charged run's record believes a total the chain does not hold - it is refused, not guessed. */
      await expect(charge(run2, [second.tree])).rejects.toThrow(
        /do not account for everything the chain has charged to this vault in this period/u
      );
      /* RED WHEN: a total the chain's commitment does not open is believed - here a record whose amounts are not the ones its root commits to. */
      const lied: RunTreeOnTheWire = { ...first.tree, amounts: ['30', '40'] };
      await expect(charge(run2, [lied, second.tree])).rejects.toThrow(/do not account for everything/u);
      /* RED WHEN: a run raised twice over the same tree is counted twice in the period's total. */
      expect((await charge(run2, [first.tree, first.tree, second.tree])).spent).toBe('700');
      const next = await charge(run2, [first.tree, second.tree]);
      /* RED WHEN: the total is taken from anything but what the chain marks charged and the records say each run paid. */
      expect(next.spent).toBe('700');
      send(next.tx!);
      expect(clearedOnChain(run2.proposal)).toBe(true);
    });

    it("A CHARGE IS REFUSED ON THE DEVICE, BEFORE ANYTHING IS SENT, FOR A RUN NOT ITS PROPOSAL, SHORT OF ITS APPROVALS, OVER THE PERIOD'S LIMIT, OR AGAINST ANOTHER POLICY", async () => {
      const policy = await policySet();
      /* Raised needing two, so the founding signer's raise alone is one short. */
      const small = await raiseARun([500n], 61, [], 2n);
      const run = opened(small.run, policy.opening);
      /* RED WHEN: the approvals the run is charged with are not the ones its identity was made with. */
      await expect(charge({ ...run, required: '1' }, [small.tree])).rejects.toThrow(
        /not the ones its proposal was raised with/u
      );
      /* RED WHEN: a run is charged before it has the approvals it needs - the chain's own refusal, said on the device in its own words. */
      await expect(charge(run, [small.tree])).rejects.toThrow(
        /could not be charged to its period: not enough approvals yet\. Nothing was proved or sent\.$/u
      );
      /* RED WHEN: a charge is built against an opening the chain does not hold. */
      await expect(
        charge({ ...run, policy: { ...policy.opening, blinding: 'ee'.repeat(32) } }, [small.tree])
      ).rejects.toThrow(/not the one the chain holds/u);
      /* A run of 49,700 needs two approvals; with 500 approved before it, it takes the period past its limit of 50,000. */
      await callDirectly(blake, 'approve', [Buffer.from(run.proposal, 'hex')], {
        runOpenings: {
          [run.proposal]: {
            payload: circuits.runPayload(
              Buffer.from(run.root, 'hex'),
              1n,
              BigInt(run.opensAt),
              BigInt(run.closesAt),
              2n
            ),
            vault: Buffer.from(VAULT, 'hex'),
            salt: Buffer.from(run.salt, 'hex')
          }
        }
      });
      send((await charge(run, [small.tree])).tx!);
      const big = await raiseARun([49_700n], 62, [founder, blake], 2n);
      /* RED WHEN: a run past the period's limit is built and sent - the chain refuses it after a fee. */
      await expect(charge(opened(big.run, policy.opening), [small.tree, big.tree])).rejects.toThrow(
        /past its limit for the period/u
      );
      expect(clearedOnChain(big.run.proposal)).toBe(false);
    });
  }
);
