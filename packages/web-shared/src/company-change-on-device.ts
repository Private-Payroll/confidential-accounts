/** A change to the company raised, approved and carried out from this device: who is seated, the approvals needed,
 * a vault's approvals, a spending policy or its bar; a proposal already written down is found first, never raised twice. */
import type { AccountGovernance } from 'midnight-identity/profile/records-key';

import { assetIdBytes, NO_ASSET } from '../../../src/core/assets.js';
import { type KeysHeld, sealingWith } from '../../../src/core/company-key.js';
import { commit, type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { DEVICE_RAISE_VERSION } from '../../../src/core/device-raise.js';
import {
  type GovernancePayloadBody,
  proposalFilingRefusal,
  raiseByOf,
  sealGovernanceProposal,
  signProposalFiling
} from '../../../src/core/proposal-filing.js';
import type { SealedProposal } from '../../../src/core/types.js';
import type { ApproverRoster, BandInForce, SeatRights } from '../../../src/core/vault-approvers.js';
import { type ManifestEntryBody, proposalEntry } from '../../../src/midnight/record-manifest.js';
import { approvedByThisSeatHere, carriedOutHere } from './company-change-carried-here.js';
import { changeCheckedHere, riseWaitsForTheDirectory } from './company-change-refused-here.js';
import { sameGovernance } from './governance-compared.js';
import type { GovernanceOnTheWire, GovernedCallOrder, OpenedRound, ProposalIdentity } from './governed-call-builder.js';
import {
  filerHere,
  type GovernedCallDoors,
  HEX64,
  hexOfBytes,
  onChainHere,
  opensFor,
  type RoundOnThePage,
  theRoundAsked,
  waitFor
} from './governed-call-on-device.js';
import type { PayKeyOnTheWire, RaiseGovernanceOrder, RaisePayKeyOrder } from './governed-call-wire.js';
import { handedOver, refusedBeforeSending } from './hand-over.js';
import { NothingToApprove } from './proposal-approved-on-device.js';
import { FiledNotEntered, type RecordsEntered } from './record-entered-here.js';
import { NotOpenedOnThisDevice } from './round-opened-here.js';
import { assetBlindingHere, standingOnChainHere } from './run-rebuilt-here.js';
import { refuseWhatALeaverFiledHere } from './seats-leaving-here.js';
import { kindAsked, listedHere } from './vault-page-doors.js';

/* ── A GOVERNANCE CHANGE, RAISED, APPROVED AND CARRIED OUT FROM THIS DEVICE ──── */

/** Where a governance change stands after this device has done what it can. */
export type GovernedOutcome =
  | { readonly state: 'done'; readonly round: RoundOnThePage | null }
  | { readonly state: 'waiting-for-approvals'; readonly round: RoundOnThePage }
  /** An invitation approved: the invitee takes the seat from their own wallet, never this device. */
  | { readonly state: 'waiting-for-the-invitee'; readonly round: RoundOnThePage }
  /** At its bar, and left for the one step that carries a change out (`stopBeforeCarry`). */
  | { readonly state: 'ready-to-carry'; readonly round: RoundOnThePage };

/** The changes this device takes through the company's records; a recovery of the record anchor and a vault's retire
 * never are. */
export type GovernedThroughTheRecords =
  | Exclude<GovernanceOnTheWire, { readonly kind: 'recover-anchor' } | { readonly kind: 'retire-vault' }>
  | PayKeyOnTheWire;

/** Each change's kind, as a proposal's sealed record names it. */
const KIND_OF: Readonly<
  Record<
    GovernedThroughTheRecords['kind'],
    | 'add-signer'
    | 'remove-signer'
    | 'set-threshold'
    | 'set-vault-threshold'
    | 'set-spending-policy'
    | 'set-policy-bar'
    | 'pay-key'
  >
> = {
  'add-signer': 'add-signer',
  'remove-signer': 'remove-signer',
  threshold: 'set-threshold',
  'vault-threshold': 'set-vault-threshold',
  'spending-policy': 'set-spending-policy',
  'policy-bar': 'set-policy-bar',
  'pay-key': 'pay-key'
};

/** The address and rights an invitation raises are not the ones a seat that may invite signed. Nothing was raised. */
export class InvitationNotBound extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'InvitationNotBound';
  }
}

/** The builder's working-out of a proposal's identity on this page; refused, with nothing sent, on a page that has none. */
export const proposalIdentityOn =
  (builder: GovernanceDoors['builder']) =>
  (change: GovernedThroughTheRecords, salt: string): Promise<ProposalIdentity> => {
    if (builder.proposalIdentity === undefined) {
      throw refusedBeforeSending(
        new Error(
          "This page cannot work out a proposal's identity. Reload the page to get the current version. Nothing was sent."
        )
      );
    }
    return builder.proposalIdentity(change, salt);
  };

/** The company's open proposals as the chain holds them, the ones it raised first and then the newest, every one its
 * records name included; given `proposal`, only that one. */
async function openProposalsListed(doors: GovernanceDoors, proposal?: string, passOverDead?: boolean) {
  const { service } = doors;
  if (!service.sealedProposals) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot find this change. Reload the " +
        'page to get the current version.'
    );
  }
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot find this change. Reload the " +
        'page to get the current version.'
    );
  }
  /* A proposal the records name and the service withheld is refused (`listedHere`), and each stands where the chain
     says, never where the service's fields say. */
  const served = await service.sealedProposals(doors.accountId);
  const listed = await standingOnChainHere(
    doors.records,
    listedHere(await doors.records.directory(kindAsked('proposal')), 'proposal', served, 'proposal')
  );
  const candidates = listed
    .filter(
      (p) =>
        p.accountId === doors.accountId &&
        p.status === 'open' &&
        (passOverDead !== true || (p.outrun !== true && p.expired !== true)) &&
        (proposal === undefined || String(p.chainId).toLowerCase() === proposal.toLowerCase())
    )
    .sort((a, b) => (a.raisedAt ? 0 : 1) - (b.raisedAt ? 0 : 1) || b.createdAt.localeCompare(a.createdAt));
  return candidates;
}

/** The open proposal the company already holds for exactly this change, opened here; null when there is none. Only
 * proposals of the change's own kind are opened, so no payroll record is read for a change of who is seated. */
async function liveRoundHere(
  doors: GovernanceDoors,
  viewingKey: KeysHeld,
  change: GovernedThroughTheRecords,
  proposal?: string,
  passOverDead?: boolean
): Promise<{ round: RoundOnThePage; opened: OpenedRound; filed: SealedProposal; enteredNow: boolean } | null> {
  const candidates = await openProposalsListed(doors, proposal, passOverDead);
  const own = signingPublicKeyOf(doors.material.signingSecret as Hex);
  /* An entry of this seat's own that the company's records would not keep: said rather than raising the change twice. */
  let notEntered: unknown = null;
  for (const p of candidates) {
    let opened: OpenedRound;
    let enteredNow = false;
    try {
      opened = await opensFor(doors)(p.id, viewingKey, false, KIND_OF[change.kind]);
    } catch (e) {
      /* One that opened as a kind this page does not act on can never be the change asked for, so it is passed over. */
      if (e instanceof NotOpenedOnThisDevice && e.kind !== undefined) continue;
      /* This seat's own proposal whose entry was not kept is entered here and opened again; another seat's is its own
         filer's to enter. */
      if (p.filedBy?.publicKey.toLowerCase() !== own || proposalFilingRefusal(doors.accountId, p) !== null) continue;
      try {
        await proposalEntered(doors, proposalEntry(doors.accountId, p));
        enteredNow = true;
        opened = await opensFor(doors)(p.id, viewingKey, false, KIND_OF[change.kind]);
      } catch (notKept) {
        notEntered ??= notKept;
        continue;
      }
    }
    if (opened.governance === undefined || !('kind' in opened.governance)) continue;
    if (!sameGovernance(opened.governance, change)) continue;
    return {
      round: {
        id: p.id,
        chainId: p.chainId,
        status: p.status,
        approvalCount: p.approvalCount,
        ...(p.txRef === undefined ? {} : { txRef: p.txRef }),
        ...(p.raisedAt === undefined ? {} : { raisedAt: p.raisedAt }),
        ...(p.outrun === true ? { outrun: true as const } : {})
      },
      opened,
      filed: p,
      enteredNow
    };
  }
  if (notEntered !== null) throw notEntered;
  return null;
}

/** The raise of a change: a change of the pay key travels as its own kind of round, every other as governance. */
const raiseOrderOf = (
  change: GovernedThroughTheRecords,
  half: RaiseGovernanceOrder['half'],
  proposal: string
): RaiseGovernanceOrder | RaisePayKeyOrder =>
  change.kind === 'pay-key'
    ? { circuit: 'propose', payKey: change, half, proposal }
    : { circuit: 'propose', governance: change, half, proposal };

/** The account's own name for no asset, which a governance proposal's raise names: nothing moves. */
const NO_ASSET_NAMED = { assetId: assetIdBytes(NO_ASSET) };

/** A governance change's raise half: nothing moved, its identity's salt, and the account's asset blinding from the
 * company state the founding seat signed. */
const governanceHalf = (salt: string, opened: OpenedRound, assetBlinding: string) => ({
  assetId: opened.half?.assetId ?? hexOfBytes(NO_ASSET_NAMED.assetId),
  assetBlinding,
  proposalSalt: salt,
  changeAmount: opened.half?.changeAmount ?? '0',
  changeBatchDigest: opened.half?.changeBatchDigest ?? commit('', '')
});

/**
 * **WHAT A CHANGE TO THE COMPANY IS MADE WITH, ON THIS DEVICE**: the change, its summary and the body sealed with it,
 * and the steps the caller adds or stops at. `governOnDevice` says how each is used.
 */
export interface GovernedChangeAsked {
  viewingKey: KeysHeld;
  change: GovernedThroughTheRecords;
  summary: string;
  body: GovernancePayloadBody;
  /** Given the proposal as this device opened it, at the approval and the carrying out; given nothing before a raise or a raise sent again. */
  before?: (opened?: OpenedRound) => Promise<void>;
  /** What must stand before the chain is asked to carry the change out, after every other check. */
  beforeCarry?: (opened: OpenedRound, round: RoundOnThePage) => Promise<void>;
  /** For a change carried out at a bar other than the account's threshold: that bar, from the approvals the account asks for. */
  bar?: (held: AccountGovernance) => number;
  /**
   * For a spending policy: its highest band, from its own terms. Carrying it out raises the approvals a change of who
   * is seated needs to that many, which the proposal itself does not say.
   */
  highestBand?: number;
  /**
   * For a spending policy: the highest band of every policy in force on the company's vaults that this device opens,
   * read afresh at each check. Without it, or without `highestBand`, a spending policy is refused.
   */
  bandsInForce?: () => Promise<readonly BandInForce[]>;
  /** For a change whose carrying out reads more than the proposal holds: the order, made from the proposal opened. */
  carry?: (opened: OpenedRound) => GovernedCallOrder;
  /**
   * For a device that only approves: the identity on the chain of the one proposal it may approve. It then raises
   * nothing, and refuses with nothing sent unless the company holds exactly that proposal, raised on the chain.
   */
  approveOnly?: string;
  /** The identity on the chain of the one proposal this change may take up, raise or approve; any other is passed over. */
  proposal?: string;
  /** Ends once the proposal is at its bar, before it is carried out: the carrying out is a step of its own. */
  stopBeforeCarry?: boolean;
  /** Only carries out, with `approveOnly` naming the proposal: one short of its bar is left waiting and not approved. */
  carryOnly?: boolean;
  /** Passes over a proposal for the change that a removal voided or that may be past its deadline, and raises it again. */
  passOverDead?: boolean;
  /**
   * Who the seat an invitation adds counts as approving, from its role's rights on the vaults it names (`invitedSeatRightsOf`):
   * given for an invitation that sets a threshold. Without it, such an invitation is refused.
   */
  seatRights?: SeatRights;
}

/** A change as a wallet asks it: everything but the company's keys, which `withCompanyKeys` adds. */
export type GovernedChangeAskedWithoutKeys = Omit<GovernedChangeAsked, 'viewingKey'>;

/** The check made before every send of a change; given the proposal as opened, and its id, from the approval on. */
export type ChangeCheck = (opened?: OpenedRound, proposalId?: string) => Promise<void>;

/** A proposal the chain holds, as the company's service lists it and as this device opened it. */
export type RoundHere = { round: RoundOnThePage; opened: OpenedRound };

/** A governance proposal written down by this seat under the company's key in force, opened as its raise names it. */
function governanceFiledHere(
  doors: GovernanceDoors,
  input: GovernedChangeAsked,
  identity: ProposalIdentity,
  salt: string
): { readonly filing: ReturnType<typeof signProposalFiling>; readonly opened: OpenedRound } {
  const key = input.viewingKey;
  const change = { asset: NO_ASSET, amount: 0n, batchDigest: commit('', ''), salt: salt as Hex };
  const sealing = sealingWith(key, doors.filing.keyEpoch);
  const filing = signProposalFiling(
    doors.accountId,
    {
      id: doors.filing.newId(),
      digest: identity.digest as Hex,
      chainId: identity.chainId as Hex,
      keyEpoch: sealing.epoch,
      createdAt: new Date().toISOString(),
      sealed: sealGovernanceProposal({
        accountId: doors.accountId,
        viewingKey: sealing.key,
        kind: KIND_OF[input.change.kind],
        summary: input.summary,
        noVault: identity.noVault as Hex,
        body: input.body,
        change,
        proposedBy: doors.filing.seat
      })
    },
    doors.material.signingSecret as Hex
  );
  const raisedRetirement = 'retirement' in input.body ? input.body.retirement : undefined;
  const opened: OpenedRound = {
    chainId: identity.chainId,
    digest: identity.digest,
    vault: identity.noVault,
    salt,
    summary: input.summary,
    filedBy: filing.filedBy.publicKey,
    raiseBy: raiseByOf(filing.createdAt, 'governance'),
    governance: input.change,
    half: { assetId: hexOfBytes(NO_ASSET_NAMED.assetId), changeAmount: '0', changeBatchDigest: change.batchDigest },
    ...(raisedRetirement === undefined ? {} : { retirement: raisedRetirement })
  };
  return { filing, opened };
}

/** A change the company holds no proposal for, written down here, raised and entered once sent; checked before
 * anything is built. Returns the proposal once the chain holds it, or says it was sent and not yet seen. */
async function writtenDownAndRaisedHere(
  doors: GovernanceDoors,
  input: GovernedChangeAsked,
  check: ChangeCheck,
  blinding: () => Promise<string>
): Promise<RoundHere> {
  const { service } = doors;
  if (!service.file)
    throw refusedBeforeSending(
      new Error('This page cannot write proposals down. Reload the page to get the current version. Nothing was sent.')
    );
  await check();
  const salt = doors.filing.salt();
  const identity = await proposalIdentityOn(doors.builder)(input.change, salt);
  /* A signer invitation, by address or by a link or a code, names the proposal raised for it; raised under any other, every other device refuses it. */
  const terms = 'invited' in input.body ? input.body.invited?.terms : undefined;
  if (
    input.change.kind === 'add-signer' &&
    typeof terms?.proposal === 'string' &&
    terms.proposal.toLowerCase() !== String(identity.chainId).toLowerCase()
  ) {
    throw refusedBeforeSending(
      new InvitationNotBound(
        'The invitation this proposal carries names another proposal than this one, so nothing was raised. ' +
          'Nothing was sent. Invite the person again.'
      )
    );
  }
  const { filing, opened } = governanceFiledHere(doors, input, identity, salt);
  doors.progress?.('reading-the-chain');
  const chain = await service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order: raiseOrderOf(input.change, governanceHalf(salt, opened, await blinding()), identity.chainId)
  });
  doors.progress?.('sending');
  const file = service.file;
  const answer = await handedOver(doors.handOver, {
    tx,
    call: { kind: 'account-call', contract: chain.account, circuit: 'propose' },
    viaService: () => file(doors.accountId, { proposal: filing, tx, version: DEVICE_RAISE_VERSION, salt }),
    before: () => file(doors.accountId, { proposal: filing, salt }),
    after: () => service.standing(filing.id)
  });
  const sent = await onChainHere(doors, theRoundAsked(answer, filing.id, identity.chainId));
  await proposalEntered(doors, proposalEntry(doors.accountId, filing));
  const round = sent.raisedAt
    ? sent
    : await waitFor(doors, 'this proposal', filing.id, (r) => Boolean(r.raisedAt), sent);
  return { round, opened };
}

/**
 * **A PROPOSAL WRITTEN DOWN AND NOT YET RAISED, SENT AGAIN AS ITS RAISE**, checked as a raise before anything is built.
 * Returns the proposal once the chain holds its raise, or says it was sent and not yet seen.
 */
async function sentAgainHere(
  doors: GovernanceDoors,
  input: GovernedChangeAsked,
  check: ChangeCheck,
  blinding: () => Promise<string>,
  round: RoundOnThePage
): Promise<RoundHere> {
  const { service } = doors;
  /* Opened again for a send: the half of its raise, the change it seals, is read only for one. */
  const opened = await opensFor(doors)(round.id, input.viewingKey, true);
  /* Sent again, it is still a raise: checked as one before anything is built, and refused if a signer on their way out filed it. */
  await check();
  await refuseWhatALeaverFiledHere(doors, input.viewingKey, round.id, opened);
  doors.progress?.('reading-the-chain');
  const chain = await service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order: raiseOrderOf(input.change, governanceHalf(opened.salt, opened, await blinding()), opened.chainId)
  });
  doors.progress?.('sending');
  const answer = await handedOver(doors.handOver, {
    tx,
    call: { kind: 'account-call', contract: chain.account, circuit: 'propose' },
    viaService: () => service.send(round.id, { tx, version: DEVICE_RAISE_VERSION, filer: filerHere(doors) }),
    after: () => service.standing(round.id)
  });
  const sent = await onChainHere(doors, theRoundAsked(answer, round.id, opened.chainId));
  return {
    round: sent.raisedAt ? sent : await waitFor(doors, 'this proposal', round.id, (r) => Boolean(r.raisedAt), sent),
    opened
  };
}

/** A governance change taken as far as this device can: found or written down and raised, approved by this seat
 * (`ApprovalNotOwed` when the chain already counts it), and carried out at its bar. */
async function governOnDevice(doors: GovernanceDoors, input: GovernedChangeAsked): Promise<GovernedOutcome> {
  const check = changeCheckedHere(doors, input);
  const key = input.viewingKey;
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot raise or carry out this " +
        'change. Reload the page to get the current version.'
    );
  }
  const records = doors.records;
  const blinding = async (): Promise<string> => assetBlindingHere(records, doors.accountId, key);
  const found = await liveRoundHere(doors, input.viewingKey, input.change, input.proposal, input.passOverDead);
  /* This seat's own proposal is entered on every attempt, so making the change again puts an entry not kept into the
     records; another seat's is its own filer's to enter. */
  if (
    found !== null &&
    !found.enteredNow &&
    found.filed.filedBy?.publicKey.toLowerCase() === signingPublicKeyOf(doors.material.signingSecret as Hex)
  ) {
    await proposalEntered(doors, proposalEntry(doors.accountId, found.filed));
  }
  let live: { round: RoundOnThePage; opened: OpenedRound } | null = found;
  /* Whether this attempt sent the raise: a raise counts as its raiser's approval on the chain. */
  let raisedHere = false;
  /* A device that only approves sends no raise: not a new proposal, and not one the company holds that the chain has not raised. */
  if (
    input.approveOnly !== undefined &&
    (live === null ||
      !live.round.raisedAt ||
      String(live.round.chainId).toLowerCase() !== input.approveOnly.toLowerCase())
  ) {
    throw new NothingToApprove();
  }
  if (live === null) {
    live = await writtenDownAndRaisedHere(doors, input, check, blinding);
    raisedHere = true;
  } else if (!live.round.raisedAt) {
    live = await sentAgainHere(doors, input, check, blinding, live.round);
    raisedHere = true;
  }
  const after = await approvedByThisSeatHere(doors, input, check, live, raisedHere);
  if ('waiting' in after) return after.waiting;
  return carriedOutHere(doors, input, check, live.opened, after.approved);
}

/** This seat's proposal entered in the company's records, or refused in words saying that making the change again
 * enters it. */
async function proposalEntered(doors: GovernanceDoors, entry: ManifestEntryBody): Promise<void> {
  try {
    await doors.filing.entered.enter([entry]);
  } catch (e) {
    if (!(e instanceof FiledNotEntered)) throw e;
    throw new FiledNotEntered(e.why, {
      cause: e,
      again:
        'The proposal is written down and raised. Make this change again from this page: this device finds the proposal it ' +
        'wrote down and enters it, and nothing is raised twice.'
    });
  }
}

/** What writing a governance proposal down needs of this device: its seat, the key epoch a bare key seals at, and fresh names. */
interface GovernanceFilingDoors {
  /** This device's seat on the company, as its directory entry names it. */
  readonly seat: string;
  readonly keyEpoch: number;
  readonly salt: () => string;
  readonly newId: () => string;
  /** The one filing call, bound to this company and this seat: a proposal written down here is entered in the company's records. */
  readonly entered: RecordsEntered;
}

/** The doors a governance change is taken through, with the company as this device counts it for the vault check. */
export type GovernanceDoors = GovernedCallDoors & {
  readonly filing: GovernanceFilingDoors;
  readonly approvers: () => Promise<ApproverRoster>;
  readonly vaultName: (vault: Hex) => string;
  /** Anchors every filing not yet anchored from this device; absent, a change waiting for the anchor is refused. */
  readonly anchorDirectory?: () => Promise<unknown>;
};

/** How far a threshold change is taken from this device; `before` runs before every send, after the device's own. */
export interface ThresholdChangeSteps {
  readonly before?: () => Promise<void>;
  readonly approveOnly?: string;
  readonly stopBeforeCarry?: boolean;
  readonly carryOnly?: boolean;
}

export const stepsOf = (o: ThresholdChangeSteps) => ({
  ...(o.approveOnly === undefined ? {} : { approveOnly: o.approveOnly }),
  ...(o.stopBeforeCarry === undefined ? {} : { stopBeforeCarry: o.stopBeforeCarry }),
  ...(o.carryOnly === undefined ? {} : { carryOnly: o.carryOnly })
});

/** Changes the account's threshold, as far as this device can: see `governOnDevice`. */
export function changeThresholdOnDevice(
  doors: GovernanceDoors,
  input: { viewingKey: KeysHeld; newThreshold: number; seated: number } & ThresholdChangeSteps
): Promise<GovernedOutcome> {
  if (!Number.isInteger(input.newThreshold) || input.newThreshold < 1) {
    return Promise.reject(
      refusedBeforeSending(new Error('the threshold must be a whole number, at least one. Nothing was sent.'))
    );
  }
  return governOnDevice(doors, {
    viewingKey: input.viewingKey,
    change: { kind: 'threshold', threshold: String(input.newThreshold) },
    summary: `Change the approval threshold to ${input.newThreshold} of ${input.seated}`,
    body: { newThreshold: input.newThreshold },
    before: async () => {
      await riseWaitsForTheDirectory(doors, input.newThreshold);
      await input.before?.();
    },
    ...stepsOf(input)
  });
}

/** One vault's own approvals needed, changed as far as this device can and carried out at the bar
 * `setVaultThreshold` asks for; a rise past the account's threshold waits for the directory to be anchored. */
export function changeVaultThresholdOnDevice(
  doors: GovernanceDoors,
  input: { viewingKey: KeysHeld; vault: string; newThreshold: number; seated: number } & ThresholdChangeSteps
): Promise<GovernedOutcome> {
  if (!Number.isInteger(input.newThreshold) || input.newThreshold < 1) {
    return Promise.reject(
      refusedBeforeSending(
        new Error("a vault's approvals needed must be a whole number, at least one. Nothing was sent.")
      )
    );
  }
  if (!HEX64.test(input.vault))
    return Promise.reject(refusedBeforeSending(new Error("that is not a vault's address. Nothing was sent.")));
  if (input.newThreshold > input.seated) {
    return Promise.reject(
      refusedBeforeSending(
        new Error(
          `a vault cannot need more approvals than the ${input.seated} signers the company has seated, ` +
            'or nothing from it could ever be approved. Seat more signers first, or choose a smaller number. Nothing was sent.'
        )
      )
    );
  }
  return governOnDevice(doors, {
    viewingKey: input.viewingKey,
    change: { kind: 'vault-threshold', vault: input.vault, threshold: String(input.newThreshold) },
    summary: `Set this vault's approval threshold to ${input.newThreshold} of ${input.seated}`,
    body: { vault: input.vault as Hex, newThreshold: input.newThreshold },
    before: async () => {
      await riseWaitsForTheDirectory(doors, input.newThreshold);
      await input.before?.();
    },
    ...stepsOf(input)
  });
}

export { governOnDevice, riseWaitsForTheDirectory };
