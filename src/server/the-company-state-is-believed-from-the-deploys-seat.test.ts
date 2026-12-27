/**
 * THE COMPANY STATE IS BELIEVED FROM THE SEAT THE COMPANY'S FIRST ANCHOR NAMES, WHOEVER HOLDS THE ACCOUNT LATER.
 * The compiled account runs in the simulator with every assert live, F's seat is replaced by D's, and no proof, indexer or network is reached.
 */
import {
  ChargedState,
  ContractMaintenanceAuthority as RuntimeMaintenanceAuthority,
  ContractState as RuntimeContractState,
  createConstructorContext,
  StateValue
} from '@midnight-ntwrk/compact-runtime';
import { ContractMaintenanceAuthority, ContractState, type SignatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf } from 'midnight-identity/profile/company-label';
import type { DirectoryEntryStatement } from 'midnight-identity/profile/records-key';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import { Contract, pureCircuits } from 'vaults-contracts/account';
import { ledger as readAccountLedger } from 'vaults-contracts/account';
import {
  AccountSimulator,
  change,
  COMPANY_LABEL,
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  PAY_RECORD_KEY,
  privateStateFor,
  removalPayloadFor
} from 'vaults-contracts/test/simulator';
import { witnesses } from 'vaults-contracts/witnesses';
import { newStateBlinding, sealState } from 'vaults-core/core/account.js';
import { fromHex, type Hex, newSigningKeypair, newSymmetricKey, toHex } from 'vaults-core/core/crypto.js';
import { openStateRecord, signedFoundingState } from 'vaults-core/core/founding-state.js';
import { invitationIdOf, newInvitationToken } from 'vaults-core/core/invitation.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { factsOfThePaid, runLegOf } from 'vaults-core/core/run-legs.js';
import { sealRecord } from 'vaults-core/core/sealed-records.js';
import { seatBlinding, type SeatOpening } from 'vaults-core/core/seat-opening.js';
import type { Employee, PayrollRun, RosterEmployee, SealedRun } from 'vaults-core/core/types.js';
import { assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import { buildRun } from 'vaults-core/midnight/payout-tree.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { DirectoryFiling, RetireChange } from 'vaults-core/midnight/seat-directory.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { accountFieldsIn, holdersOnChain, paymentsInAccountState } from 'vaults-wallet/chain/company-label-on-chain';
import { foundingSeatHere } from 'vaults-web-shared/founding-seat-here.js';
import { type CompanyRecordsHere, RunNotReadHere, runRebuiltHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { leavesOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import { noRetirementOnChain, retirementsOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import {
  invitedAsRaised,
  invitedSeatsOfTheTestChain,
  proposalIdentityOfTheContract
} from 'vaults-web-shared/testing/invitation-approved.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import {
  anchoredEntering,
  everyRunAndProposalEntered,
  type FoundedWith,
  heldEntering
} from 'vaults-web-shared/testing/record-tree-double.js';
import { type DirectoryHere, directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { payKeyMadeWith, refuseWhatThisDeviceDidNotMake } from 'vaults-web-shared/what-this-device-made.js';
import { describe, expect, it } from 'vitest';

import { freshStore } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { stateBytesServedBy } from '../testing/the-state-a-simulated-account-serves.js';
import { directoryChainFromTheContract, directoryOf } from './seat-directory-route.js';

const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const LABEL = companyLabelOf(COMPANY_LABEL);
/* Each founding seat's wallet, the key it holds a seat by for this company, and the salt its seat's blinding was made under. */
const SEAT_WALLETS = {
  F: identityFromSecret(new Uint8Array(32).fill(81)),
  B: identityFromSecret(new Uint8Array(32).fill(82)),
  C: identityFromSecret(new Uint8Array(32).fill(83))
};
const walletKeyOf = (n: keyof typeof SEAT_WALLETS) => committeeKeyFor(SEAT_WALLETS[n], LABEL);
const SALTS = { F: '81'.repeat(32), B: '82'.repeat(32), C: '83'.repeat(32) };
/* A seat made as a seating device makes it: its blinding the hash of its wallet key under its salt. */
const seatedFor = (seed: number, n: keyof typeof SEAT_WALLETS) => ({
  ...privateStateFor(seed),
  blinding: fromHex(seatBlinding(walletKeyOf(n), SALTS[n]))
});
const [F, B, C, D] = [seatedFor(1, 'F'), seatedFor(2, 'B'), seatedFor(3, 'C'), privateStateFor(4)];
/** The opening a directory stand-in holds for a seat whose leaf nobody here asks it to prove. */
const NO_OPENING_READ: SeatOpening = {
  publicKey: '',
  scope: '',
  blinding: '',
  walletKey: { tag: 'schnorr', value: '' },
  salt: ''
};
/** What a seat's leaf is made from, as its directory entry carries it. */
const openingOf = (n: keyof typeof SEAT_WALLETS, d: typeof F): SeatOpening => ({
  publicKey: Buffer.from(pureCircuits.signerPublicKey(d.secretKey)).toString('hex'),
  scope: Buffer.from(d.scope).toString('hex'),
  blinding: Buffer.from(d.blinding).toString('hex'),
  walletKey: walletKeyOf(n),
  salt: SALTS[n]
});
const CO = 'acc_founded';
const KEY = newSymmetricKey();
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);
const VAULT = new Uint8Array(32).fill(0xa1);
const LEG = runLegOf(TEST_TOKEN, 'shielded');
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

/* Each seat's own filing key, as its wallet signed it into the company's directory. */
const signing = { F: newSigningKeypair(), B: newSigningKeypair(), C: newSigningKeypair(), D: newSigningKeypair() };
/* The first pay key the simulator's deploy commits to, so the founding state and the chain agree. */
const blinding = newStateBlinding(assetBlindingOf, toHex(PAY_RECORD_KEY));
const STATE = signedFoundingState(CO, sealState({ entries: [] }, blinding, KEY, 0), signing.F.secret);
const payRecordKeyOfTheFoundingState = (): Hex => {
  const key = openStateRecord(STATE, KEY).blinding.payRecordKey;
  if (key === undefined) throw new Error('the founding state holds no pay record key');
  return key;
};
const PAY_KEY = payRecordKeyOfTheFoundingState();

const aPerson = (id: string, n: string): RosterEmployee => ({
  id,
  accountId: CO,
  name: `Person ${id}`,
  email: null,
  title: 'Engineer',
  asset: TEST_TOKEN,
  baseAmount: 100n,
  startDate: '2026-01-01',
  status: 'active',
  wrappingPublicKey: null,
  handedOverBy: null,
  admittedBy: null,
  admittedAt: null,
  selfRaised: false,
  address: payeeFor(n.repeat(32), 'undeployed')
});
const PEOPLE = [aPerson('p1', 'a1'), aPerson('p2', 'a2')];

const EMPLOYEES: Employee[] = PEOPLE.map((p, i) => ({
  id: p.id,
  name: p.name,
  wrappingPublicKey: null,
  asset: TEST_TOKEN,
  amount: BigInt(100 + i),
  form: 'shielded'
}));
/* What the leg records it pays, as the device that raised it worked it out from the people it believed. */
const RECORDED = factsOfThePaid(EMPLOYEES, (id) => PEOPLE.find((p) => p.id === id), registryWithTestPrivateForms());
/** What the run's proposal filing keeps beside its salt - the head its raiser checked and a random value - and the fresh half made from them. */
const VOUCHED = { head: '1a'.repeat(32) as Hex, r: 'f6'.repeat(32) as Hex };
const FRESH = vouchedFreshOf(VOUCHED.head, VOUCHED.r);
const sealedRun = (): SealedRun => {
  const run: PayrollRun = {
    id: 'run_bbbbbbbbbbb1',
    accountId: CO,
    period: '2026-09',
    status: 'proposed',
    employees: EMPLOYEES,
    payslips: [],
    totals: {},
    proposalIds: { [LEG]: 'prp_1' },
    skips: undefined,
    repeats: undefined,
    payout: {
      [LEG]: {
        root: '00'.repeat(32),
        payees: 2n,
        opensAt: OPENS,
        closesAt: CLOSES,
        vault: hex(VAULT),
        required: 0n,
        leaves: [],
        facts: RECORDED,
        runId: `run_bbbbbbbbbbb1:${LEG}`,
        payKeyEpoch: 0
      }
    }
  };
  const { employees, totals, proposalIds, payout, skips, repeats } = run;
  /* Filed by B's seat, which holds the account throughout. */
  return signRunFiling(
    CO,
    {
      id: run.id,
      accountId: CO,
      period: run.period,
      status: run.status,
      payslips: [],
      keyEpoch: 0,
      proposalIds: ['prp_1'],
      sealed: sealRecord('payroll', CO, { employees, totals, proposalIds, payout, skips, repeats }, KEY)
    },
    signing.B.secret
  );
};

/** A proposal over `payload` raised by `by` (which counts as its approval) and approved by `approvers`, with the device that carries its salt. */
const approved = async (
  sim: AccountSimulator,
  by: typeof F,
  payload: Uint8Array,
  seed: number,
  approvers: (typeof F)[]
) => {
  const c = change(0n, seed);
  await sim.as(sim.applying(by, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const a of approvers.filter((d) => d !== by)) await sim.as(a).approve(id);
  return { id, by: sim.applying(by, c) };
};

/** The account founded by F with B and C, then F removed by two of three and D seated in the slot F left. */
const founderReplaced = async (): Promise<AccountSimulator> => {
  const sim = await AccountSimulator.liveAccount([F, B, C], 2n);
  sim.at(NOW);
  await sim.adoptVault(VAULT, [F, B], 602);
  const removal = await approved(sim, F, removalPayloadFor(sim.leafOf(F)), 611, [F, B]);
  await sim.as(removal.by).removeSigner(sim.leafOf(F), removal.id);
  await sim.seatSigner(D, [B, C], 612, true);
  return sim;
};

/* Each seat's committee key, as the chain lists it; F's is the one the account's deploy was held by. */
const committeeOf = (n: number): SignatureVerifyingKey => ({
  tag: 'schnorr',
  value: Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex')
});
const COMMITTEES = { F: committeeOf(51), B: committeeOf(52), C: committeeOf(53), D: committeeOf(54) };

/** The state F's deploy left: the account's constructor over F's one seat and the company's label, held by F's committee key alone. */
const deployOf = async (): Promise<string> => {
  const made = (
    await new Contract(witnesses).initialState(
      createConstructorContext(F, '0'.repeat(64)),
      leafOfDevice(F),
      COMPANY_LABEL,
      FIRST_PAY_KEY_COMMITMENT
    )
  ).currentContractState;
  const state = ContractState.deserialize(made.serialize());
  state.maintenanceAuthority = new ContractMaintenanceAuthority([COMMITTEES.F], 1, 0n);
  return hex(state.serialize());
};

/** What F's founding device anchored as the company's first batch, while F's seat was the account's only one: the first state. */
const foundedByF = (leaf: string, more: Partial<FoundedWith> = {}): FoundedWith => ({
  seat: leaf,
  signingSecret: signing.F.secret,
  records: [STATE],
  committee: [COMMITTEES.F],
  ...more
});

/**
 * The directory as a device holds it: every seat's entry, the founding signer's kept after it left, what the wallet
 * read, and the company's records with F's founding batch first.
 */
const directory = async (sim: AccountSimulator, holders: DirectoryHere['holders']): Promise<DirectoryHere> => {
  const believed = {
    dir: {
      company: CO,
      version: 4,
      seats: (
        [
          ['F', F],
          ['B', B],
          ['C', C],
          ['D', D]
        ] as const
      ).map(([n, d], i) => ({
        seat: hex(sim.leafOf(d)),
        person: n,
        signingKey: signing[n].publicKey,
        wrappingKey: `${i + 1}b`.repeat(32) as Hex,
        committeeKey: COMMITTEES[n],
        role: 'admin' as const,
        retired: null,
        opening: NO_OPENING_READ
      }))
    },
    /* B's committee key is on the committee as B's own seating put it there: B files the company's runs. */
    holders: { ...holders, committee: [...holders.committee, COMMITTEES.B] },
    another: new Set<string>(),
    at: () => null,
    leafOf: () => null,
    retiredOnChain: () => null
  };
  return { ...believed, records: await heldEntering(CO, [], foundedByF(hex(sim.leafOf(F))), believed) };
};

/** The account's ledger read from a state's data, which the simulated chain serves as the runtime's own state value. */
const ledgerOf = (data: unknown) => {
  if (!(data instanceof ChargedState || data instanceof StateValue))
    throw new Error('the state served holds no ledger data');
  return readAccountLedger(data);
};

/** The simulator the test last took to the chain's state, which the wallet's payments read is served from. */
let onTheChain: AccountSimulator | null = null;

/** The company's records a device reads a run from, its first state served as `state` and anchored first as `founding`. */
const recordsOver = (
  here: DirectoryHere,
  state: SealedCompanyRecord,
  founding: SealedCompanyRecord = STATE,
  anchoredWithIt: readonly DirectoryFiling[] = []
): CompanyRecordsHere => {
  /* Sealed once: every read of the company's runs is served the same bytes, as the store serves what it keeps. */
  const runs = [sealedRun()];
  return everyRunAndProposalEntered(
    {
      oneOffs: noOneOffsHere(),
      directory: async () => here,
      people: async () => ({
        people: PEOPLE.map((p) => ({ person: p, version: 1, handedOver: true })),
        notBelieved: [],
        notPayable: []
      }),
      state: async (id) => (id === '0' ? state : null),
      runs: async () => runs,
      proposals: async () => [],
      registry: registryWithTestPrivateForms(),
      policy: async () => ({ limitsByRole: {} }),
      roundIdentity: pureCircuits,
      /* What the person's own wallet reads off the account: its own parser, over the chain's bytes as the test left them. */
      payments: {
        payKeyCircuits: pureCircuits,
        paidOnceOf: pureCircuits.paidOnceOf,
        paidMovementOf: pureCircuits.paidMovementOf,
        read: async (entries) => {
          const bytes = stateBytesServedBy(onTheChain!);
          return paymentsInAccountState(await accountFieldsIn(bytes), entries);
        }
      }
    },
    CO,
    Object.values(signing).map((s) => s.secret),
    foundedByF(here.records.firstSeats![0]!, {
      records: [founding],
      directory: anchoredWithIt,
      ...(here.records.deployed === undefined ? {} : { deployed: here.records.deployed })
    })
  );
};

const gateDeps = {
  runPayload: pureCircuits.runPayload,
  vaultDetails,
  payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
  retrySaltOf: pureCircuits.retrySaltOf
};

describe('THE FOUNDING SEAT IS THE ONE THE FIRST ANCHOR NAMES, WHOEVER HOLDS THE FIRST SLOT LATER', () => {
  it("A FOUNDER REMOVED AND A NEW SEAT IN THE FIRST SLOT LEAVE A RUN'S APPROVAL WORKING", async () => {
    const sim = await founderReplaced();
    onTheChain = sim;
    /* The chain as it is: F holds nothing, D holds the first slot. */
    expect(sim.slotOf(D)).toBe(0n);
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(F))).toBeUndefined();
    const read = await holdersOnChain(ACCOUNT, LABEL, async () => hex(stateBytesServedBy(sim)), deployOf);
    if (read.of !== 'read') throw new Error(`the wallet did not read the account: ${JSON.stringify(read)}`);
    const here = await directory(sim, { ...read.holders, account: ACCOUNT });

    /* RED WHEN: the first state is believed only while its signer holds the account, or from whoever holds the first slot. */
    const { made } = await runRebuiltHere(recordsOver(here, STATE), CO, 'prp_1', KEY);
    expect(made.payKeys).toEqual([PAY_KEY]);

    /* The run raised as the device rebuilt it, held open by the chain, approved by D in the founding signer's slot. */
    const built = buildRun(
      made.identity,
      [...made.facts],
      vaultDetails,
      { key: payKeyMadeWith(made, 0), records: [...made.records] },
      made.asset
    );
    const payload = pureCircuits.runPayload(fromHex(built.tree.root), built.tree.payees, OPENS, CLOSES, 0n);
    /* Raised as every device raises a run of its own: over no leg and the fresh salt its proposal filing keeps. */
    const c = { ...change(0n, 621), salt: pureCircuits.retrySaltOf(new Uint8Array(32), fromHex(FRESH)) };
    await sim.as(sim.applying(B, c)).proposeRun({
      root: fromHex(built.tree.root),
      payees: built.tree.payees,
      from: OPENS,
      until: CLOSES,
      vault: VAULT
    });
    const id = hex(sim.proposalId(payload, c.salt, VAULT));
    /* RED WHEN: the worker's check refuses, after the founding signer left, the run this device made again. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(
        gateDeps,
        { chainId: id, digest: hex(payload), salt: hex(c.salt), made, vouched: { ...VOUCHED, checkedHere: true } },
        sim.ledger
      )
    ).not.toThrow();
    await sim.as(D).approve(fromHex(id));
    /* B's raise and D's approval. */
    expect(sim.ledger.approvalCounts.lookup(fromHex(id)).read()).toBe(2n);
  });

  it('A STATE SIGNED BY THE SEAT IN THE FIRST SLOT NOW IS REFUSED', async () => {
    const sim = await founderReplaced();
    const read = await holdersOnChain(ACCOUNT, LABEL, async () => hex(stateBytesServedBy(sim)), deployOf);
    if (read.of !== 'read') throw new Error('the wallet did not read the account');
    const { filedBy: _f, ...unsigned } = STATE;
    /* D holds the first slot and the account: a first state it signed is the one a slot-0 anchor would have believed. */
    const byD = signedWithItsEntry(unsigned, signing.D.secret);
    /* RED WHEN: the seat holding the first slot now makes a first state believed. */
    await expect(
      runRebuiltHere(recordsOver(await directory(sim, { ...read.holders, account: ACCOUNT }), byD), CO, 'prp_1', KEY)
    ).rejects.toThrow(RunNotReadHere);
    await expect(
      runRebuiltHere(recordsOver(await directory(sim, { ...read.holders, account: ACCOUNT }), byD), CO, 'prp_1', KEY)
    ).rejects.toThrow(/signed by a seat other than the founding signer's/);
  });
});

describe("THE DIRECTORY REPLAYED FROM THE SEATS' FILINGS NAMES THE FOUNDING SIGNER AT THE LEAF THE FIRST ANCHOR NAMES", () => {
  /* Each seat's wallet, and the committee key it holds the account by for this company. */
  const wallets = SEAT_WALLETS;
  const committee = walletKeyOf;

  /** One state of the account, as the chain's indexer serves it: the simulator's account, held by its three seats' committee keys. */
  const served = (sim: AccountSimulator) => {
    const state = RuntimeContractState.deserialize(stateBytesServedBy(sim));
    state.maintenanceAuthority = new RuntimeMaintenanceAuthority(
      [committee('F'), committee('B'), committee('C')],
      2,
      0n
    );
    return state;
  };
  /** The state F's deploy left, held by F's committee key alone. */
  const deployed = async (): Promise<string> => {
    const made = (
      await new Contract(witnesses).initialState(
        createConstructorContext(F, '0'.repeat(64)),
        leafOfDevice(F),
        COMPANY_LABEL,
        FIRST_PAY_KEY_COMMITMENT
      )
    ).currentContractState;
    const state = ContractState.deserialize(made.serialize());
    state.maintenanceAuthority = new ContractMaintenanceAuthority([committee('F')], 1, 0n);
    return hex(state.serialize());
  };

  it("THIS SERVER'S OWN READ OF THE ACCOUNT KEEPS EACH SEAT'S CLAIM, AND THE DEVICE BELIEVES THE FIRST STATE FROM THE SAME LEAF", async () => {
    const sim = await AccountSimulator.liveAccount([F, B, C], 2n);
    sim.at(NOW);
    const store = await freshStore();
    const scope = await aCompanyMade(
      store,
      aSealedAccount(CO, ['f', 'b', 'c'], {
        createdAt: 'now',
        companyLabel: LABEL,
        contractAddress: ACCOUNT
      })
    );
    /* Each seat's own wallet signs its claim to the leaf the chain holds for it. */
    for (const [i, [n, device]] of (
      [
        ['F', F],
        ['B', B],
        ['C', C]
      ] as const
    ).entries()) {
      const filing: DirectoryFiling = {
        company: CO,
        version: i + 1,
        change: {
          kind: 'claim',
          entry: directoryEntryMade({
            company: CO,
            person: n.toLowerCase(),
            committeeKey: committee(n),
            opening: openingOf(n, device),
            signingSecret: signing[n].secret,
            viewingKey: KEY,
            signed: signDirectoryEntry(
              wallets[n],
              LABEL,
              ACCOUNT,
              new Uint8Array(32).fill(90 + i),
              signing[n].publicKey,
              hex(sim.leafOf(device))
            )
          })
        }
      };
      expect(await store.at(scope).write((ops) => ops.fileDirectory(filing))).toBe(true);
    }

    /* This server's own read, over the account's state as the indexer serves it: what the server's check of the filing seat is made against. */
    const asked: string[] = [];
    const chain = directoryChainFromTheContract({
      addressOf: async (id) => (id === CO ? ACCOUNT : null),
      contractState: async (address) => {
        asked.push(address);
        return served(sim);
      },
      readLedger: ledgerOf
    });
    const now = await directoryOf(store, chain, scope);
    /* RED WHEN: the server's read names a committee other than the one the account's state is held by. */
    expect(now.chain?.seats.committee).toEqual(
      [committee('F'), committee('B'), committee('C')].map((k) => ({ tag: k.tag, value: k.value.toLowerCase() }))
    );
    expect(now.chain?.seats.threshold).toBe(2);
    expect(now.chain?.approvals).toBe(2);
    /* RED WHEN: the server's read gives no seat bar, or one other than the account's threshold where the account stores no policy bar. */
    expect(now.chain?.seatBar).toBe(2);
    expect(asked).toEqual([ACCOUNT]);
    /* RED WHEN: the server's read takes the threshold alone as the seat bar, below the policy bar the account stores under its own key. */
    const barKey = pureCircuits.policyBarKey();
    const isBar = (k: Uint8Array) => k.length === barKey.length && k.every((b, i) => b === barKey[i]);
    const withABar = directoryChainFromTheContract({
      addressOf: async (id) => (id === CO ? ACCOUNT : null),
      contractState: async () => served(sim),
      readLedger: (data: unknown) => {
        const real = ledgerOf(data);
        return {
          signerLeaves: real.signerLeaves,
          signerRoles: real.signerRoles,
          threshold: real.threshold,
          thresholds: {
            member: (k) => isBar(k) || real.thresholds.member(k),
            lookup: (k) => (isBar(k) ? 3n : real.thresholds.lookup(k))
          }
        };
      }
    });
    expect((await withABar(CO, []))?.seatBar).toBe(3);
    /* RED WHEN: the server's read takes a seat's retirement from any key but the one the account records it under. */
    const [leaving, staying] = [hex(sim.leafOf(B)), hex(sim.leafOf(C))];
    const retiredKey = pureCircuits.retiredSeatKeyOf(fromHex(leaving));
    const isRetired = (k: Uint8Array) => k.length === retiredKey.length && k.every((b, i) => b === retiredKey[i]);
    const withARetirement = directoryChainFromTheContract({
      addressOf: async (id) => (id === CO ? ACCOUNT : null),
      contractState: async () => served(sim),
      readLedger: (data: unknown) => {
        const real = ledgerOf(data);
        return {
          ...real,
          signerRoles: {
            member: (k) => isRetired(k) || real.signerRoles.member(k),
            lookup: (k) => (isRetired(k) ? fromHex('5d'.repeat(32)) : real.signerRoles.lookup(k))
          }
        };
      }
    });
    const recorded = await withARetirement(CO, [leaving, staying]);
    expect([recorded?.retiredOnChain(leaving), recorded?.retiredOnChain(staying)]).toEqual(['5d'.repeat(32), null]);
    /* RED WHEN: the server's read does not hold the seats the account's signers' set holds, so it keeps no claim at all. */
    const atF = now.dir.seats.find((x) => x.person === 'f');
    /* RED WHEN: the server's directory holds a seat's wallet key or opening: it keeps each claim without opening it. */
    expect(now.dir.seats.every((x) => x.committeeKey === undefined && x.opening === undefined)).toBe(true);
    expect(atF?.seat).toBe(hex(sim.leafOf(F)));
    expect(now.dir.seats.map((x) => x.person).sort()).toEqual(['b', 'c', 'f']);
    /* A seat the account does not hold is not kept: RED WHEN the read answers for every seat asked about. */
    expect((await chain(CO, ['77'.repeat(32), hex(sim.leafOf(B))]))?.seats.seats).toEqual([hex(sim.leafOf(B))]);

    /* The device: the same filings replayed against its wallet's read of the same state, and the deploy. */
    const read = await holdersOnChain(ACCOUNT, LABEL, async () => hex(served(sim).serialize()), deployed);
    if (read.of !== 'read') throw new Error(`the wallet did not read the account: ${JSON.stringify(read)}`);
    const here = await directoryHere(
      {
        accountId: CO,
        label: LABEL,
        viewingKey: KEY,
        filings: async () => store.at(scope).read((reads) => reads.directoryFilingsOf()),
        holders: async () => ({ ...read.holders, account: ACCOUNT }),
        attested: async () => [],
        leaves: leavesOfTheContract,
        retiredOnChain: noRetirementOnChain,
        proposalIdentity: proposalIdentityOfTheContract,
        invitedSeats: invitedSeatsOfTheTestChain,
        /* F's founding batch anchored F's entry with the first state, judged by the committee F's wallet alone held then. */
        anchored: anchoredEntering(
          CO,
          () => [],
          foundedByF(hex(sim.leafOf(F)), {
            directory: (await store.at(scope).read((reads) => reads.directoryFilingsOf())).slice(0, 1),
            committee: [committee('F')]
          })
        )
      },
      { founding: true }
    );
    const founding = foundingSeatHere(here);
    /* RED WHEN: the seat the device takes the first state from is not the leaf the first anchor names, which the server keeps the founding signer's claim at. */
    expect(typeof founding === 'string' ? founding : founding.seat).toBe(hex(sim.leafOf(F)));
    expect(typeof founding === 'string' ? founding : founding.signingKey).toBe(signing.F.publicKey);
    expect(atF?.signingKey).toBe(signing.F.publicKey);
    /* And the first state F's seat signed is the one read: its pay-record key is the company's. */
    /* Every run the company's records name is listed, and none raised this proposal. */
    const first = (await store.at(scope).read((reads) => reads.directoryFilingsOf())).slice(0, 1);
    const records: CompanyRecordsHere = recordsOver(here, STATE, STATE, first);
    await expect(runRebuiltHere(records, CO, 'prp_2', KEY)).rejects.toThrow(
      /No payroll run of this company raised this proposal/
    );
    const { signedStateHere } = await import('vaults-web-shared/run-rebuilt-here.js');
    expect((await signedStateHere(recordsOver(here, STATE, STATE, first), CO, KEY)).payKey).toBe(PAY_KEY);

    /* RED WHEN: a state that will not open with this device's key is read as if it had opened. */
    await expect(signedStateHere(recordsOver(here, STATE, STATE, first), CO, newSymmetricKey())).rejects.toThrow(
      /cannot open the company's state with the key it holds/
    );
    /* RED WHEN: a first state F's seat signed with no pay-record key in it gives nonces made with no key. */
    const keyless = signedFoundingState(
      CO,
      sealState({ entries: [] }, { ...blinding, payRecordKey: undefined }, KEY, 0),
      signing.F.secret
    );
    await expect(signedStateHere(recordsOver(here, keyless, keyless, first), CO, KEY)).rejects.toThrow(
      /carries no pay-record key/
    );
  });

  it('A SECOND CLAIM TO THE FOUNDING SEAT, FILED FIRST BY ANOTHER WALLET ON THE COMMITTEE, IS NEVER BELIEVED; F RETIRED LATER STILL FOUNDED IT', async () => {
    const sim = await AccountSimulator.liveAccount([F, B, C], 2n);
    sim.at(NOW);
    /* The removal of F's seat is carried before its retirement is filed, so the account no longer holds the seat. */
    const removal = await approved(sim, F, removalPayloadFor(sim.leafOf(F)), 611, [F, B]);
    await sim.as(removal.by).removeSigner(sim.leafOf(F), removal.id);
    /* X's wallet is on the account's committee now - seated or not - and files a claim to F's leaf before F's own. */
    const X = identityFromSecret(new Uint8Array(32).fill(89));
    const xCommittee = committeeKeyFor(X, LABEL);
    const xSigning = newSigningKeypair();
    /* F's is the founding seat; B's and C's entries carry the invitation F's seat signed for them. */
    const claim = (
      version: number,
      person: string,
      committeeKey: { tag: string; value: string },
      signed: DirectoryEntryStatement,
      opening: SeatOpening,
      signingSecret: Hex
    ): DirectoryFiling => ({
      company: CO,
      version,
      change: {
        kind: 'claim',
        entry: directoryEntryMade({
          company: CO,
          person,
          committeeKey,
          signed,
          opening,
          signingSecret,
          viewingKey: KEY,
          ...(person === 'b' || person === 'c'
            ? {
                invited: invitedAsRaised(
                  {
                    company: CO,
                    invitation: invitationIdOf(newInvitationToken()),
                    person,
                    name: person,
                    role: 'admin',
                    leaf: signed.seat as Hex
                  },
                  signing.F.secret
                )
              }
            : {})
        })
      }
    });
    const leafOf = (d: typeof F) => hex(sim.leafOf(d));
    const filings: DirectoryFiling[] = [
      /* X hands over F's own opening: F's leaf, which was made for F's key and not X's. */
      claim(
        1,
        'x',
        xCommittee,
        signDirectoryEntry(X, LABEL, ACCOUNT, new Uint8Array(32).fill(99), xSigning.publicKey, leafOf(F)),
        openingOf('F', F),
        xSigning.secret
      ),
      claim(
        2,
        'f',
        committee('F'),
        signDirectoryEntry(wallets.F, LABEL, ACCOUNT, new Uint8Array(32).fill(90), signing.F.publicKey, leafOf(F)),
        openingOf('F', F),
        signing.F.secret
      ),
      claim(
        3,
        'b',
        committee('B'),
        signDirectoryEntry(wallets.B, LABEL, ACCOUNT, new Uint8Array(32).fill(91), signing.B.publicKey, leafOf(B)),
        openingOf('B', B),
        signing.B.secret
      ),
      claim(
        4,
        'c',
        committee('C'),
        signDirectoryEntry(wallets.C, LABEL, ACCOUNT, new Uint8Array(32).fill(92), signing.C.publicKey, leafOf(C)),
        openingOf('C', C),
        signing.C.secret
      )
    ];
    /* F retires, its removal carried by the chain, carrying the records-key statement F's own wallet signed. */
    const retireF: RetireChange = {
      kind: 'retire',
      seat: leafOf(F),
      threshold: 2,
      statement: signRecordsKey(wallets.F, LABEL, ACCOUNT, new Uint8Array(32).fill(90), leafOf(F))
    };
    filings.push({ company: CO, version: 5, change: retireF });
    /* The wallet's read of the account now: its seats, and a committee holding X's wallet beside the three seats'. */
    const now = RuntimeContractState.deserialize(stateBytesServedBy(sim));
    now.maintenanceAuthority = new RuntimeMaintenanceAuthority(
      [committee('F'), committee('B'), committee('C'), xCommittee],
      2,
      0n
    );
    const read = await holdersOnChain(ACCOUNT, LABEL, async () => hex(now.serialize()), deployed);
    if (read.of !== 'read') throw new Error(`the wallet did not read the account: ${JSON.stringify(read)}`);
    const here = await directoryHere(
      {
        accountId: CO,
        label: LABEL,
        viewingKey: KEY,
        filings: async () => filings,
        holders: async () => ({ ...read.holders, account: ACCOUNT }),
        attested: async () => [],
        leaves: leavesOfTheContract,
        retiredOnChain: retirementsOnChain(CO, [retireF]),
        proposalIdentity: proposalIdentityOfTheContract,
        invitedSeats: invitedSeatsOfTheTestChain,
        /* F's founding device witnessed both claims in the first batch, judged by the committee F's wallet alone held then. */
        anchored: anchoredEntering(
          CO,
          () => [],
          foundedByF(leafOf(F), { directory: filings.slice(0, 2), committee: [committee('F')] })
        )
      },
      { founding: true }
    );
    /* RED WHEN: a key on the committee but not the one F's leaf was made for is believed - X's claim, filed first, takes F's seat. */
    expect(here.dir.seats.find((x) => x.person === 'x')).toBeUndefined();
    const founding = foundingSeatHere(here);
    if (typeof founding === 'string') throw new Error(founding);
    expect([founding.person, founding.signingKey]).toEqual(['f', signing.F.publicKey]);
    /* RED WHEN: F's retirement, believed through the replay, takes the company's founding seat away with it. */
    expect(founding.retired).not.toBeNull();
    const { signedStateHere } = await import('vaults-web-shared/run-rebuilt-here.js');
    expect((await signedStateHere(recordsOver(here, STATE, STATE, filings.slice(0, 2)), CO, KEY)).payKey).toBe(PAY_KEY);
    /* RED WHEN: a first state X signed is believed through the claim X filed first. */
    const { filedBy: _f, ...unsignedState } = STATE;
    await expect(
      signedStateHere(
        recordsOver(here, signedWithItsEntry(unsignedState, xSigning.secret), STATE, filings.slice(0, 2)),
        CO,
        KEY
      )
    ).rejects.toThrow(/signed by a seat other than the founding signer's/);
  });
});
