/** A change of seats, thresholds or a spending policy, opened on this device from its proposal's sealed body and checked. */
import { openAccount } from '../../../src/core/account.js';
import { answerOpenedWith } from '../../../src/core/answer-opened.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import {
  approvedInvitationRefusal,
  seatByAddressChangeOf,
  seatInvitationRefusal,
  type SignedSeatInvitation
} from '../../../src/core/invitation.js';
import type { StateChange } from '../../../src/core/ledger.js';
import type { RetirementTerms } from '../../../src/core/proposal-filing.js';
import { refuseASeatKeyNotFromTheInvitee, SeatKeyNotFromTheInvitee } from '../../../src/core/seat-invite-proof.js';
import type { PendingSignerPayload, SealedAccount, SealedProposal } from '../../../src/core/types.js';
import { wholeThreshold } from '../../../src/core/vault-approvers.js';
import type { SealedCompanyRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { GovernanceOnTheWire } from './governed-call-builder.js';
import type { GovernedCallService } from './governed-call-on-device.js';
import { invitationByAddressRefusal, linkInvitationRefusal, NOT_APPROVED_SAID } from './invitation-signed-by-a-seat.js';
import { NotOpenedOnThisDevice } from './not-opened-on-this-device.js';
import { NO_ROSTER_RECORD, provedSeatsOf } from './roster-here.js';
import type { Envelope, ProposalBody, RecordsForTheRound } from './round-opened-here.js';
import { refuseASeatNotForTheInvited, type SeatingReads } from './seat-request-here.js';

const HEX64 = /^[0-9a-f]{64}$/u;

/* Read only after the invitation's own refusal has passed, which checks this first; never shown otherwise. */
const INVITATION_UNSIGNED =
  'This proposal does not carry an invitation signed by the seat that invited. Do not act on it.';
const isSignedSeatInvitation = (x: unknown): x is SignedSeatInvitation => seatInvitationRefusal(x) === null;

/* A removal's retirement terms as sealed, in their shape, or null; whether a device would sign them is `removalRefusalHere`'s. */
const retirementTermsOf = (x: unknown): RetirementTerms | null => {
  if (typeof x !== 'object' || x === null) return null;
  const filedUpTo = 'filedUpTo' in x ? x.filedUpTo : undefined;
  const threshold = 'threshold' in x ? x.threshold : undefined;
  const atHead = 'atHead' in x ? x.atHead : undefined;
  if (
    typeof filedUpTo !== 'object' ||
    filedUpTo === null ||
    !Object.values(filedUpTo).every((v) => Number.isSafeInteger(v) && v >= 0) ||
    typeof threshold !== 'number' ||
    !Number.isSafeInteger(threshold) ||
    threshold < 1 ||
    (atHead !== undefined && (typeof atHead !== 'string' || !/^[0-9a-f]{64}$/u.test(atHead)))
  )
    return null;
  const st = 'statement' in x ? x.statement : undefined;
  let statement: RetirementTerms['statement'];
  if (st !== undefined) {
    if (
      st === null ||
      typeof st !== 'object' ||
      !('recordsKey' in st) ||
      typeof st.recordsKey !== 'string' ||
      !('seat' in st) ||
      typeof st.seat !== 'string' ||
      !('signature' in st) ||
      typeof st.signature !== 'string'
    )
      return null;
    statement = { recordsKey: st.recordsKey, seat: st.seat, signature: st.signature };
  }
  return {
    filedUpTo: { ...filedUpTo },
    threshold,
    ...(typeof atHead === 'string' ? { atHead } : {}),
    ...(statement === undefined ? {} : { statement })
  };
};

/* The person waiting for the seat a link or code proposal adds, held to everything a waiting request is held to. */
async function waitingForTheSeatHere(
  service: GovernedCallService,
  accountId: string,
  viewingKey: KeysHeld,
  signerId: unknown,
  records: RecordsForTheRound | undefined,
  leaves: SeatingReads['leaves'] | undefined
): Promise<PendingSignerPayload> {
  if (!service.sealedAccount) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's list of signers, so it cannot check this " +
        'proposal. Reload the page to get the current version.'
    );
  }
  let found: PendingSignerPayload | undefined;
  try {
    const sealedAccount = (await service.sealedAccount!(accountId)) as SealedAccount & {
      roster?: SealedCompanyRecord | null;
    };
    /* The signers are read only from the company's roster record, never from a list on its account record. */
    if ((sealedAccount.roster ?? null) === null) throw new NotOpenedOnThisDevice(NO_ROSTER_RECORD);
    const signers = openAccount(sealedAccount, viewingKey, sealedAccount.roster).signers;
    const named = signers.find((x) => x.id === signerId);
    /*
     * Only a person waiting for a seat is invited, with the leaf their own proof carries: any seat files the roster whole and
     * anybody can write to the inbox, so neither alone says who the invitee is.
     */
    if (named?.status === 'pending') {
      const box = sealedAccount.pendingSigners.find((p) => p.id === named.id);
      if (!box) {
        throw new SeatKeyNotFromTheInvitee(
          "This person's acceptance could not be found. Access was not granted and " +
            'nothing was sent. Reload the page; if they are still shown as waiting, press Grant access again.'
        );
      }
      let opened: { readonly value: PendingSignerPayload; readonly key: Hex };
      try {
        opened = answerOpenedWith<PendingSignerPayload>(viewingKey, box.sealed, accountId);
      } catch (e) {
        throw new SeatKeyNotFromTheInvitee(e instanceof Error ? e.message : String(e));
      }
      const waiting = opened.value;
      refuseASeatKeyNotFromTheInvitee(opened.key, accountId, waiting);
      /* The person invited, by a seat this device believes, and a leaf made for their wallet: checked again on every open. */
      if (records === undefined || leaves === undefined) {
        throw new NotOpenedOnThisDevice(
          'This page cannot check who this seat is for, or that its keys are made for their ' +
            'wallet, so it cannot act on it. Reload the page to get the current version.'
        );
      }
      const believed = await records.directory();
      await refuseASeatNotForTheInvited(sealedAccount, viewingKey, box, waiting, {
        seats: provedSeatsOf(believed.dir.seats),
        onTheChain: believed.holders.seats,
        leaves
      });
      /* The same keys as somebody already on the list is the same person twice, or a copy. */
      if (
        signers.some(
          (x) =>
            x.id !== named.id &&
            (x.signingPublicKey === waiting.signingPublicKey ||
              (x.leafCommitment ?? '').toLowerCase() === waiting.leafCommitment.toLowerCase())
        )
      ) {
        throw new SeatKeyNotFromTheInvitee(
          'These keys already belong to another signer on this company, so they ' +
            'cannot be given access under this name. Access was not granted and nothing was sent. Do not give this ' +
            'person access: they need a new invitation, and check with them that they were the one who accepted.'
        );
      }
      found = waiting;
    }
  } catch (e) {
    if (e instanceof SeatKeyNotFromTheInvitee || e instanceof NotOpenedOnThisDevice) throw e;
    throw new NotOpenedOnThisDevice(
      "This device cannot read the company's list of signers, so it cannot check this " +
        'proposal. Reload the page and try again. If it happens again, do not act on this proposal.',
      { cause: e }
    );
  }
  if (found === undefined) {
    throw new NotOpenedOnThisDevice(
      "The person this proposal gives access to is not waiting for a seat on the company's " +
        'list of signers. Withdraw this proposal, then grant access again.'
    );
  }
  return found;
}

/*
 * An add-signer proposal opened here: the change its signers approve, made from the signed invitation it carries, held to
 * one set of checks whichever way the signer joined.
 */
async function addSignerOpenedHere(
  service: GovernedCallService,
  accountId: string,
  viewingKey: KeysHeld,
  rec: { readonly chainId: string },
  body: { readonly signerId?: unknown; readonly invite?: unknown; readonly invited?: unknown },
  salt: string,
  records: RecordsForTheRound | undefined,
  leaves: SeatingReads['leaves'] | undefined
): Promise<GovernanceOnTheWire> {
  const given = body.invite;
  const address = typeof given === 'object' && given !== null && 'address' in given ? given.address : undefined;
  const scope = typeof given === 'object' && given !== null && 'scope' in given ? given.scope : undefined;
  if (
    typeof address !== 'string' ||
    !HEX64.test(address.toLowerCase()) ||
    typeof scope !== 'string' ||
    !HEX64.test(scope.toLowerCase())
  ) {
    throw new NotOpenedOnThisDevice(
      'This proposal does not say which address it invites, or with which rights. Withdraw it ' +
        'and invite the person again.'
    );
  }
  /* A proposal that seats somebody waiting, or whose invitation names a leaf, is for the person waiting under that name. */
  const terms =
    typeof body.invited === 'object' && body.invited !== null && 'terms' in body.invited
      ? body.invited.terms
      : undefined;
  const leaf = typeof terms === 'object' && terms !== null && 'leaf' in terms ? terms.leaf : undefined;
  const forOneWaiting = body.signerId !== undefined || leaf !== undefined;
  const waiting = forOneWaiting
    ? await waitingForTheSeatHere(service, accountId, viewingKey, body.signerId, records, leaves)
    : null;
  if (records === undefined) {
    throw new NotOpenedOnThisDevice(
      'This page cannot check which seat signed this invitation, so it cannot act on it. Reload ' +
        'the page to get the current version.'
    );
  }
  /* The address and rights sealed beside the invitation are the raiser's word; what this device approves is made from the signed one. */
  const invited = body.invited;
  const why = invitationByAddressRefusal(
    accountId,
    invited,
    { address, scope },
    provedSeatsOf((await records.directory()).dir.seats)
  );
  if (why !== null) throw new NotOpenedOnThisDevice(why);
  if (!isSignedSeatInvitation(invited)) throw new NotOpenedOnThisDevice(INVITATION_UNSIGNED);
  const unbound = approvedInvitationRefusal(invited, { salt, chainId: rec.chainId });
  if (unbound !== null) {
    throw new NotOpenedOnThisDevice(
      `${NOT_APPROVED_SAID[unbound]}, so this device does not approve it. Do not approve it. Withdraw it, and invite the person again.`
    );
  }
  const notTheirs = waiting === null ? null : linkInvitationRefusal(accountId, invited, waiting, null);
  if (notTheirs !== null) throw new NotOpenedOnThisDevice(notTheirs);
  /* The threshold the seat sets once taken is the signed invitation's too: none keeps the one in force. */
  return seatByAddressChangeOf(invited.terms.invite!);
}

/** A removal opened here: the leaf it takes off, the threshold it leaves the company at, and its retirement terms when sealed. */
function removalOpenedHere(body: ProposalBody): {
  readonly governance: GovernanceOnTheWire;
  readonly retirement: RetirementTerms | undefined;
} {
  let retirement: RetirementTerms | undefined;
  /* The leaf is the proposal's own, sealed inside it; who it is and whether to remove it is judged where the removal is made. */
  if (typeof body.leaf !== 'string' || !HEX64.test(body.leaf.toLowerCase())) {
    throw new NotOpenedOnThisDevice(
      'This proposal does not say which signer it removes. Withdraw it and raise the removal again.'
    );
  }
  if (body.retirement !== undefined) {
    const terms = retirementTermsOf(body.retirement);
    if (terms === null) {
      throw new NotOpenedOnThisDevice(
        "This proposal's retirement of the leaving signer is not in its shape, so this device " +
          'cannot sign it. Withdraw it and raise the removal again.'
      );
    }
    retirement = terms;
  }
  /* The threshold the company is left at, sealed beside the leaf: none or 0 keeps the one in force. */
  const t = body.newThreshold;
  if (t !== undefined && (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0)) {
    throw new NotOpenedOnThisDevice(
      'This proposal does not say which threshold it leaves the company at once the signer is removed. ' +
        'Withdraw it and raise the removal again.'
    );
  }
  const governance: GovernanceOnTheWire = {
    kind: 'remove-signer',
    leaf: body.leaf.toLowerCase(),
    ...(t === undefined || t === 0 ? {} : { threshold: String(t) })
  };
  return { governance, retirement };
}

/* What a change of seats, thresholds or a spending policy carries, read from the opened body; other kinds carry none. */
export async function governanceOpenedHere(
  service: GovernedCallService,
  accountId: string,
  viewingKey: KeysHeld,
  rec: SealedProposal,
  envelope: Envelope,
  change: StateChange,
  body: ProposalBody,
  records: RecordsForTheRound | undefined,
  leaves: SeatingReads['leaves'] | undefined
): Promise<{ readonly governance: GovernanceOnTheWire | undefined; readonly retirement: RetirementTerms | undefined }> {
  let governance: GovernanceOnTheWire | undefined;
  let retirement: RetirementTerms | undefined;
  if (envelope.kind === 'remove-signer') {
    ({ governance, retirement } = removalOpenedHere(body));
  } else if (envelope.kind === 'add-signer') {
    governance = await addSignerOpenedHere(service, accountId, viewingKey, rec, body, change.salt, records, leaves);
  } else if (envelope.kind === 'set-threshold') {
    if (!wholeThreshold(body.newThreshold)) {
      throw new NotOpenedOnThisDevice(
        'This proposal does not say how many approvals it requires. Withdraw it and make the ' + 'change again.'
      );
    }
    governance = { kind: 'threshold', threshold: String(body.newThreshold) };
  } else if (envelope.kind === 'set-vault-threshold') {
    if (!wholeThreshold(body.newThreshold) || typeof body.vault !== 'string' || !HEX64.test(body.vault)) {
      throw new NotOpenedOnThisDevice(
        'This proposal does not say which vault it is for, or how many approvals that vault ' +
          'would need. Withdraw it and make the change again.'
      );
    }
    governance = { kind: 'vault-threshold', vault: body.vault, threshold: String(body.newThreshold) };
  } else if (envelope.kind === 'set-spending-policy') {
    const { vault, assetKey, commitment } = body;
    if (
      typeof vault !== 'string' ||
      !HEX64.test(vault) ||
      typeof assetKey !== 'string' ||
      !HEX64.test(assetKey) ||
      typeof commitment !== 'string' ||
      !HEX64.test(commitment)
    ) {
      throw new NotOpenedOnThisDevice(
        'This proposal does not say which vault and currency its spending policy is for, or ' +
          'which policy. Withdraw it and set the policy again.'
      );
    }
    governance = { kind: 'spending-policy', vault, assetKey, commitment };
  } else if (envelope.kind === 'set-policy-bar') {
    if (typeof body.newPolicyBar !== 'number' || !Number.isInteger(body.newPolicyBar) || body.newPolicyBar < 1) {
      throw new NotOpenedOnThisDevice(
        'This proposal does not say how many approvals a change to a spending policy would ' +
          'need. Withdraw it and make the change again.'
      );
    }
    governance = { kind: 'policy-bar', bar: String(body.newPolicyBar) };
  }
  return { governance, retirement };
}
