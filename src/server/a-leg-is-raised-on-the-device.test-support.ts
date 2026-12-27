/** What the tests of a leg raised on a signer's device share: the company over real HTTP, the chain the test keeps, and each device's doors. */
import { AsyncLocalStorage } from 'node:async_hooks';

import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import type * as recordsKeyModule from 'midnight-identity/profile/records-key';
import { pureCircuits } from 'vaults-contracts/account';
import { newStateBlinding, sealState } from 'vaults-core/core/account.js';
import type * as cryptoModule from 'vaults-core/core/crypto.js';
import { type Hex, newWrappingKeypair, randomBytes, type Sealed, toHex } from 'vaults-core/core/crypto.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { CLOCK_AHEAD_SECONDS, newProposalId } from 'vaults-core/core/proposal-filing.js';
import { openSealedRun } from 'vaults-core/core/run-legs.js';
import type { Policy, SealedProposal, StateBlinding } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { buildRetryRun, buildRun, rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import {
  companyRecordEntry,
  proposalEntry,
  runEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { payKeysReadOff } from 'vaults-core/testing/pay-keys-a-wallet-reads-off-the-chain.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import {
  type GovernedCallOrder,
  type OpenedRound,
  refuseARaiseThatIsNotTheRecordedOne,
  refuseWhatThisDeviceDidNotOpen
} from 'vaults-web-shared/governed-call-builder.js';
import { spendingPolicyKeysOf } from 'vaults-web-shared/governed-call-builder.js';
import { openTheRoundHere } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { type LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { admitHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { drawRunHere, type RunDrawDoors } from 'vaults-web-shared/run-drawn-here.js';
import { type CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { chainReadThroughTheWallet } from 'vaults-web-shared/spending-policy-here.js';
import {
  anAccountLedger,
  payKeyEpochsOf
} from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import { anchoredOver, roundsOnATestChain } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSendsTo } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import type * as vaultPageDoorsModule from 'vaults-web-shared/vault-page-doors.js';
import { deviceSignerFrom, directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { type AccountLedgerView, refuseWhatThisDeviceDidNotMake } from 'vaults-web-shared/what-this-device-made.js';
import { afterEach, beforeAll, beforeEach, it as runnerIt, vi } from 'vitest';

import { theNetwork } from '../network-setting.js';
import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
import {
  ACME,
  acmeChain,
  acmeDirectory,
  acmeDirectoryDeps,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  CO,
  fromAda,
  KEY,
  LABEL,
  ORIGIN,
  readCompany,
  recordsUnder,
  type Seat,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { proposalRelayRoutes } from './proposal-relays.js';
import { runRoutes } from './run-routes.js';
/* Caches each signature check by key, signature and message: the tests read the directory dozens of times; a changed byte is asked afresh. */
vi.mock('vaults-core/core/crypto.js', async (importOriginal) => {
  const real = await importOriginal<typeof cryptoModule>();
  const answered = new Map<string, boolean>();
  return {
    ...real,
    verify: (message: string, signature: Hex, publicKey: Hex): boolean => {
      const key = `${publicKey}|${signature}|${message}`;
      let ok = answered.get(key);
      if (ok === undefined) {
        ok = real.verify(message, signature, publicKey);
        answered.set(key, ok);
      }
      return ok;
    }
  };
});
vi.mock('midnight-identity/profile/records-key', async (importOriginal) => {
  const real = await importOriginal<typeof recordsKeyModule>();
  const answered = new Map<string, boolean>();
  return {
    ...real,
    directoryEntrySignedBy: (...args: Parameters<typeof real.directoryEntrySignedBy>): boolean => {
      const key = `entry|${JSON.stringify(args)}`;
      let ok = answered.get(key);
      if (ok === undefined) {
        ok = real.directoryEntrySignedBy(...args);
        answered.set(key, ok);
      }
      return ok;
    },
    recordsKeySignedBy: (...args: Parameters<typeof real.recordsKeySignedBy>): boolean => {
      const key = `records|${JSON.stringify(args)}`;
      let ok = answered.get(key);
      if (ok === undefined) {
        ok = real.recordsKeySignedBy(...args);
        answered.set(key, ok);
      }
      return ok;
    }
  };
});
/* The company's one check as every reader here uses it, with one stand-in a case may set: the key epoch in force (`inForce`).
 * While set, a record handed over as sealed at an older epoch is refused; a reader that hands over no epoch never is. */
const oneCheck = vi.hoisted(() => ({ inForce: null as number | null }));
vi.mock('vaults-web-shared/vault-page-doors.js', async (importOriginal) => {
  const real = await importOriginal<typeof vaultPageDoorsModule>();
  return {
    ...real,
    judgeIn: (here: Parameters<typeof real.judgeIn>[0]) => {
      const judge = real.judgeIn(here);
      const refused = (sealedAt: number | undefined): string | null =>
        oneCheck.inForce !== null && typeof sealedAt === 'number' && sealedAt < oneCheck.inForce
          ? 'it is sealed under an older key than the one in force'
          : null;
      return Object.assign((...args: Parameters<typeof judge>) => refused(args[5]) ?? judge(...args), judge, {
        refusal: (...args: Parameters<typeof judge.refusal>) => {
          const says = refused(args[5]);
          return says === null ? judge.refusal(...args) : { code: 'sealed-under-an-older-key', says };
        }
      });
    }
  };
});
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
/** The day a payee leaves when a test marks them a leaver: their first day, with no month raised yet to leave out. */
export const LEFT = { leavingDate: '2026-10-01', pastDraft: async (): Promise<string[]> => [] };

/* The chain, as the test keeps it: the proposals it holds open, the payment entries it counts, and the account's marks. */
export const open = new Map<string, number>();
export const movements = new Set<string>();
/* What the account's map of roles holds, by key: a vault's policy marker, its policy's commitment. */
export const roles = new Map<string, string>();
/* The versions of the vault's spending-policy record the company's store holds. */
export const policyVersions: SealedCompanyRecord[] = [];
/* Every set of the account's entries the person's own wallet was asked about. */
export const rolesAsked: string[][] = [];
/* What the account writes under a vault's policy marker: any thirty-two bytes, for a marker is read as set or not. */
export const MARK = '01'.padEnd(64, '0');
/** Every set of payments the raising device asked its vault reader to fit: its vault and each payment's kind, token and amount. */
export const vaultAsks: { vault: string; payments: { kind: string; token: string; amount: string }[] }[] = [];
/** What a case may set on the chain stand-in; each is put back before the next case. */
export const knobs = {
  /** While set, what the raising device reads its vault to hold publicly. */
  heldPublicly: null as bigint | null,
  dropTheSend: false,
  /** Set by a case: the chain has taken nothing this file sends but these rounds, whatever the service answers. */
  theChainTookOnly: null as ReadonlySet<string> | null,
  /** While set, the account state the service serves says nobody is paid and commits to another pay-record key. */
  servedLies: false,
  /** The chain's pay keys after its first, oldest first, never put back: a chain's epochs only grow. */
  laterPayKeys: [] as Hex[],
  policy: { limitsByRole: {} } as Policy
};
const payRecordKeyOf = (blinding: StateBlinding): Hex => {
  if (blinding.payRecordKey === undefined)
    throw new Error('the state blinding this file makes carries no pay-record key');
  return blinding.payRecordKey;
};
export const STATE_BLINDING = newStateBlinding(MidnightCommitments.assetBlindingOf, `${'2a'.repeat(31)}00`);
export const PAY_RECORD_KEY = payRecordKeyOf(STATE_BLINDING);
const COMMITMENT = payKeyCommitmentOf(PAY_RECORD_KEY);
const commitmentsNow = (): Hex[] => [COMMITMENT, ...knobs.laterPayKeys.map(payKeyCommitmentOf)];
/** The entries the account this one replaces holds in its record of payments. */
export const movementsBefore = new Set<string>();
/** A device's keys: the company's one key, and the pay keys of the later epochs it was given, by their commitments. */
export const holdingPayKeys = (payKeys: readonly Hex[]) => ({
  epoch: 0,
  key: KEY,
  newest: 0,
  payKeys: new Map(payKeys.map((k) => [payKeyCommitmentOf(k), k] as const)),
  keyAt: (): Hex => KEY,
  sealing: () => ({ key: KEY, epoch: 0 })
});
export let records!: CompanyRecordsHereStore;
type CompanyRecordsHereStore = Parameters<Parameters<typeof aCompanyOfTwoSeats>[0] & {}>[1]['records'];

export const NETWORK = theNetwork();
export const VAULT = 'c5'.repeat(32) as Hex;
/* Whole seconds since the Unix epoch, a fixed noon after the payees' start date, so every window is a fixed distance from it. */
export const NOW = 1792065600;
/** The test a piece of work belongs to: a test the runner gave up on keeps running, and may not move the clock under the next one. */
const running = new AsyncLocalStorage<{ ended: boolean }>();
export const it = (name: string, body: () => Promise<void>): void => {
  runnerIt(name, async (context) => {
    const run = { ended: false };
    context.onTestFinished(() => {
      run.ended = true;
    });
    await running.run(run, body);
  });
};
/** Where the fake clock stands, in whole seconds: every device here reads the clock the test sets, never the real one. */
let clockStands = NOW;
const setClock = (at: number): void => {
  if (running.getStore()?.ended === true)
    throw new Error('the test that asked to move the clock has ended: the clock now belongs to the next test');
  clockStands = at;
  vi.setSystemTime(at * 1000);
};
/** Installs the clock a test runs on: only the date is faked, so waits on the real timers still happen. */
const installClock = (): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setClock(NOW);
};
const sentCall = (parsed: unknown): { circuit: string; proposal: string } => {
  if (typeof parsed !== 'object' || parsed === null || !('circuit' in parsed) || !('proposal' in parsed))
    throw new Error('the call sent here names no circuit and no proposal');
  return { circuit: String(parsed.circuit), proposal: String(parsed.proposal) };
};
const ledger = {
  wiring: 'simulated' as const,
  status: async (): Promise<LedgerStatus | null> => ({
    assets: [],
    openProposals: [...open].map(([id, approvals]) => ({ id: id as Hex, change: '00'.repeat(32) as Hex, approvals })),
    threshold: 1,
    vaultThresholds: [],
    signerCount: 2,
    movementCount: 0,
    retiredVaults: []
  }),
  submitProvenCall: async (_accountId: string, bytes: Uint8Array, circuit: string) => {
    if (knobs.dropTheSend) throw new Error('the node dropped the connection');
    const o = sentCall(JSON.parse(Buffer.from(bytes).toString('utf8')));
    if (o.circuit !== circuit)
      throw new NothingWasSent(`the door was told ${circuit} and handed ${o.circuit}. Nothing was sent.`);
    /* A raise counts its raiser, who here may approve on every vault, as the account's `propose` counts it. */
    if (circuit === 'propose') open.set(o.proposal, 1);
    return { ref: `ref-${open.size}`, at: new Date(clockStands * 1000).toISOString() };
  }
};

aCompanyOfTwoSeats(
  (app, deps) => {
    records = deps.records;
    app.use(
      runRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        directoryOf: deps.directoryOf,
        wiring: () => 'simulated'
      })
    );
    app.use(
      proposalRelayRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        ledger,
        directoryOf: deps.directoryOf,
        recordRefusal: () => undefined,
        wiring: () => 'simulated',
        proposalIdOf: (h, salt, vault) =>
          MidnightCommitments.proposalId(h as Hex, salt as Hex, vault as Hex | undefined)
      })
    );
    /* Ada's founding device anchors Acme's first state with its first roster: the state every raise here is composed from. */
  },
  { state: () => signedFoundingState(CO, sealState({ entries: [] }, STATE_BLINDING, KEY, 0), ADA.signingSecret as Hex) }
);

export const WINDOW = { opensAt: String(NOW + 3600), closesAt: String(NOW + 7200) };
export const addressOf = (n: number) => payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
export const pay = (n: number) => ({
  name: `Payee ${n}`,
  email: `payee${n}@acme.co`,
  title: 'Engineer',
  asset: TEST_NETWORK_COLOUR,
  baseAmount: 700000n + BigInt(n),
  classification: 'full-time' as const,
  startDate: '2026-10-01'
});
export const peopleOn = (s: Seat): PeopleDevice => ({
  company: ACME as InvitingCompany,
  signingSecret: s.signingSecret,
  signedInAs: s.person,
  view: listsOver(sendAs(s.person), ACME.id),
  writes: writesOver(sendAs(s.person)),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: s.entered
});
export const aPayee = async (
  n: number,
  paidAt = n,
  paid: { address: string; asset: string } = { address: addressOf(paidAt), asset: TEST_NETWORK_COLOUR }
) => {
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address: paid.address,
    payslipKey: newWrappingKeypair().publicKey
  });
  const made = await inviteHere(ACME, ADA, 'employee', { ...pay(n), asset: paid.asset }, ORIGIN, writesOver(fromAda));
  const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!;
  await admitHere(peopleOn(ADA), here, accepted.fingerprint);
  return made.person!;
};
const api = (s: Seat) => apiAs(s.person);
/** What the person's own wallet reads off the chain about payments: the chain as the test keeps it, never what is served. */
export const walletReads: string[][] = [];
/** Acme's directory with every spending policy version the test filed entered beside the service's manifest, as its seat entered it. */
export const checkedHere = checkedHeadsInMemory();
export const withThePolicies = (asked?: RecordsAsked) =>
  directoryHere(
    {
      ...acmeDirectoryDeps(),
      anchored: anchoredOver(
        apiAs('ada'),
        CO,
        acmeChain.read,
        () => policyVersions.map((r) => ({ entry: companyRecordEntry(r), signingSecret: ADA.signingSecret as Hex })),
        undefined,
        checkedHere
      )
    },
    asked
  );
/** This file's chain as every wallet reads it: a round it no longer holds was withdrawn; one a case marks `neverHeld` reads so. */
export const neverHeld = new Set<string>();
const watching = roundsOnATestChain(
  async () => [...open].map(([id, approvals]) => ({ id, approvals })),
  () => ['cancel']
);
const theChain = async (ids: readonly string[]) => {
  const read = await watching(ids);
  for (const id of neverHeld) if (id in read) read[id] = { held: 'never', approvals: 0 };
  if (knobs.theChainTookOnly !== null)
    for (const id of Object.keys(read)) if (!knobs.theChainTookOnly.has(id)) read[id] = { held: 'never', approvals: 0 };
  return read;
};
export const P: Parameters<typeof refuseWhatThisDeviceDidNotOpen>[0]['accountPure'] = pureCircuits;
export const recordsOn = (s: Seat): CompanyRecordsHere & { proposals: () => Promise<SealedProposal[]> } => ({
  oneOffs: noOneOffsHere(),
  directory: withThePolicies,
  people: () => readPeopleHere(peopleOn(s)),
  state: async (id) => (await recordsUnder()).get('state', id),
  runs: () => readCompany((r) => r.listRuns()),
  proposals: () => readCompany((r) => r.listProposals()),
  /* Where each proposal stands, as the person's own wallet reads this file's chain: what it holds open, and one it held and no longer does withdrawn. */
  roundsOnChain: theChain,
  /* The heads of the company's records this device checked: the raiser seals its latest, an approver approves over one of them. */
  checked: async () => {
    await withThePolicies();
    return checkedHere.read(CO);
  },
  roundIdentity: pureCircuits,
  payments: {
    payKeyCircuits: pureCircuits,
    paidOnceOf: pureCircuits.paidOnceOf,
    paidMovementOf: pureCircuits.paidMovementOf,
    read: async (entries) => {
      walletReads.push([...entries]);
      return {
        ...payKeysReadOff([PAY_RECORD_KEY, ...knobs.laterPayKeys]),
        held: entries.filter((e) => movements.has(e)),
        heldBefore: entries.filter((e) => movementsBefore.has(e)),
        openRounds: [...open.keys()].sort(),
        entries: movements.size
      };
    }
  },
  policy: async () => knobs.policy,
  spendingPolicies: {
    versions: async (id) => policyVersions.filter((r) => r.id === id),
    file: async () => {
      throw new Error('no policy is set in this file: each is filed as a seat filed it, by the test');
    },
    me: deviceSignerFrom(s.seat, toHex(new Uint8Array(32).fill(s.n + 100))),
    keys: async (input) => spendingPolicyKeysOf({ accountPure: P }, input),
    grantReaders: async () => [],
    /* The person's own wallet, reading the chain as the test keeps it - never the state the service serves. */
    onChain: chainReadThroughTheWallet(async (asked) => {
      rolesAsked.push([...asked]);
      return { roles: asked.map((key) => ({ key, value: roles.get(key) ?? null })) };
    })
  }
});
export const KEY1 = toHex(randomBytes(32)) as Hex;
/* The keys each case draws its run with: every key this file's records are sealed under (founding, and epoch 2 after a change).
 * A case that files a run under the changed key leaves a record every later draw still opens. */
const DRAWS_OVER_EVERY_EPOCH = {
  epoch: 0,
  key: KEY,
  newest: 0,
  payKeys: new Map(),
  keyAt: (e: number): Hex => (e === 2 ? KEY1 : KEY),
  sealing: () => ({ key: KEY, epoch: 0 })
};
export const drawingOn = (s: Seat): RunDrawDoors => ({
  view: viewOver(api(s), CO),
  accountId: CO,
  viewingKey: DRAWS_OVER_EVERY_EPOCH,
  keyEpoch: 0,
  signingSecret: s.signingSecret as Hex,
  company: { account: ADDRESS, label: LABEL },
  records: recordsOn(s),
  by: s.person,
  entered: s.entered
});

/** The account as the service serves it to the worker; while `servedLies`, it hides the open rounds and the payments. */
export const theChainNow = (): AccountLedgerView =>
  anAccountLedger({
    proposals: { member: (id) => !knobs.servedLies && open.has(toHex(id)) },
    movements: { member: (e) => !knobs.servedLies && movements.has(toHex(e)) },
    payKeyEpochs: payKeyEpochsOf(commitmentsNow())
  });
export const proved: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
/** What the worker runs before it builds a call, over the chain as the test holds it; the "proof" names the call. */
const builder = {
  governedCall: async (input: { order: GovernedCallOrder; opened: OpenedRound }) => {
    refuseWhatThisDeviceDidNotOpen({ accountPure: P }, input.order, input.opened);
    refuseWhatThisDeviceDidNotMake(
      {
        runPayload: pureCircuits.runPayload,
        vaultDetails,
        payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
        retrySaltOf: pureCircuits.retrySaltOf
      },
      input.opened,
      theChainNow(),
      input.order.circuit === 'propose' ? 'raise' : 'approve'
    );
    refuseARaiseThatIsNotTheRecordedOne({ accountPure: P }, input.order);
    proved.push(input);
    return {
      tx: Buffer.from(JSON.stringify({ circuit: input.order.circuit, proposal: input.order.proposal })).toString(
        'base64'
      )
    };
  }
};
/** Each seat whose device anchored the company's records after a raise, in order. */
export const anchorsAsked: string[] = [];
export const raisingOn = (s: Seat, at?: number): LegRaiseDoors => ({
  service: {
    ...governedCallServiceThrough(viewOver(api(s), CO)),
    callState: async () => ({ account: ADDRESS, blockHash: '', accountState: '', parameters: '' })
  },
  builder,
  material: { signingSecret: s.signingSecret as Hex, blinding: '00'.repeat(32) as Hex },
  accountId: CO,
  handOver: theWalletSendsTo(CO, ledger.submitProvenCall),
  records: recordsOn(s),
  holdings: {
    held: async (_vault, form) => ({
      of: 'held',
      amount: form === 'unshielded' && knobs.heldPublicly !== null ? knobs.heldPublicly : 10n ** 12n
    }),
    fits: async (vault, payments) => {
      vaultAsks.push({
        vault,
        payments: payments.map((p) => ({ kind: p.payee.kind, token: p.token, amount: String(p.amount) }))
      });
      return { of: 'fits' };
    }
  },
  filing: { seat: s.seat, keyEpoch: 0, salt: () => toHex(randomBytes(32)), newId: () => newProposalId() },
  company: { account: ADDRESS, label: LABEL },
  runs: {
    detailsOf: vaultDetails,
    runPayload: pureCircuits.runPayload,
    proposalIdOf: pureCircuits.proposalIdOf,
    noVault: pureCircuits.noVault,
    retrySaltOf: pureCircuits.retrySaltOf,
    buildRun,
    buildRetryRun,
    rootOfPayments
  },
  waitMs: 50,
  everyMs: 10,
  sleep: async () => undefined,
  ...(at === undefined ? {} : { now: () => new Date(at * 1000) }),
  /* Entered over the service's own manifest route; the anchor is recorded, never proved here. */
  recorded: {
    entered: s.entered,
    anchor: async () => {
      anchorsAsked.push(s.person);
      return { anchored: 0, head: '00'.repeat(32) };
    }
  }
});
export const RAISE = { viewingKey: KEY, vault: VAULT, ...WINDOW };
/** A signer's service doors, reading the company's proposals sealed as the service stores them. */
export const storedFor = (s: Seat) => ({
  ...governedCallServiceThrough(viewOver(api(s), CO)),
  sealedProposals: () => readCompany((r) => r.listProposals())
});
/** What a device hands the service's filing door: the proposal and, for a run, the run beside it. */
export type FiledRaise = Parameters<NonNullable<LegRaiseDoors['service']['file']>>[1];
/** `b` with its entries signed again by `by`, its run's at `version`: for one made before another raise of the run was filed. */
export const withItsRunEnteredAt = (b: FiledRaise, version: number, by = ADA): FiledRaise => ({
  ...b,
  entries: [runEntry(CO, b.run!, version), proposalEntry(CO, b.proposal)].map((e) =>
    signManifestEntry(CO, e, by.signingSecret as Hex)
  )
});
/** The raise as the service received it: the sealed proposal, and the run with its payslips. */
export interface PostedRaise extends Record<string, unknown> {
  proposal: { sealed: Sealed };
  run: { payslips: Record<string, unknown>[] };
}
const isPostedRaise = (x: unknown): x is PostedRaise =>
  typeof x === 'object' &&
  x !== null &&
  'proposal' in x &&
  typeof x.proposal === 'object' &&
  x.proposal !== null &&
  'sealed' in x.proposal &&
  'run' in x &&
  typeof x.run === 'object' &&
  x.run !== null &&
  'payslips' in x.run &&
  Array.isArray(x.run.payslips);
export const postedRaiseOf = (text: string): PostedRaise => {
  const parsed: unknown = JSON.parse(text);
  if (!isPostedRaise(parsed))
    throw new Error('what was posted is not a raise: it carries no sealed proposal or no run with payslips');
  return parsed;
};
/** The words the service refused with. */
export const errorOf = (body: unknown): string => {
  if (typeof body !== 'object' || body === null || !('error' in body)) throw new Error('the answer carries no error');
  return String(body.error);
};
export const filedNow = async () => ({
  runs: (await readCompany((r) => r.listRuns())).map((r) => JSON.stringify(r)).join('|'),
  proposals: (await readCompany((r) => r.listProposals())).length
});

export let runId = '';
/* Each test draws for a month of its own: the company keeps every run it filed, so a later test never draws over an earlier one. */
let month = 0;
export let period = '';
export const nextPeriod = (): string => {
  month += 1;
  return `${2030 + Math.floor((month - 1) / 12)}-${String(((month - 1) % 12) + 1).padStart(2, '0')}`;
};
beforeAll(async () => {
  installClock();
  try {
    await aPayee(61);
    await aPayee(62);
  } finally {
    vi.useRealTimers();
  }
});
beforeEach(async () => {
  installClock();
  open.clear();
  movements.clear();
  movementsBefore.clear();
  roles.clear();
  policyVersions.length = 0;
  rolesAsked.length = 0;
  vaultAsks.length = 0;
  knobs.heldPublicly = null;
  proved.length = 0;
  knobs.dropTheSend = false;
  knobs.servedLies = false;
  walletReads.length = 0;
  knobs.theChainTookOnly = null;
  knobs.policy = { limitsByRole: {} };
  period = nextPeriod();
  runId = (await drawRunHere(drawingOn(ADA), { period })).id;
});
afterEach(() => {
  vi.useRealTimers();
});

/** After the chain surely holds the leg's window closed, and a retry's window after that. */
export const AFTER = NOW + 7200 + CLOCK_AHEAD_SECONDS + 100;
export const RETRY = { viewingKey: KEY, vault: VAULT, opensAt: String(NOW + 8000), closesAt: String(NOW + 9000) };
/** An approver's device judged at `at`: a retry is approved only once its leg's own round can no longer pay everybody on it. */
export const atTime = async <T>(at: number, act: () => Promise<T>): Promise<T> => {
  const was = clockStands;
  setClock(at);
  try {
    return await act();
  } finally {
    if (running.getStore()?.ended !== true) setClock(was);
  }
};
export const legOf = async (id: string) => {
  const run = openSealedRun((await readCompany((r) => r.getRun(id)))!, KEY);
  return Object.values(run.payout!)[0]!;
};
/** What paying a leg is made with on a device: the contract's own circuits, and nobody yet recorded paid. */
export const PAYING = {
  detailsOf: vaultDetails,
  runPayload: pureCircuits.runPayload,
  proposalIdOf: pureCircuits.proposalIdOf,
  paidAmong: async () => null
};
export const approvingOn = (here: CompanyRecordsHere, id: string) =>
  openTheRoundHere(storedFor(BO), CO, id, KEY, false, here);

export { oneCheck };
