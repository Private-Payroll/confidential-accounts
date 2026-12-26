/* One company whose signers change on a stand-in chain, over real HTTP: Ada, Bo and Cy seated, each wallet's statement
   in the roster; the chain's account, the worker building a call and the deploy route's chain are the stand-ins. */
import { createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import { ContractDeploy, ContractMaintenanceAuthority, ContractState, Transaction } from '@midnightntwrk/ledger-v9';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type express from 'express';
import { identityFromSecret } from 'midnight-identity';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import type { Proposal } from 'vaults-contracts/account';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import type { SealedAnswer } from 'vaults-core/core/answer-opened.js';
import { type AssetId, assetIdHex } from 'vaults-core/core/assets.js';
import { servedAccountOf, servedProposalsOf } from 'vaults-core/core/company-records-served.js';
import { fromHex, type Hex, newBlinding, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import { signedFoundingRoster } from 'vaults-core/core/roster-record.js';
import { openSealedRun } from 'vaults-core/core/run-legs.js';
import type { Account, SealedRun } from 'vaults-core/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { signVaultKeys } from 'vaults-core/core/vault-keys.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { asThisRuntimeReadsIt } from 'vaults-core/midnight/contract-state-at.js';
import { GRANTS_RECORD } from 'vaults-core/midnight/grants-record.js';
import { cellsOf, SEALING_KEY_BYTES, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { openOneOff } from 'vaults-core/midnight/one-off-record.js';
import { payKeyCircuitsHere, payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { buildOneOffRun } from 'vaults-core/midnight/payout-tree.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { payRecordNonceOf } from 'vaults-core/midnight/run-keys.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { ChainHolders, CommitteeKey } from 'vaults-core/midnight/seat-directory.js';
import { policyBarKey } from 'vaults-core/midnight/spending-policy.js';
import {
  policyOpeningFromWire,
  policyOpeningToWire,
  sealSpendingPolicy
} from 'vaults-core/midnight/spending-policy-record.js';
import { startingLedgerFrom } from 'vaults-core/midnight/vault-circuits.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import {
  type AccountLedgerForAStart,
  adoptionRoundOf,
  digestOfHex,
  firstSecretRunCarriedOf,
  readersOnTheChain,
  secretRunOf,
  startStandingOf
} from 'vaults-core/midnight/vault-start.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import { aSeat } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { keyFileAround, operationHolding } from 'vaults-core/testing/an-operation-holding.js';
import { aVaultHolding, registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payKeysReadOff } from 'vaults-core/testing/pay-keys-a-wallet-reads-off-the-chain.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { directoryChangeFiledHere } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { keysByPurpose } from 'vaults-web-shared/keys-by-purpose.js';
import type { OneOffsHere } from 'vaults-web-shared/one-off-here.js';
import type { OneOffRaiseDoors } from 'vaults-web-shared/one-off-raised-here.js';
import type { OneOffRaisedHere, OneOffsRaised } from 'vaults-web-shared/one-off-under-way.js';
import { grantsHere, policyReadersIn, revokedAtHere } from 'vaults-web-shared/purpose-wraps.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { foldOffersHere, offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import { type RosterDoors, rosterHere, seatsAdmittedHere } from 'vaults-web-shared/roster-here.js';
import { type CompanyRecordsHere, signedStateHere } from 'vaults-web-shared/run-rebuilt-here.js';
import type { RemovalDoors } from 'vaults-web-shared/signer-removed-on-device.js';
import { spendingPolicyHere } from 'vaults-web-shared/spending-policy-read-here.js';
import { recordsHereServing } from 'vaults-web-shared/testing/a-device-reads-only-what-a-test-serves.js';
import {
  anAccountLedger,
  payKeyEpochsOf
} from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { leavesOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import {
  anchorFunctions,
  anchorSentInATest,
  roundsOnATestChain
} from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends, theWalletSendsTo } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import {
  foundingRecordsOver,
  storeReachOver,
  viewOpenedEachTime,
  viewOver
} from 'vaults-web-shared/testing/writes-over-a-send.js';
import { LEDGER_PARAMETERS_HEADER } from 'vaults-web-shared/vault-deposit-chain.js';
import { inFlightInMemory } from 'vaults-web-shared/vault-operation.test-support.js';
import {
  attestedIn,
  type DirectoryHere,
  directoryHere,
  directoryWithItsRecordsHere,
  judgeIn,
  leaversStatementIn
} from 'vaults-web-shared/vault-page-doors.js';
import { secretRunToWire, standingToWire } from 'vaults-web-shared/vault-worker-start.js';
import { beforeAll, expect } from 'vitest';
import { z } from 'zod';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  ACME_STATE,
  acmeChain,
  acmeDirectoryDeps,
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  chains,
  CO,
  everyRowHeld,
  FIRST_PAY_KEY,
  type HoldersInATest,
  keptNow,
  KEY,
  LABEL,
  policyBarHeld,
  readCompany,
  recordsUnder,
  retiredOnTheChain,
  type Seat,
  seatBoAs,
  seatOf,
  seatsTakenByInvitation,
  sendAs,
  served,
  SET_UP_WITHIN_MS,
  store
} from './a-company-of-two-seats.test-support.js';
import { companyVaultRoutes } from './company-vaults.js';
import { closingOf } from './proposal-closed-on-chain.js';
import { proposalRelayRoutes } from './proposal-relays.js';
import { companyScopeOf } from './request-scope.js';
import { runRoutes } from './run-routes.js';
import { signerRoutes } from './signer-routes.js';

/* Bo holds an admin's seat here, as his invitation gave it. */
seatBoAs('admin');

const { refuseARaiseThatIsNotTheRecordedOne, refuseWhatThisDeviceDidNotOpen, identityOfAChange, spendingPolicyKeysOf } =
  await import('vaults-web-shared/governed-call-builder.js');
const { pureCircuits } = await import('vaults-contracts/account');
const {
  pureCircuits: vaultPure,
  Contract: VaultContract,
  ledger: vaultLedgerOf
} = await import('vaults-contracts/vault');

export {
  acmeChain,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  chains,
  CO,
  everyRowHeld,
  keptNow,
  KEY,
  LABEL,
  readCompany,
  recordsUnder,
  type Seat,
  seatOf,
  sendAs,
  served,
  store
};

/** Cy, seated by Ada's invitation: the third seat, an admin. */
export const CY = seatOf('cy', 3, LABEL, ADDRESS, CO, ADA);
/** Each seated person's id in the roster. */
export const ID: Record<string, string> = { ada: 'sgn_ada', bo: 'sgn_bo', cy: 'sgn_cy' };
/** The seats a company of more than three signers seats after Cy's, as `aCompanyWhoseSignersChange` was asked. */
let more: readonly Seat[] = [];

/* ── the chain's account, stood in ────────────────────────────────────────── */

/** Every proposal the chain holds open, by its identity on chain: what it changes, the leaf it takes off or the address it invites, and who approved it. */
const open = new Map<
  string,
  {
    change: 'add' | 'remove' | 'run' | 'pay-key' | 'other';
    leaf: string | null;
    adopts?: string;
    approvedBy: Set<string>;
    raisedBy: string;
    head: string;
    seatBar?: number;
    opensAt?: number;
    closesAt?: number;
  }
>();
/** The call that closed each proposal the chain no longer holds open. */
const closedWith = new Map<string, string>();
/** The pay keys of the account's `payKeyEpochs`, oldest first: the chain keeps each one's commitment, a test the key. */
const payKeysOnTheChain: Hex[] = [FIRST_PAY_KEY];
/** The pay key of every epoch the test's chain holds, oldest first. */
export const payKeysOnTheChainNow = (): readonly Hex[] => [...payKeysOnTheChain];
/** The account's `seatWraps`: each recipient's wraps of the newest pay key, one per writer, as `sealToSeat` writes them. */
const seatWraps = new Map<string, Map<string, Hex>>();
/** The wraps the test's chain holds under `leaf`, one per writer; a removal is not stood in for here. */
export const wrapsOnTheChainOf = (leaf: string): readonly Hex[] => [
  ...(seatWraps.get(leaf.toLowerCase())?.values() ?? [])
];
/** The account's `openRuns`: the runs, one-off payments included, the test's chain holds open. */
export const openRunsOnTheChain = (): number => [...open.values()].filter((o) => o.change === 'run').length;
/** The vaults the account adopted on the test's chain. */
const adoptedVaults = new Set<string>();
/** The vaults the account adopted on the test's chain, in the order it adopted them. */
export const vaultsAdoptedOnTheChain = (): readonly Hex[] => [...adoptedVaults] as Hex[];
/** The proposals the chain holds open, by their identity there, each with what it changes: a run's and a one-off payment's are a `run`. */
export const openOnTheChain = (): readonly { readonly id: string; readonly change: string }[] =>
  [...open].map(([id, o]) => ({ id, change: o.change }));
/** The adoptions the chain holds open, each by its proposal's identity there and with its vault. */
export const adoptionsOpenOnTheChain = (): readonly { readonly id: string; readonly vault: string }[] =>
  [...open].flatMap(([id, o]) => (o.adopts === undefined ? [] : [{ id, vault: o.adopts }]));
/** What reached the service and the chain, in order: each directory version filed (`directory 5 retire`), each anchor
 * landed (`anchored`), and each call the chain took (`chain removeSignerAndSetThreshold removing <leaf>`). */
export const events: string[] = [];
/** Every run's proposal charged to its vault's period on the test's chain, by its identity there. */
export const chargedOnChain = new Set<string>();

/** What the anchor stand-in is handed for each anchor a device sends: the stand-in builder's output, not a proven transaction. The service never sees these in this test world, so a check of what a device sends reads them here. */
export const sentToTheChain: string[] = [];

/** The committee key the chain seats each new leaf with, as the joining wallet gives it. */
export const committeeKeyOfLeaf = new Map<string, CommitteeKey>();

const holdingNow = (): HoldersInATest => chains.get(CO)!;
/** The test's chain holds `seats`, at `approvals` and with `seatBar` the bar for a change of who is seated. */
export const holdingOf = (
  seats: readonly { seat: string; committeeKey: CommitteeKey }[],
  approvals = 1,
  seatBar = approvals
): ChainHolders => ({
  seats: { committee: seats.map((s) => s.committeeKey), threshold: 1, seats: seats.map((s) => s.seat) },
  approvals,
  seatBar
});
/** The account at a new threshold: the approvals a policy change needs stay as held, and the seat bar is the higher of the two. */
export const atTheThreshold = (h: HoldersInATest, threshold: number): HoldersInATest => {
  const policyBar = policyBarHeld(h);
  return { ...h, approvals: threshold, policyBar, seatBar: Math.max(threshold, policyBar ?? 0) };
};
/** The seats the test's chain holds now. */
export const seatsOnTheChain = (): readonly string[] => holdingNow().seats.seats;

/** The chain's own read of the account, as the service's relays read it. */
const status = async (accountId: string): Promise<LedgerStatus | null> => {
  if (accountId !== CO) return null;
  const h = holdingNow();
  return {
    assets: [],
    openProposals: [...open].map(([id, o]) => ({
      id: id as Hex,
      change: '00'.repeat(32) as Hex,
      approvals: o.approvedBy.size
    })),
    threshold: h.approvals,
    signerCount: h.seats.seats.length,
    vaultThresholds: policyBarHeld(h) === null ? [] : [{ vault: policyBarKey(), threshold: policyBarHeld(h)! }],
    movementCount: 0,
    retiredVaults: []
  };
};

/** What the account's map of roles holds for each vault's policy, by key: its marker and its commitment. */
const policyOnChain = new Map<string, string>();
/* A governed call as a seat's worker hands it to the test's chain: the seat that signs it and the order's fields this chain reads. */
const PROPOSAL = { proposal: z.string() };
const CALL_SENT = z.looseObject({
  signer: z.string(),
  order: z.discriminatedUnion('circuit', [
    z.looseObject({
      circuit: z.literal('propose'),
      ...PROPOSAL,
      governance: z
        .looseObject({ kind: z.string(), leaf: z.string().optional(), address: z.string().optional() })
        .optional(),
      adoption: z.looseObject({ vault: z.string() }).optional(),
      run: z.looseObject({ opensAt: z.string(), closesAt: z.string() }).optional(),
      payKey: z.looseObject({ kind: z.literal('pay-key'), commitment: z.string() }).optional()
    }),
    z.looseObject({ circuit: z.literal('approve'), ...PROPOSAL }),
    z.looseObject({ circuit: z.literal('adopt'), ...PROPOSAL, vault: z.string() }),
    z.looseObject({
      circuit: z.literal('removeSignerAndSetThreshold'),
      ...PROPOSAL,
      leaf: z.string(),
      retirement: z.string()
    }),
    z.looseObject({ circuit: z.literal('setThreshold'), ...PROPOSAL, threshold: z.string() }),
    z.looseObject({ circuit: z.literal('clearRun'), ...PROPOSAL }),
    z.looseObject({
      circuit: z.literal('setPolicy'),
      ...PROPOSAL,
      vault: z.string(),
      asset: z.string(),
      assetBlinding: z.string(),
      policy: z.unknown(),
      commitment: z.string()
    }),
    z.looseObject({ circuit: z.literal('cancel'), ...PROPOSAL }),
    z.looseObject({ circuit: z.literal('sealToSeat'), recipient: z.string(), wrap: z.string(), payKey: z.string() }),
    z.looseObject({
      circuit: z.literal('rotateCompanyKeys'),
      ...PROPOSAL,
      commitment: z.string(),
      previousPayKey: z.string(),
      payKey: z.string()
    })
  ])
});
/* The circuit a sent call names, read before its order is: a circuit this chain takes none of is refused by name. */
const CIRCUIT_SENT = z.looseObject({ order: z.looseObject({ circuit: z.string() }) });
const callSentIn = (bytes: Uint8Array) => {
  const sent: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  const read = CALL_SENT.safeParse(sent);
  if (read.success) return read.data;
  const named = CIRCUIT_SENT.safeParse(sent);
  throw new Error(
    named.success ? `this test's chain does not take ${named.data.order.circuit}` : 'not a governed call'
  );
};

/* The one door a governed call reaches the stand-in chain through: it keeps the open proposals, approvals, seats and
   bars and applies each call's effect, running no circuit (no removal count, no vacant slot, no threshold limits). */
const submitProvenCall = async (_accountId: string, bytes: Uint8Array, circuit: string) => {
  const { signer, order } = callSentIn(bytes);
  if (order.circuit !== circuit) throw new Error(`the door was told ${circuit} and handed ${order.circuit}`);
  const h = holdingNow();
  if (!h.seats.seats.includes(signer)) throw new Error('not a signer on this account');
  if (order.circuit === 'sealToSeat') {
    /* A wrap of the newest pay key under its writer, as the account's sealToSeat keeps it; a writer replaces only its own. */
    const to = order.recipient.toLowerCase();
    if (!h.seats.seats.includes(to)) throw new Error('that signer is not seated on this account');
    if (payKeyCommitmentOf(order.payKey as Hex) !== payKeyCommitmentOf(payKeysOnTheChain.at(-1)!))
      throw new Error('that pay key is not one a company can use');
    seatWraps.set(to, new Map(seatWraps.get(to)).set(signer, order.wrap.toLowerCase() as Hex));
    events.push('chain sealToSeat');
    return { ref: `ref-${events.length}`, at: new Date().toISOString() };
  }
  const proposal = order.proposal.toLowerCase();
  if (order.circuit === 'propose' && order.governance !== undefined) {
    const g = order.governance;
    /* The raise counts as its raiser's approval, as the account's `propose` counts it. */
    open.set(proposal, {
      change: g.kind === 'add-signer' ? 'add' : g.kind === 'remove-signer' ? 'remove' : 'other',
      leaf: (g.kind === 'add-signer' ? g.address : g.leaf)?.toLowerCase() ?? null,
      approvedBy: new Set([signer]),
      raisedBy: signer,
      head: acmeChain.head().toLowerCase(),
      seatBar: h.seatBar
    });
  } else if (order.circuit === 'propose' && order.adoption !== undefined) {
    open.set(proposal, {
      change: 'other',
      leaf: order.adoption.vault.toLowerCase(),
      adopts: order.adoption.vault.toLowerCase(),
      approvedBy: new Set([signer]),
      raisedBy: signer,
      head: acmeChain.head().toLowerCase()
    });
  } else if (order.circuit === 'propose' && order.run !== undefined) {
    /* A run, a one-off payment's included: raised as the account raises it, counting its raiser, who may approve here. */
    open.set(proposal, {
      change: 'run',
      leaf: null,
      approvedBy: new Set([signer]),
      raisedBy: signer,
      head: acmeChain.head().toLowerCase(),
      opensAt: Number(order.run.opensAt),
      closesAt: Number(order.run.closesAt)
    });
  } else if (order.circuit === 'propose' && order.payKey !== undefined) {
    open.set(proposal, {
      change: 'pay-key',
      leaf: order.payKey.commitment.toLowerCase(),
      approvedBy: new Set([signer]),
      raisedBy: signer,
      head: acmeChain.head().toLowerCase()
    });
  } else if (order.circuit === 'approve') {
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.has(signer)) throw new Error('you have already approved this proposal');
    o.approvedBy.add(signer);
  } else if (order.circuit === 'adopt') {
    /* A vault adopted once its adoption holds the account's approvals: this chain keeps which vaults the account adopted. */
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.size < h.approvals) throw new Error('not enough approvals');
    const vault = order.vault.toLowerCase();
    if (o.leaf !== vault) throw new Error('that proposal is not for this vault');
    adoptedVaults.add(vault);
    open.delete(proposal);
    closedWith.set(proposal, 'adopt');
  } else if (order.circuit === 'removeSignerAndSetThreshold') {
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.size < h.seatBar) throw new Error('not enough approvals');
    const leaf = order.leaf.toLowerCase();
    if (o.change !== 'remove' || o.leaf !== leaf) throw new Error('that proposal is not for this removal');
    if (!h.seats.seats.includes(leaf)) throw new Error('that signer is not seated on this account');
    if (h.seats.seats.length - 1 < h.seatBar) throw new Error('that would leave too few signers to approve anything');
    const at = h.seats.seats.indexOf(leaf);
    chains.set(CO, {
      ...h,
      seats: {
        ...h.seats,
        seats: h.seats.seats.filter((_, i) => i !== at),
        committee: h.seats.committee.filter((_, i) => i !== at)
      }
    });
    /* The account records the retirement the removal carries under the seat it takes off. */
    retiredOnTheChain.set(leaf, order.retirement.toLowerCase());
    acmeChain.carried(leaf, { proposal, head: o.head, seatBar: o.seatBar ?? h.seatBar });
    open.delete(proposal);
    closedWith.set(proposal, 'removeSignerAndSetThreshold');
  } else if (order.circuit === 'setThreshold') {
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.size < h.approvals) throw new Error('not enough approvals');
    chains.set(CO, atTheThreshold(h, Number(order.threshold)));
    open.delete(proposal);
    closedWith.set(proposal, 'setThreshold');
  } else if (order.circuit === 'clearRun') {
    /* A run charged to its vault's period: this chain keeps only that it was charged, and checks no period total, no policy and no proof. */
    if (!open.has(proposal)) throw new Error('there is no open proposal with that id');
    chargedOnChain.add(proposal);
  } else if (order.circuit === 'setPolicy') {
    /* A spending policy set once its proposal holds the approvals any change to a policy needs: this chain keeps the vault's marker and the policy's commitment, made with the account's own functions. */
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.size < Math.max(h.approvals, h.seatBar)) throw new Error('not enough approvals');
    const keys = spendingPolicyKeysOf(
      { accountPure: pureCircuits },
      {
        vault: order.vault,
        asset: order.asset,
        assetBlinding: order.assetBlinding,
        policy: policyOpeningToWire(policyOpeningFromWire(order.policy))
      }
    );
    if (keys.commitment?.toLowerCase() !== order.commitment.toLowerCase())
      throw new Error('the commitment is not the one the policy makes');
    policyOnChain.set(keys.onKey.toLowerCase(), '01');
    policyOnChain.set(keys.policyKey.toLowerCase(), keys.commitment.toLowerCase());
    /* The account raises the approvals a policy change needs to the policy's highest band, and never lowers them. */
    const most = Math.max(...policyOpeningFromWire(order.policy).terms.bands.map((b) => Number(b.approvals)));
    const policyBar = Math.max(policyBarHeld(h) ?? 0, most);
    chains.set(CO, { ...h, policyBar, seatBar: Math.max(h.approvals, policyBar) });
    open.delete(proposal);
    closedWith.set(proposal, 'setPolicy');
  } else if (order.circuit === 'rotateCompanyKeys') {
    /* A new pay-key epoch, as the account's rotateCompanyKeys starts one: approved, for this key, linked to the newest, no run open. */
    const o = open.get(proposal);
    if (o === undefined) throw new Error('there is no open proposal with that id');
    if (o.approvedBy.size < h.approvals) throw new Error('not enough approvals');
    if (o.change !== 'pay-key' || o.leaf !== order.commitment.toLowerCase())
      throw new Error('that proposal is not for this pay key');
    if (openRunsOnTheChain() > 0)
      throw new Error('a run is still open; close or finish every run, then change the pay key');
    if (order.previousPayKey.toLowerCase() !== payKeysOnTheChain.at(-1)!.toLowerCase())
      throw new Error('that pay key is not one a company can use');
    if (payKeyCommitmentOf(order.payKey as Hex) !== o.leaf)
      throw new Error('this device does not hold the new pay key');
    payKeysOnTheChain.push(order.payKey.toLowerCase() as Hex);
    open.delete(proposal);
    closedWith.set(proposal, 'rotateCompanyKeys');
  } else if (order.circuit === 'cancel') {
    open.delete(proposal);
    closedWith.set(proposal, 'cancel');
  } else {
    throw new Error(`this test's chain does not take ${order.circuit}`);
  }
  events.push(
    order.circuit === 'removeSignerAndSetThreshold'
      ? `chain removeSignerAndSetThreshold removing ${order.leaf.toLowerCase()}`
      : `chain ${order.circuit}`
  );
  return { ref: `ref-${events.length}`, at: new Date().toISOString() };
};
/** Each call a device here finishes, sent from its person's own wallet to the test's chain. */
export const takenByTheChain = theWalletSendsTo(CO, submitProvenCall);

/** The head the account's latest recovery carried out wrote: its `lastRecovery`, all zeroes until one is carried out. */
let lastRecovered = '00'.repeat(32);
/** The head the account's latest recovery carried out wrote, as the account's state holds it. */
export const lastRecoveryOnTheChain = (): string => lastRecovered;

/** A recovery of the record anchor as a signer's wallet hands it to the chain: what the account's `recoverAnchor` is called with. */
const RECOVERY = z.looseObject({
  circuit: z.literal('recoverAnchor'),
  signer: z.string(),
  previous: z.string(),
  batch: z.string(),
  held: z.looseObject({ approvals: z.number(), signerRoot: z.string() }),
  tag: z.string(),
  resumesFrom: z.string(),
  lastRecovery: z.string(),
  proposal: z.string()
});
type RecoveryOnTheWire = z.infer<typeof RECOVERY>;

/** A governed call, or a recovery of the record anchor, as the test's chain takes it from a signer's own wallet; a recovery at the
 * seat bar, while the latest recovery's head is still the one it names, no proof checked. */
export const governedCallOrRecoveryTaken = async (tx: string): Promise<void> => {
  const bytes = Buffer.from(tx, 'base64');
  const sent: unknown = JSON.parse(bytes.toString('utf8'));
  if (typeof sent === 'object' && sent !== null && 'order' in sent) {
    await submitProvenCall(CO, bytes, callSentIn(bytes).order.circuit);
    return;
  }
  const r = RECOVERY.parse(sent);
  const h = holdingNow();
  if (!h.seats.seats.includes(r.signer)) throw new Error('not a signer on this account');
  const id = r.proposal.toLowerCase();
  const o = open.get(id);
  if (o === undefined) throw new Error('there is no open proposal with that id');
  if (o.approvedBy.size < h.seatBar) throw new Error('not enough approvals');
  if (r.lastRecovery.toLowerCase() !== lastRecovered)
    throw new Error('another recovery was carried out since this one was raised');
  acmeChain.recover(r.previous, r.batch, r.held, r.tag, r.resumesFrom);
  lastRecovered = acmeChain.head().toLowerCase();
  open.delete(id);
  closedWith.set(id, 'recoverAnchor');
  events.push('chain recoverAnchor');
};

/** What `s`'s worker builds a recovery with against the test's chain: the account's state at one block, the latest
 * recovery's head, and the `recoverAnchor` call with the tag the device's material gives it, in the fallible section. */
export const recoveryBuiltBy = (s: Pick<Seat, 'seat'>) => ({
  accountCallChain: async () => ({ blockHash: 'b', accountState: acmeChain.head(), parameters: 'PP' }),
  lastRecovery: async () => lastRecovered,
  recoverAnchor: async (input: {
    account: string;
    material: { signingSecret: string; blinding: string };
    previous: string;
    batch: string;
    held: { approvals: number; signerRoot: string };
    resumesFrom: string;
    lastRecovery: string;
    proposal: string;
  }) => {
    const tag = await anchorFunctions.anchorTag({ account: input.account, material: input.material });
    const call: RecoveryOnTheWire = {
      circuit: 'recoverAnchor',
      signer: s.seat,
      previous: input.previous,
      batch: input.batch,
      held: input.held,
      tag,
      resumesFrom: input.resumesFrom,
      lastRecovery: input.lastRecovery,
      proposal: input.proposal
    };
    return { tx: Buffer.from(JSON.stringify(call)).toString('base64'), placement: 'fallible' as const };
  }
});

/* ── a vault deployed, adopted and started on the test's chain ────────────── */

/** The vaults deployed on the test's chain, each with the account and committee it was born held by. */
const deployed = new Map<
  string,
  { readonly account: string; readonly committee: readonly CommitteeKey[]; readonly threshold: number }
>();
/** What each deployed vault's ledger holds for its start: the commitment to its secret, each secret's root of copies,
 * the keys of the sealed copies written, and the secret whose every copy is written. */
const vaultLedgers = new Map<
  string,
  {
    nonceCommitment: Uint8Array;
    copiesWritten: Uint8Array;
    readonly roots: Map<string, string>;
    readonly copies: Set<string>;
  }
>();
/* A circuit's verifying key, as both the service's build and the vaults it deploys hold it. */
const verifierKeyOf = (circuit: string): Uint8Array => keyFileAround(`vk:${circuit}`);
/* The account's own circuits, as the service's build and the account on the test's chain hold them. */
const ACCOUNT_CIRCUITS = ['adopt', 'approve', 'propose'];
const keysOf = (circuits: readonly string[]): ReadonlyMap<string, Uint8Array> =>
  new Map(circuits.map((c) => [c, verifierKeyOf(c)]));
/* A contract's state as the service reads it: who holds it, its circuits with their keys, and for a vault the account it is pinned to. */
class StateOnTheTestChain {
  readonly maintenanceAuthority: { committee: CommitteeKey[]; threshold: number; counter: bigint };
  readonly operations = (): string[] => [...this.circuits];
  readonly operation = (c: string) => operationHolding(verifierKeyOf(c));
  readonly serialize = (): Uint8Array => new Uint8Array([1]);
  constructor(
    committee: readonly CommitteeKey[],
    threshold: number,
    counter: bigint,
    private readonly circuits: readonly string[],
    readonly ledger?: { readonly account: string },
    readonly vault?: string
  ) {
    this.maintenanceAuthority = {
      committee: committee.map((k) => ({ tag: k.tag, value: k.value })),
      threshold,
      counter
    };
  }
}
/* A state the vault routes hand back, read as the test's chain made it. */
const heldHere = (s: unknown): StateOnTheTestChain => {
  if (!(s instanceof StateOnTheTestChain)) throw new Error("a state this test's chain never served");
  return s;
};
const DEPLOY = z.looseObject({
  vault: z.string(),
  account: z.string(),
  committee: z.array(z.object({ tag: z.string(), value: z.string() })),
  threshold: z.number(),
  transaction: z.string()
});
type DeployOnTheWire = z.infer<typeof DEPLOY>;
/** A step of a vault's start as a seat's worker builds it here: the vault's first secret set, or one sealed copy of it written. */
export const VAULT_CALL = z.discriminatedUnion('vaultCall', [
  z.looseObject({
    vaultCall: z.literal('setNonceSecret'),
    vault: z.string(),
    proposal: z.string(),
    commitment: z.string(),
    copiesRoot: z.string()
  }),
  z.looseObject({
    vaultCall: z.literal('writeSecretCopy'),
    vault: z.string(),
    key: z.string(),
    commitment: z.string(),
    every: z.array(z.string())
  })
]);
type VaultCallOnTheWire = z.infer<typeof VAULT_CALL>;
/* A transaction a seat's worker built for the vault routes: a governed call, a step of a vault's start, or a vault's deploy. */
const vaultRouteTxOf = (bytes: Uint8Array) => {
  const sent: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (typeof sent === 'object' && sent !== null && 'order' in sent)
    return { kind: 'call' as const, call: callSentIn(bytes) };
  if (typeof sent === 'object' && sent !== null && 'vaultCall' in sent)
    return { kind: 'step' as const, step: VAULT_CALL.parse(sent) };
  return { kind: 'deploy' as const, deploy: DEPLOY.parse(sent) };
};
/* A transaction as the ledger reads it: a deploy is the vault's own deploy the worker built; a governed call or a sealed
   copy is one call; a vault's secret set asks the account's approval beside the vault's own call. */
export const txRead = (bytes: Uint8Array): Unproven => {
  const t = vaultRouteTxOf(bytes);
  if (t.kind === 'call') return callsIn([[ADDRESS, t.call.order.circuit]]);
  if (t.kind === 'step') {
    return t.step.vaultCall === 'setNonceSecret'
      ? callsIn([
          [ADDRESS, 'approveVaultChange'],
          [t.step.vault, 'setNonceSecret']
        ])
      : callsIn([[t.step.vault, 'writeSecretCopy']]);
  }
  return Transaction.deserialize('signature', 'pre-proof', 'pre-binding', fromHex(t.deploy.transaction as Hex));
};

/* A step of a vault's start as the test's chain takes it: the secret set under an open run holding its approvals, or
   one sealed copy written, the copies counted written once all are; no circuit runs and no proof is checked. */
export const vaultCallTaken = (c: VaultCallOnTheWire): void => {
  const v = vaultLedgers.get(c.vault.toLowerCase());
  if (v === undefined) throw new Error('the chain holds no vault at this address');
  if (c.vaultCall === 'setNonceSecret') {
    const id = c.proposal.toLowerCase();
    const o = open.get(id);
    if (o === undefined || o.change !== 'run') throw new Error('there is no open run with that id');
    if (o.approvedBy.size < holdingNow().approvals) throw new Error('not enough approvals');
    if (v.nonceCommitment.some((b) => b !== 0)) throw new Error('this vault already holds a secret');
    v.nonceCommitment = fromHex(c.commitment as Hex);
    v.roots.set(c.commitment.toLowerCase(), c.copiesRoot);
    open.delete(id);
    closedWith.set(id, 'setNonceSecret');
  } else {
    if (toHex(v.nonceCommitment).toLowerCase() !== c.commitment.toLowerCase())
      throw new Error('this copy is not of the secret the vault holds');
    v.copies.add(c.key);
    if (c.every.every((k) => v.copies.has(k))) v.copiesWritten = fromHex(c.commitment as Hex);
  }
  events.push(`chain ${c.vaultCall}`);
};

/* A map of the vault's ledger over entries keyed by lower-case hex, answering as the compiled ledger's own maps do. */
const ledgerMapOver = <V>(entries: ReadonlyMap<string, V>) => ({
  isEmpty: () => entries.size === 0,
  size: () => BigInt(entries.size),
  member: (k: Uint8Array) => entries.has(toHex(k).toLowerCase()),
  lookup: (k: Uint8Array): V => {
    const value = entries.get(toHex(k).toLowerCase());
    if (value === undefined) throw new Error('the vault holds no entry under that key');
    return value;
  },
  [Symbol.iterator]: () => [...entries].map(([k, v]): [Uint8Array, V] => [fromHex(k as Hex), v])[Symbol.iterator]()
});

/* A vault's ledger as its start reads it, from what the test's chain holds for it. */
const vaultLedgerForAStart = (vault: string) => {
  const v = vaultLedgers.get(vault.toLowerCase());
  const nonceCommitment = v?.nonceCommitment ?? new Uint8Array(32);
  const copiesWritten = v?.copiesWritten ?? new Uint8Array(32);
  const roots = new Map([...(v?.roots ?? [])].map(([k, root]) => [k, digestOfHex(root)]));
  const copies = new Map([...(v?.copies ?? [])].map((k): [string, Uint8Array[]] => [k, []]));
  return {
    nonceCommitment,
    copiesWritten,
    copiesRoot: ledgerMapOver(roots),
    copies: ledgerMapOver(copies),
    started: nonceCommitment.some((b) => b !== 0) && toHex(copiesWritten) === toHex(nonceCommitment)
  };
};

/** A vault's deploy a wallet sent, taken onto the test's chain: held by whom it was born held by, its ledger empty. */
export const vaultDeployTaken = (tx: string): void => {
  const t = vaultRouteTxOf(new Uint8Array(Buffer.from(tx, 'base64')));
  if (t.kind !== 'deploy') throw new Error("this is no vault's deploy");
  const vault = t.deploy.vault.toLowerCase();
  if (deployed.has(vault)) throw new Error('the chain already holds a contract at this address');
  deployed.set(vault, { ...t.deploy, account: t.deploy.account.toLowerCase() });
  const empty = new Uint8Array(32);
  vaultLedgers.set(vault, { nonceCommitment: empty, copiesWritten: empty, roots: new Map(), copies: new Set() });
  events.push('chain deploy');
};

/** What a wallet here holds a new vault's deploy to: this chain's circuits, its state read through the vault's own ledger. */
export const vaultDeployExpectedHere = async (
  of: Pick<VaultDeployExpectations, 'account' | 'holders'>
): Promise<VaultDeployExpectations> => ({
  ...of,
  verifierKeys: keysOf(VAULT_CIRCUITS),
  startingLedgerOf: (state) => {
    if (!(state instanceof ContractState)) throw new Error("this is no contract's state");
    return startingLedgerFrom(vaultLedgerOf(asThisRuntimeReadsIt(state).data));
  }
});

/* The service's vault routes over the test's chain: the account read as born held by the chain's committee. */
const vaultRoutes = (deps: { signedIn: express.RequestHandler; member: express.RequestHandler }): express.Router =>
  companyVaultRoutes({
    signedIn: deps.signedIn,
    member: deps.member,
    store: store(),
    company: async (id) =>
      id === CO
        ? {
            address: ADDRESS as Hex,
            threshold: holdingNow().approvals,
            seats: holdingNow().seats.seats.length,
            vaultThresholds: [],
            retiredVaults: [],
            openProposals: []
          }
        : null,
    ledger: {},
    chain: {
      contractState: async (address) => {
        if (String(address).toLowerCase() === String(ADDRESS).toLowerCase()) {
          const h = holdingNow();
          return new StateOnTheTestChain(h.seats.committee, h.seats.threshold, 1n, ACCOUNT_CIRCUITS);
        }
        const vault = String(address).toLowerCase();
        const v = deployed.get(vault);
        return v === undefined
          ? null
          : new StateOnTheTestChain(v.committee, v.threshold, 0n, VAULT_CIRCUITS, { account: v.account }, vault);
      },
      accountVaults: async () => vaultsAdoptedOnTheChain(),
      startingLedgerOf: (s) => {
        /* A deploy's own state is the ledger's, read as the service reads one; a state this chain served is its own. */
        if (s instanceof ContractState) return startingLedgerFrom(vaultLedgerOf(asThisRuntimeReadsIt(s).data));
        const { ledger, vault } = heldHere(s);
        if (ledger === undefined) throw new Error("the account's state is no vault's");
        const { account } = ledger;
        const v = vaultLedgerForAStart(vault ?? '');
        return {
          account,
          notes: 0n,
          payments: 0n,
          nonceCommitment: toHex(v.nonceCommitment),
          copiesWritten: toHex(v.copiesWritten),
          splitJournal: 0n,
          secretCopies: BigInt(
            (vaultLedgers.get(vault ?? '')?.roots.size ?? 0) * 3 + (vaultLedgers.get(vault ?? '')?.copies.size ?? 0)
          ),
          deposits: 0n,
          reserved: 0n,
          retired: false,
          converterSet: false,
          started: v.started
        };
      }
    },
    verifierKeys: async () => keysOf(VAULT_CIRCUITS),
    account: { circuits: ACCOUNT_CIRCUITS, verifierKeys: async () => keysOf(ACCOUNT_CIRCUITS) },
    readers: { proven: async (bytes) => txRead(bytes), finished: async (bytes) => txRead(bytes) }
  });

/*
 * What the account holds for a vault's start as the test's chain reads it: the vaults it adopted, its open proposals and
 * the approvals each counts, and the window of each open run. No vault has a bar of its own here.
 */
type AccountForAStart = AccountLedgerForAStart & Parameters<typeof readersOnTheChain>[0];
const accountForAStart = (sealingKeyOf: (leaf: string) => Uint8Array | null): AccountForAStart => {
  const keyOf = (seat: Uint8Array): Uint8Array | null => sealingKeyOf(toHex(seat).toLowerCase());
  const at = (id: Uint8Array) => open.get(toHex(id).toLowerCase());
  const records = [...open].map(([id, o]): [Uint8Array, Proposal] => [
    fromHex(id as Hex),
    aProposalRecord({ window: { opensAt: BigInt(o.opensAt ?? 0), closesAt: BigInt(o.closesAt ?? 0) } })
  ]);
  const record = (id: Uint8Array) => records.find(([k]) => toHex(k) === toHex(id))?.[1];
  const isRun = (id: Uint8Array) => at(id)?.change === 'run' && at(id)?.closesAt !== undefined;
  return anAccountLedger({
    threshold: BigInt(holdingNow().approvals),
    vaults: { member: (v) => adoptedVaults.has(toHex(v).toLowerCase()) },
    thresholds: { member: () => false, lookup: () => 0n },
    proposals: {
      member: (id) => at(id) !== undefined,
      lookup: (id) => record(id)!,
      [Symbol.iterator]: () => records[Symbol.iterator]()
    },
    proposalState: { member: isRun },
    approvalCounts: { lookup: (id) => ({ read: () => BigInt(at(id)?.approvedBy.size ?? 0) }) },
    sealingKeys: {
      member: (seat) => keyOf(seat) !== null,
      lookup: (seat) => {
        const key = keyOf(seat);
        if (key === null) throw new Error('this seat has published no sealing key on the account');
        return cellsOf(key, SEALING_KEY_BYTES);
      }
    },
    /* No vault is retired on the test's chain. */
    retiredAt: { member: () => false },
    removals: 0n
  });
};

const START_CIRCUITS = { vault: vaultPure, account: pureCircuits } as Parameters<typeof startStandingOf>[0];
type RunOnTheWire = {
  readonly vault: string;
  readonly commitment: string;
  readonly copiesRoot: string;
  readonly copies: readonly { readonly reader: string }[];
};
const copyKeyOf = (run: RunOnTheWire, place: number): string =>
  toHex(vaultPure.copyKeyOf(fromHex(run.commitment as Hex), fromHex(run.copies[place]!.reader as Hex), BigInt(place)));

/* The vault's constructor calls no witness; the contract still asks that both exist. */
const NO_WITNESSES = {
  noteToSpend: () => {
    throw new Error('none');
  },
  nonceSecret: () => {
    throw new Error('none');
  }
};
/* What the compiled vault's own constructor makes for `account`, held by `holders` from its first transaction. */
const vaultBornHeld = async (
  account: string,
  holders: { readonly committee: readonly CommitteeKey[]; readonly threshold: number }
): Promise<ContractState> => {
  const { currentContractState } = await new VaultContract(NO_WITNESSES).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: fromHex(account as Hex) }
  );
  const state = ContractState.deserialize((currentContractState as { serialize(): Uint8Array }).serialize());
  state.maintenanceAuthority = new ContractMaintenanceAuthority(
    holders.committee.map((k) => {
      if (k.tag !== 'schnorr') throw new Error('a committee key here is a Schnorr key');
      return { tag: k.tag, value: k.value };
    }),
    holders.threshold,
    0n
  );
  return state;
};

/** A vault's serialized state as the indexer answers it, or null where the chain holds none: what the compiled vault's
 * own constructor makes for its account, held by the committee it was born held by. */
export const vaultStateOnTheChain = async (address: string): Promise<string | null> => {
  const v = deployed.get(address.toLowerCase());
  if (v === undefined) return null;
  return Buffer.from((await vaultBornHeld(v.account, v)).serialize()).toString('hex');
};

/* The chain's current parameters as the indexer answers them: the ledger's own header, which is all a device checks. */
const PARAMETERS = Buffer.from(`${LEDGER_PARAMETERS_HEADER}..`).toString('base64');

/** What `s`'s worker builds and reads a vault with on the test's chain: its deploy, the vault as deployed, where its start
 * stands (by the contracts' own pure circuits), its secret set and each sealed copy written. */
export const vaultBuiltBy = (s: Pick<Seat, 'seat'>, sealingKeyOf: (leaf: string) => Uint8Array | null) => ({
  bornHeldVault: async (input: {
    account: string;
    holders: { committee: readonly CommitteeKey[]; threshold: number };
  }) => {
    const state = await vaultBornHeld(input.account, input.holders);
    for (const circuit of VAULT_CIRCUITS) state.setOperation(circuit, operationHolding(verifierKeyOf(circuit)));
    /* The ledger derives the vault's address from the deploy it carries. */
    const transaction = callsIn([], { deploys: [state] });
    const deploy = [...(transaction.intents?.values() ?? [])][0]?.actions[0];
    if (!(deploy instanceof ContractDeploy)) throw new Error('the transaction built carries no deploy');
    const vault = deploy.address.toLowerCase();
    const wire: DeployOnTheWire = {
      vault,
      account: input.account.toLowerCase(),
      committee: [...input.holders.committee],
      threshold: input.holders.threshold,
      transaction: toHex(transaction.serialize())
    };
    return {
      vault,
      tx: Buffer.from(JSON.stringify(wire)).toString('base64'),
      landsBy: Date.now() + 30 * 60_000
    };
  },
  vaultAsDeployed: async (input: {
    vault: string;
    account: string;
    holders: { committee: readonly CommitteeKey[]; threshold: number } | 'at-its-deploy';
  }) => {
    const v = deployed.get(input.vault.toLowerCase());
    if (v === undefined) return { refusal: 'the chain holds no vault at this address. Nothing was sent.' };
    const same =
      v.account === input.account.toLowerCase() &&
      /* This company's super admins never change here, so who held it when a vault was made is who the vault names. */
      (input.holders === 'at-its-deploy' ||
        (v.threshold === input.holders.threshold &&
          JSON.stringify(v.committee) === JSON.stringify(input.holders.committee)));
    return { refusal: same ? null : "this vault was not created held by the company's committee. Nothing was sent." };
  },
  chainAtOneBlock: async (input: { vault: string }) =>
    deployed.has(input.vault.toLowerCase())
      ? {
          blockHash: 'b',
          vaultState: '',
          zswapState: '',
          parameters: PARAMETERS,
          accountState: acmeChain.head(),
          account: ADDRESS
        }
      : null,
  startStanding: async (input: {
    vault: string;
    now: string;
    secret?: string;
    readers?: readonly string[];
    previous?: string;
    earlier?: readonly string[];
    window?: { opensAt: string; closesAt: string };
    again?: string;
  }) => {
    const account = accountForAStart(sealingKeyOf);
    const run =
      input.secret === undefined
        ? undefined
        : secretRunOf(START_CIRCUITS, {
            vault: input.vault as Hex,
            secret: input.secret as Hex,
            readers: readersOnTheChain(account, input.readers ?? []),
            ...(input.previous === undefined ? {} : { previous: input.previous })
          });
    const standing = startStandingOf(START_CIRCUITS, {
      vault: input.vault as Hex,
      account,
      vaultLedger: vaultLedgerForAStart(input.vault),
      ...(run === undefined ? {} : { run, ...(input.earlier === undefined ? {} : { earlier: input.earlier }) }),
      now: BigInt(input.now),
      approvedHere: (id) => open.get(toHex(id).toLowerCase())?.approvedBy.has(s.seat) ?? false,
      ...(input.window === undefined
        ? {}
        : { window: { opensAt: BigInt(input.window.opensAt), closesAt: BigInt(input.window.closesAt) } }),
      ...(input.again === undefined ? {} : { again: input.again as Hex })
    });
    return { standing: standingToWire(standing), ...(run === undefined ? {} : { run: secretRunToWire(run) }) };
  },
  setNonceSecret: async (input: { vault: string; run: RunOnTheWire; proposal: string }) => {
    const wire: VaultCallOnTheWire = {
      vaultCall: 'setNonceSecret',
      vault: input.vault.toLowerCase(),
      proposal: input.proposal,
      commitment: input.run.commitment,
      copiesRoot: input.run.copiesRoot
    };
    return { tx: Buffer.from(JSON.stringify(wire)).toString('base64') };
  },
  writeSecretCopy: async (input: { vault: string; run: RunOnTheWire; place: number }) => {
    const wire: VaultCallOnTheWire = {
      vaultCall: 'writeSecretCopy',
      vault: input.vault.toLowerCase(),
      key: copyKeyOf(input.run, input.place),
      commitment: input.run.commitment,
      every: input.run.copies.map((_, place) => copyKeyOf(input.run, place))
    };
    return { tx: Buffer.from(JSON.stringify(wire)).toString('base64') };
  },
  secretIsTheVaults: async (input: { vault: string; secret: string }) => {
    const held = vaultLedgers.get(input.vault.toLowerCase())?.nonceCommitment;
    return (
      held !== undefined &&
      toHex(vaultPure.secretCommitmentOf(fromHex(input.vault as Hex), fromHex(input.secret as Hex))) === toHex(held)
    );
  }
});

/** A wallet taking the seat an approved proposal invites, as `seatInvited` does: the address made from its coin key and
 * salt must be the one invited, at the seat bar; the seat is its own leaf, at the list's end; no proof is checked. */
export const theInviteeTakesTheSeatHere = (
  proposal: string,
  holder: { readonly coinPublicKey: string; readonly addressSalt: string },
  leaf: string
): void => {
  const h = holdingNow();
  const id = proposal.toLowerCase();
  const o = open.get(id);
  if (o === undefined) throw new Error('there is no open proposal with that id');
  const address = MidnightCommitments.inviteAddressOf(
    holder.coinPublicKey.toLowerCase() as Hex,
    holder.addressSalt.toLowerCase() as Hex
  ).toLowerCase();
  if (o.change !== 'add' || o.leaf !== address)
    throw new Error('that proposal does not invite this wallet with these rights');
  if (o.approvedBy.size < h.seatBar) throw new Error('not enough approvals');
  const seat = leaf.toLowerCase();
  if (h.seats.seats.includes(seat)) throw new Error('that signer is already seated on this account');
  const key = committeeKeyOfLeaf.get(seat);
  if (key === undefined) throw new Error('the test gave no committee key for this leaf');
  chains.set(CO, {
    ...h,
    seats: { ...h.seats, seats: [...h.seats.seats, seat], committee: [...h.seats.committee, key] }
  });
  open.delete(id);
  closedWith.set(id, 'seatInvited');
  seatsTakenByInvitation.set(id, seat);
  events.push(`chain seatInvited ${seat}`);
};

const roundsHere = roundsOnATestChain(
  async () =>
    [...open].map(([id, o]) => ({
      id,
      approvals: o.approvedBy.size,
      approvedBy: o.approvedBy,
      raisedBy: o.raisedBy,
      /* The head is read as the raise lands, so no anchor lands between them in its block here. */
      ...(o.seatBar === undefined ? {} : { atRaise: { head: o.head, seatBar: o.seatBar } }),
      ...(o.opensAt === undefined ? {} : { opensAt: o.opensAt })
    })),
  (id) => {
    const c = closedWith.get(id);
    return c === undefined ? [] : [c];
  }
);
/** Where each proposal stands on the test's chain, as each wallet reads it; an open run also says the approvals it needs,
 * the account's own, as no vault has a bar here and no signer was removed since a run was raised. */
export const theChain = async (chainIds: readonly string[], seat?: string): ReturnType<typeof roundsHere> => {
  const rounds = await roundsHere(chainIds, seat);
  return Object.fromEntries(
    Object.entries(rounds).map(([id, r]) => [
      id,
      r.held === 'open' && open.get(id)?.change === 'run' ? { ...r, needed: holdingNow().approvals } : r
    ])
  );
};

/* ── the company: three seats, every wallet's statement in the roster ─────── */

const signerOf = (s: Seat) => ({
  id: ID[s.person]!,
  leafCommitment: s.seat as Hex,
  userId: s.person,
  name: s.person,
  status: 'active' as const,
  signingPublicKey: s.statement.signingKey as Hex,
  wrappingPublicKey: 'ab'.repeat(32) as Hex,
  role: 'admin' as const
});
/** What a seat's wallet released for the company, and the statement it signed over the records key. */
export const walletOf = (s: { n: number; seat: string }) => ({
  companyKey: toHex(new Uint8Array(32).fill(s.n + 100)) as Hex,
  recordsKey: signRecordsKey(
    identityFromSecret(new Uint8Array(32).fill(s.n)),
    LABEL,
    ADDRESS,
    new Uint8Array(32).fill(s.n + 100),
    s.seat
  )
});
/** Acme's first roster, filed by Ada's founding seat with her vault keys. */
const firstRoster = () => {
  const adas = walletOf(ADA).recordsKey;
  const signers = [ADA, BO, CY, ...more].map(signerOf).map((x) =>
    x.id !== ID.ada
      ? x
      : {
          ...x,
          vaultKeys: signVaultKeys(
            CO,
            ID.ada!,
            {
              committeeKey: ADA.committeeKey,
              recordsKey: adas.recordsKey as Hex,
              recordsKeyStatement: adas.signature as Hex,
              recordsKeySeat: ADA.seat as Hex
            },
            ADA.signingSecret as Hex
          )
        }
  );
  return signedFoundingRoster(CO, { name: 'Acme', signers }, KEY, ADA.signingSecret as Hex);
};

/* ── one device of one seat ─────────────────────────────────────────────── */

/** A device's read of the company's `api`, as the page's own `api` reads it: a refusal throws, with the service's words. */
export const api = (person: string) => apiAs(person);

/** One seat's device reading and filing the roster under the filing key its entry names. */
export const rosterDoorsOf = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>): RosterDoors => ({
  view: viewOver(api(s.person), CO),
  accountId: CO,
  viewingKey: KEY,
  signingSecret: s.signingSecret as Hex,
  label: LABEL,
  account: ADDRESS,
  reads: acmeReads,
  entered: s.entered
});
/** The records-key statements the roster this device believes holds, as the page reads them (`attestedIn`). */
export const attestedByTheRoster = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>) => async () =>
  attestedIn((await rosterHere(rosterDoorsOf(s))).account);
/** The company's directory and records as `s`'s device believes them, its statements read from the roster it believes. */
export const directoryOf =
  (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>) =>
  (asked?: RecordsAsked): Promise<DirectoryHere> =>
    directoryHere({ ...acmeDirectoryDeps(), attested: attestedByTheRoster(s) }, asked);

/** Every version of the company's read grants as the service keeps them. */
export const grantsKept = async (): Promise<readonly SealedCompanyRecord[]> =>
  (await recordsUnder()).versions(GRANTS_RECORD.kind, GRANTS_RECORD.id);

/** What `s`'s device anchors and files a directory change through, against the test's chain. */
export const anchorDoorsOf = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>): AnchorDoorsBare => ({
  accountId: CO,
  material: {
    signingSecret: s.signingSecret as Hex,
    blinding: '22'.repeat(32) as Hex,
    scope: '33'.repeat(32) as Hex
  },
  manifest: manifestServiceOf(serviceSource(api(s.person), CO)),
  tree: treeServiceOf(serviceSource(api(s.person), CO)),
  directory: () => directoryWithItsRecordsHere({ ...acmeDirectoryDeps(), attested: attestedByTheRoster(s) }),
  directoryFilings: () => readCompany((r) => r.directoryFilingsOf()),
  fileDirectory: async (filing) => {
    const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${filing.version}`, {
      method: 'POST',
      body: JSON.stringify(filing)
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    events.push(`directory ${filing.version} ${filing.change.kind}`);
  },
  onChain: acmeChain.onChain,
  service: {
    callState: async () => ({ account: ADDRESS, accountState: acmeChain.head(), parameters: '', blockHash: 'b' }),
    sealedProposals: (c) => readCompany((r) => r.listProposals(), c),
    foundingRecords: foundingRecordsOver(api(s.person), CO)
  },
  handOver: theWalletSends(async (tx) => {
    sentToTheChain.push(Buffer.from(tx, 'base64').toString('utf8'));
    const { previous, batch, held, tag } = anchorCallOf(tx);
    acmeChain.move(previous, batch, held, tag);
    events.push('anchored');
  }),
  builder: { ...anchorFunctions, anchor: anchorSentInATest }
});

/** Every batch of the company's records `s`'s device reads, judged from the company's first header: where the check stopped, if it did. */
export const recordsReadBy = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>, asked: RecordsAsked) =>
  recordsHeldHere(anchorDoorsOf(s), asked);

/** What `s`'s device changes the company's key through: the key its wallet released, the served first key, the
 * directory's filings, the seat requests waiting, the seats the roster admitted, and its filing of the change. */
export const companyKeyDoorsOf = (
  s: Pick<Seat, 'person' | 'signingSecret' | 'entered' | 'n' | 'seat'>,
  anchor: AnchorDoorsBare = anchorDoorsOf(s)
): NonNullable<RemovalDoors['companyKey']> => ({
  filings: () => readCompany((r) => r.directoryFilingsOf()),
  served: async () => KEY,
  payKeyOpened: async (copy) => aSeat(s.n, s.seat).payKeyAt(ADDRESS as Hex)(copy.sealed),
  payKeyCircuits: payKeyCircuitsHere,
  account: ADDRESS as Hex,
  onChain: async () => ({
    newest: { epoch: 0, commitment: payKeyCommitmentOf(FIRST_PAY_KEY) },
    openRuns: 0,
    runsPastTheirTime: [],
    /* A leaf no seat here took publishes no sealing key. */
    seats: seatsOnTheChain().map((leaf) => {
      const held = [ADA, BO, CY, ...more].find((x) => x.seat === leaf);
      if (held === undefined) return { leaf: leaf as Hex, sealingKey: null, wraps: [] };
      const { sealingKey } = aSeat(held.n, leaf);
      const wrap = sealPayKeyTo({ account: ADDRESS as Hex, seat: leaf as Hex, key: FIRST_PAY_KEY, sealingKey });
      return { leaf: leaf as Hex, sealingKey: toHex(sealingKey), wraps: [toHex(wrap)] };
    })
  }),
  /* Every seat request the service holds, sealed to the company's inbox, and the seats the roster this device believes admitted. */
  waiting: async () =>
    ((await readCompany((r) => r.getAccount()))?.pendingSigners ?? []).map((p) => p.sealed as SealedAnswer),
  admitted: async () => {
    const d = rosterDoorsOf(s);
    return seatsAdmittedHere(servedAccountOf(await api(s.person)(`/api/accounts/${CO}`)), d.viewingKey, {
      accountId: CO,
      label: LABEL,
      account: ADDRESS,
      reads: d.reads,
      own: { signingPublicKey: signingPublicKeyOf(s.signingSecret as Hex) },
      proposals: async () => servedProposalsOf(await api(s.person)(`/api/accounts/${CO}/proposals`))
    });
  },
  file: (change, signedFor) => directoryChangeFiledHere(throughAView(anchor), change, signedFor),
  /* The read grants as the service keeps them, judged by this device as a seat: the key epoch a taking-away was filed at. */
  revoked: () =>
    revokedAtHere({
      accountId: CO,
      versions: grantsKept,
      directory: directoryOf(s),
      signingPublicKey: signingPublicKeyOf(s.signingSecret as Hex),
      released: async () => walletOf(s).companyKey
    })
});

/** `s`'s device's company records: its directory, the company's state and proposals, where each stands on the chain, and the vault's spending policies read as its own seat. */
const recordsOf = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered' | 'seat' | 'n'>): CompanyRecordsHere =>
  recordsHereServing({
    directory: directoryOf(s),
    state: async (id: string) => (id === ACME_STATE.id ? ACME_STATE : null),
    people: async () => {
      throw new Error('no person is read in this test');
    },
    runs: async () => [],
    proposals: () => readCompany((r) => r.listProposals()),
    /* This seat's wallet reads the chain for its own approval marker too. */
    roundsOnChain: (ids: readonly string[]) => theChain(ids, s.seat),
    /* The vault's spending policies, read as this seat: a removal counts each vault's approvers at its top band. */
    spendingPolicies: policiesReadBy(s)
  });
/**
 * The device of a seat - a removal's and a seating's doors - with what it keeps across opens. With `changesTheKey`,
 * its wallet has released the company's key in this tab, and a removal it finishes changes the company's key.
 */
export const deviceOf = (
  s: Pick<Seat, 'person' | 'signingSecret' | 'entered' | 'seat' | 'n'>,
  o: { changesTheKey?: boolean } = {}
): RemovalDoors => {
  const anchor = anchorDoorsOf(s);
  return {
    ...(o.changesTheKey === true ? { companyKey: companyKeyDoorsOf(s, anchor) } : {}),
    service: {
      ...governedCallServiceThrough(viewOpenedEachTime(api(s.person), CO)),
      callState: async () => ({ account: ADDRESS, blockHash: 'b', accountState: 'AS', parameters: 'PP' })
    },
    builder: {
      governedCall: async ({ order, opened }) => {
        refuseWhatThisDeviceDidNotOpen({ accountPure: pureCircuits }, order, opened);
        refuseARaiseThatIsNotTheRecordedOne({ accountPure: pureCircuits }, order);
        /* The account refuses a signer's second approval as the call is built, and a raise was the raiser's first. */
        if (order.circuit === 'approve' && open.get(String(order.proposal).toLowerCase())?.approvedBy.has(s.seat)) {
          throw Object.assign(new Error('you have already approved this proposal'), { name: 'CallNotBuilt' });
        }
        return { tx: Buffer.from(JSON.stringify({ signer: s.seat, order })).toString('base64') };
      },
      proposalIdentity: async (change, salt) => identityOfAChange({ accountPure: pureCircuits }, change, salt)
    },
    material: { signingSecret: s.signingSecret as Hex, blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    accountId: CO,
    handOver: takenByTheChain,
    records: recordsOf(s),
    filing: { seat: s.seat, keyEpoch: 0, salt: () => newBlinding(), newId: () => newProposalId(), entered: s.entered },
    approvers: async () =>
      approverRosterFrom({
        threshold: holdingNow().approvals,
        vaultThresholds: [],
        seated: seatsOnTheChain().map((leaf) => ({ leaf, rights: EVERY_RIGHT })),
        adoptedVaults: [],
        companyWide: 'cc'.repeat(32)
      }),
    admittedSeats: async () => seatsOnTheChain(),
    vaultName: () => 'company-wide runs',
    leaves: leavesOfTheContract,
    sleep: async () => {
      /* The test's chain takes each call at once, so a device waiting on it waits for nothing. */
    },
    waitMs: 40,
    everyMs: 1,
    anchorDirectory: () => anchorTheRecordsHere(throughAView(anchor)),
    leaversStatement: async (seat) => leaversStatementIn(await attestedByTheRoster(s)(), seat, LABEL, ADDRESS),
    directoryChange: (change, version) => directoryChangeFiledHere(throughAView(anchor), change, version)
  };
};

/** Mounts the company before a file's tests: the two-seat routes with the relays, roster and vault-key routes beside them;
 * Cy is entered, Bo's and Cy's keys folded into the roster and anchored, and the chain then holds three seats at `seatBar`. */
export function aCompanyWhoseSignersChange(
  seatBar = 2,
  after: readonly Seat[] = [],
  serves: { readonly vaultRows?: boolean } = {}
): void {
  more = after;
  for (const s of after) ID[s.person] = `sgn_${s.person}`;
  aCompanyOfTwoSeats(
    (app: express.Express, deps) => {
      app.get('/api/accounts/:id', deps.signedIn, deps.member, async (_req, res) => {
        res.json(
          await store()
            .at(companyScopeOf(res))
            .read(async (r) => ({ ...(await r.getAccount()), roster: await r.newestRoster() }))
        );
      });
      app.get('/api/accounts/:id/proposals', deps.signedIn, deps.member, async (_req, res) => {
        res.json(
          await store()
            .at(companyScopeOf(res))
            .read((r) => r.listProposals())
        );
      });
      /* The company's vault rows as the service lists them, where a file asks for them: each vault the store holds, held by the committee. */
      if (serves.vaultRows === true) {
        app.get('/api/accounts/:id/vaults', deps.signedIn, deps.member, async (_req, res) => {
          res.json({
            rows: (
              await store()
                .at(companyScopeOf(res))
                .read((r) => r.listCompanyVaults())
            ).map((v) => ({
              vault: v.vault,
              recordedAt: v.recordedAt
            }))
          });
        });
      }
      const vaults = vaultRoutes(deps);
      app.post('/api/accounts/:id/vaults', vaults);
      app.use(
        signerRoutes({
          signedIn: deps.signedIn,
          member: deps.member,
          store: store(),
          records: () => deps.records,
          directoryOf: deps.directoryOf,
          ledger: { status, holdsSigner: async (_a, seat) => seatsOnTheChain().includes(String(seat)) }
        })
      );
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
          ledger: { wiring: 'simulated', status },
          wiring: () => 'simulated',
          directoryOf: deps.directoryOf,
          recordRefusal: () => undefined,
          proposalIdOf: (h, salt, vault) =>
            MidnightCommitments.proposalId(h as Hex, salt as Hex, vault as Hex | undefined),
          /* A vault's adoption and first secret run written down as carried out, checked against what the test's chain holds. */
          adoptionOf: (vault, again) => adoptionRoundOf(pureCircuits, vault, again),
          vaultsAdopted: async () => vaultsAdoptedOnTheChain(),
          firstSecretRunOf: (vault, parts) => firstSecretRunCarriedOf(START_CIRCUITS, vault, parts),
          vaultSecretOf: async (vault) => {
            const v = vaultLedgerForAStart(vault);
            return {
              commitment: toHex(v.nonceCommitment),
              started: v.started
            };
          },
          closedOnChain: async (_company, chainId) => closingOf((await theChain([chainId]))[chainId.toLowerCase()])
        })
      );
    },
    { roster: firstRoster }
  );

  beforeAll(async () => {
    const account: Account = {
      id: CO,
      name: 'Acme',
      createdAt: 'now',
      signers: [ADA, BO, CY, ...more].map(signerOf),
      policy: { limitsByRole: {} },
      wrappedKeys: [],
      recovery: { signerIds: [], threshold: 1 },
      contractAddress: ADDRESS,
      companyLabel: LABEL
    };
    await keptNow.account(sealAccount(account, KEY, [], 0));
    await keptNow.at(CO).write((ops) =>
      ops.recordAccountDeploy({
        accountId: CO,
        address: ADDRESS as Hex,
        foundingKey: ADA.committeeKey,
        deploy: '',
        inserts: [],
        recordedAt: 'then'
      })
    );
    chains.set(CO, holdingOf([ADA, BO, CY, ...more]));
    for (const [i, s] of [CY, ...more].entries()) {
      const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${3 + i}`, {
        method: 'POST',
        body: JSON.stringify({ company: CO, version: 3 + i, change: { kind: 'claim', entry: s.entry } })
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    for (const s of [BO, CY, ...more]) {
      await offerVaultKeysHere(
        CO,
        {
          signerId: ID[s.person]!,
          signingSecret: s.signingSecret as Hex,
          committeeKey: s.committeeKey,
          ...walletOf(s),
          entry: s.statement,
          viewingKey: KEY
        },
        viewOver(api(s.person), CO)
      );
    }
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)));
    expect(await foldOffersHere(rosterDoorsOf(ADA))).toEqual({
      folded: [BO.seat, CY.seat, ...more.map((m) => m.seat)],
      refused: []
    });
    chains.set(CO, holdingOf([ADA, BO, CY, ...more], 1, seatBar));
    events.length = 0;
  }, SET_UP_WITHIN_MS);
}

/* ── a vault's spending policy, held on the test's chain ──────────────────── */

/** The vault whose spending policy a seat files, and the currency it is for. */
export const VAULT = 'fa'.repeat(32);
const TERMS = {
  bands: [
    { ceiling: '10', approvals: '1' },
    { ceiling: '20', approvals: '1' },
    { ceiling: '30', approvals: '1' },
    { ceiling: '40', approvals: '1' }
  ],
  periodLimit: '100',
  periodStart: '0',
  periodLength: '60'
};
/** What the account's map of roles holds at each key asked, as the indexer reads it: a policy's marker or commitment, or nothing. */
export const rolesOnTheChain = (keys: readonly string[]): { readonly key: string; readonly value: string | null }[] =>
  keys.map((key) => ({ key, value: policyOnChain.get(key.toLowerCase()) ?? null }));
/** How many vaults the account's map of roles holds a spending policy set on: each is marked when its policy is set. */
export const policiesSetOnTheChain = (): number => [...policyOnChain.values()].filter((v) => v === '01').length;
/** The secret a seat's device opens what is sealed to its records key with, from what its wallet released for the company. */
export const recordsSecretOf = (s: { n: number }): Hex =>
  toHex(
    hkdf(
      sha256,
      new Uint8Array(32).fill(s.n + 100),
      new TextEncoder().encode('confidential-accounts/company-records-wrapping/v1'),
      new Uint8Array(0),
      32
    )
  ) as Hex;
/** The contract's own keys for the vault's policy and the commitment `opening` makes, with the account's blinding from its signed state. */
const policyKeys = async (
  records: CompanyRecordsHere,
  opening?: { terms: typeof TERMS; blinding: string },
  asset: AssetId = TEST_TOKEN
) =>
  spendingPolicyKeysOf(
    { accountPure: pureCircuits },
    {
      vault: VAULT,
      asset: assetIdHex(asset),
      assetBlinding: (await signedStateHere(records, CO, KEY)).assetBlinding,
      ...(opening === undefined ? {} : { policy: opening })
    }
  );
/** `s`'s device's company records, with the vault's spending policies read as its own seat. */
function policiesReadBy(
  s: Pick<Seat, 'n' | 'seat' | 'person' | 'signingSecret' | 'entered'>
): NonNullable<CompanyRecordsHere['spendingPolicies']> {
  return {
    versions: async (id) => (await recordsUnder()).versions('spending-policy', id),
    file: async () => {
      throw new Error('no policy is filed through this read');
    },
    me: { signerId: s.seat, wrappingSecret: recordsSecretOf(s) },
    keys: async (i) => spendingPolicyKeysOf({ accountPure: pureCircuits }, i),
    onChain: async (keys) => new Map(keys.map((k) => [k.toLowerCase(), policyOnChain.get(k.toLowerCase()) ?? null])),
    /* The read grants as the service keeps them, judged by this seat's device: the readers given `policy`. */
    grantReaders: async () =>
      policyReadersIn(
        await grantsHere({
          accountId: CO,
          versions: grantsKept,
          directory: directoryOf(s),
          me: { signerId: s.seat, wrappingSecret: recordsSecretOf(s) }
        })
      )
  };
}
/** The vault's spending policy filed by `by`, sealed to each seat in `to`, kept and entered, and set on the test's chain;
 * returns the version filed. `o` gives other terms, or another currency. */
export const aPolicyFiledBy = async (
  by: Seat,
  to: readonly Seat[],
  o: { readonly terms?: typeof TERMS; readonly asset?: AssetId } = {}
): Promise<number> => {
  const records = recordsOf(by);
  const asset = o.asset ?? TEST_TOKEN;
  const opening = { terms: o.terms ?? TERMS, blinding: newBlinding() };
  const keys = await policyKeys(records, opening, asset);
  const version = (await (await recordsUnder()).versions('spending-policy', keys.policyKey)).length + 1;
  const here = await directoryOf(by)();
  const rec = signedWithItsEntry(
    sealSpendingPolicy({
      company: CO,
      id: keys.policyKey as Hex,
      version,
      keyEpoch: 0,
      secrets: { vault: VAULT, asset, opening },
      signers: to.map((x) => ({
        id: x.seat,
        wrappingPublicKey: here.dir.seats.find((d) => d.seat === x.seat)!.wrappingKey
      }))
    }),
    by.signingSecret as Hex
  );
  await (await recordsUnder()).put(rec);
  await by.entered.enter([companyRecordEntry(rec)]);
  policyOnChain.set(keys.onKey.toLowerCase(), '01');
  policyOnChain.set(keys.policyKey.toLowerCase(), keys.commitment!.toLowerCase());
  return version;
};
/** The vault's policy as `s`'s device reads it, with its own seat's records key (`spendingPolicyHere`). */
export const policyReadBy = (
  s: Pick<Seat, 'person' | 'signingSecret' | 'entered' | 'seat' | 'n'>,
  viewingKey: Parameters<typeof spendingPolicyHere>[0]['viewingKey'] = KEY
) => spendingPolicyHere({ records: recordsOf(s), accountId: CO, viewingKey }, { vault: VAULT, asset: TEST_TOKEN });

/** The company as the service holds it now, opened with the viewing key. */
export const companyNow = async (): Promise<ReturnType<typeof openAccount>> => {
  const { sealed, roster } = await readCompany(async (r) => ({
    sealed: await r.getAccount(),
    roster: await r.newestRoster()
  }));
  if (sealed === null) throw new Error('the service holds no company here');
  return openAccount(sealed, KEY, roster);
};

/* ── a one-off payment from the vault, its record sealed under the company's key ── */

/** Every entry the test's account records as paid: each payment's once-mark and its leaf's movement. */
export const paidOnChain = new Set<string>();
const hexOfBytes = (b: Uint8Array): string => Buffer.from(b).toString('hex');
/** A run's payments recorded as paid on the test's chain, as the account records them: each leaf's movement and each
 * person's once-mark for the month, made with the account's own circuits. */
export const aRunPaidOnTheChain = async (run: SealedRun): Promise<void> => {
  const opened = openSealedRun(run, keysByPurpose(KEY).at(run.keyEpoch));
  const legs = Object.values(opened.payout ?? {});
  if (legs.every((leg) => leg.leaves.length === 0))
    throw new Error(`run ${run.id} pays no one, so no payment of it is recorded`);
  const { payKey } = await signedStateHere(recordsOf(ADA), CO, KEY);
  for (const leg of legs) {
    for (const leaf of leg.leaves) paidOnChain.add(hexOfBytes(pureCircuits.paidMovementOf(fromHex(leaf))));
    for (const rec of leg.records ?? [])
      paidOnChain.add(hexOfBytes(pureCircuits.paidOnceOf(fromHex(payRecordNonceOf(payKey as Hex, rec)))));
  }
};
/** Whether the test's chain records every payment of `run` as paid: each leaf's movement marked, as `aRunPaidOnTheChain` marks it. */
export const paidWholeOnTheChain = (run: SealedRun): boolean => {
  const legs = Object.values(openSealedRun(run, keysByPurpose(KEY).at(run.keyEpoch)).payout ?? {});
  return (
    legs.some((leg) => leg.leaves.length > 0) &&
    legs.every((leg) =>
      leg.leaves.every((leaf) => paidOnChain.has(hexOfBytes(pureCircuits.paidMovementOf(fromHex(leaf)))))
    )
  );
};
/** The account's ledger as one block holds it, for a device's own check of what a proposal pays. */
export const ledgerViewNow = () =>
  anAccountLedger({
    proposals: { member: (id: Uint8Array) => open.has(hexOfBytes(id)) },
    movements: { member: (entry: Uint8Array) => paidOnChain.has(hexOfBytes(entry)) },
    payKeyEpochs: payKeyEpochsOf(
      payKeysReadOff(payKeysOnTheChain).payKeyCommitments,
      payKeysReadOff(payKeysOnTheChain).payKeyLinks
    )
  });
const judgeOf = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>) => async (asked?: RecordsAsked) =>
  judgeIn(await directoryOf(s)(asked));
const oneOffStoreOf = (s: Pick<Seat, 'person' | 'signingSecret' | 'entered'>, signs: boolean) =>
  new HttpCompanyRecordStore(
    CO,
    storeReachOver((path, init) => sendAs(s.person)(path, init), CO),
    signs ? (s.signingSecret as Hex) : null,
    judgeOf(s)
  );
/**
 * `s`'s device's company records, with its one-off payments read with the company's key, the vault's spending policies, and
 * what its wallet reads of the account's record of payments from the test's chain.
 */
export const oneOffRecordsOf = (
  s: Pick<Seat, 'person' | 'signingSecret' | 'entered' | 'seat' | 'n'>
): CompanyRecordsHere & { readonly oneOffs: OneOffsHere } => {
  const filed = oneOffStoreOf(s, false);
  return {
    ...recordsOf(s),
    oneOffs: {
      at: (k, id, v) => filed.at(k, id, v),
      keys: KEY,
      detailsOf: vaultDetails,
      registry: registryWithTestPrivateForms(),
      open: openOneOff,
      treeOf: buildOneOffRun
    },
    payments: {
      payKeyCircuits: pureCircuits,
      paidOnceOf: (nonce) => pureCircuits.paidOnceOf(nonce),
      paidMovementOf: (leaf) => pureCircuits.paidMovementOf(leaf),
      read: async (entries) => ({
        ...payKeysReadOff(payKeysOnTheChain),
        held: entries.filter((e) => paidOnChain.has(e.toLowerCase())),
        heldBefore: [],
        openRounds: [...open.keys()].sort(),
        entries: paidOnChain.size
      })
    }
  };
};
/** What each seat's browser keeps of the one-offs it raised, kept from one page opened to the next. */
const raisedOn = new Map<string, OneOffsRaised>();
const raisedBy = (seat: string): OneOffsRaised => {
  const kept = raisedOn.get(seat) ?? inFlightInMemory<OneOffRaisedHere>();
  raisedOn.set(seat, kept);
  return kept;
};
/** What `s`'s device raises a one-off payment from the vault with, against the test's chain and the service's routes. */
export const oneOffRaiseDoorsOf = (s: Seat): OneOffRaiseDoors => {
  const device = deviceOf(s);
  const filing = oneOffStoreOf(s, true);
  return {
    service: device.service,
    builder: device.builder,
    material: device.material,
    accountId: CO,
    handOver: takenByTheChain,
    records: oneOffRecordsOf(s),
    holdings: aVaultHolding(),
    assets: registryWithTestPrivateForms(),
    oneOffFiling: { put: (rec) => filing.put(rec), served: async () => null },
    filing: { seat: s.seat, keyEpoch: 0, newId: () => newProposalId() },
    runs: {
      runPayload: (...a) => pureCircuits.runPayload(...a),
      proposalIdOf: (...a) => pureCircuits.proposalIdOf(...a),
      retrySaltOf: (...a) => pureCircuits.retrySaltOf(...a),
      noVault: () => pureCircuits.noVault()
    },
    recorded: { entered: s.entered, anchor: () => anchorTheRecordsHere(throughAView(anchorDoorsOf(s))) },
    chainTime: async () => Date.now(),
    raised: raisedBy(s.seat)
  };
};

export { fileDatabaseOwner } from './a-company-of-two-seats.test-support.js';
export { takenFromTheOwnWallet, vaultStepRead } from './a-wallets-call-on-the-test-companys-chain.test-support.js';
