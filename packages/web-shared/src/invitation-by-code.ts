/** A person added from a code they gave, on a seat's own device.
 * Every code is read for this company and refused when its parts were changed. */
import { payeeCodeFingerprint, seatKeyFingerprint } from 'midnight-identity/profile/fingerprint';
import { JOIN_CODE_REFUSAL, type JoinCode, readJoinCode } from 'midnight-identity/profile/join-code';
import { acceptanceProofOf } from 'vaults-core/core/invitation.js';
import { inboxPublicKey as inboxOf, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { type InviteAddressOf, seatAddressSignedFor } from 'vaults-core/core/seat-address.js';
import { proveSeatKeys } from 'vaults-core/core/seat-invite-proof.js';
import { type SeatOpening, type WalletKey, walletKeyProvedBy } from 'vaults-core/core/seat-opening.js';
import type { PendingSignerPayload, Role } from 'vaults-core/core/types.js';

import { filePayeeInvitation } from './invitation-payee-filed.js';
import {
  answered,
  type EmployeeSpec,
  type InvitingCompany,
  type InvitingSeat,
  refuseASeatThatMayNotInvite,
  refuseVaultsBeyondTheSeat
} from './invitation-refusals.js';
import { fileSignerInvitation } from './invitation-signer-filed.js';
import { isCodeOf, payeeHandoverOf } from './invitation-taken-on-device.js';
import type { CompanyWrites } from './records-source.js';
import type { InvitationSource } from './service-asks.js';

/**
 * How a code's person is added: the company's writes (the invitation filed through them), and the invitation's own
 * acceptance, asked as its holder asks it.
 */
export interface CodeAsks {
  readonly writes: CompanyWrites;
  readonly invitations: Pick<InvitationSource, 'acceptSigner' | 'acceptPayee'>;
}

/** Thrown for a pasted code this device will not add anybody from; nothing was filed. */
export class CodeNotTaken extends Error {
  constructor(why: string) {
    super(`${why} Nothing was filed.`);
    this.name = 'CodeNotTaken';
  }
}

const codeFor = <K extends 'signer' | 'payee'>(text: string, company: InvitingCompany, kind: K) => {
  const code = readJoinCode(text, company.label);
  if (typeof code === 'string') throw new CodeNotTaken(JOIN_CODE_REFUSAL[code]);
  if (!isCodeOf(code, kind)) {
    throw new CodeNotTaken(
      kind === 'signer'
        ? 'This is a code for being paid, not for a seat.'
        : 'This is a code for a seat, not for being paid.'
    );
  }
  return code;
};

/** The seat address a code carries for this company and leaf, refused unless the wallet that signed the code signed it. */
function seatAddressOfTheCode(
  carried: JoinCode['seatAddress'],
  walletKey: WalletKey,
  company: InvitingCompany,
  parts: Extract<JoinCode['parts'], { kind: 'signer' }>,
  inviteAddressOf: InviteAddressOf
) {
  /* The chain seats whoever holds the address a proposal names, so the code must carry the joiner's own, signed by their wallet. */
  const seatAddress = seatAddressSignedFor(carried, walletKey, company.id, parts.leafCommitment, inviteAddressOf);
  if (typeof seatAddress === 'string') {
    throw new CodeNotTaken(
      "This code does not carry an address its wallet signed for the seat, made from that wallet's coin key, so " +
        'nobody can be added from it. No wallet adds that address to a code yet; that comes with joining by a code in the wallet. ' +
        'Invite this person by their private address instead.'
    );
  }
  return seatAddress;
}

/** Adds a signer from their code, after checking that the wallet which signed it made the leaf and the seat address.
 * Files an invitation and the seat request a link would; returns the request and the fingerprint to compare. */
export async function addSignerFromCodeHere(
  company: InvitingCompany,
  seat: InvitingSeat,
  text: string,
  signer: { readonly name: string; readonly role: Role },
  asks: CodeAsks,
  /** The leaf each opening makes, worked out in this device's vault worker. */
  leaves: (openings: readonly SeatOpening[]) => Promise<readonly (string | null)[]>,
  /** The account's own function making an address from a coin key and a salt: the code's address is worked out again with it. */
  inviteAddressOf: InviteAddressOf
): Promise<{ readonly id: string; readonly fingerprint: string }> {
  refuseASeatThatMayNotInvite(seat);
  const code = codeFor(text, company, 'signer');
  const { parts } = code;
  const keys = {
    signingPublicKey: parts.signingPublicKey,
    wrappingPublicKey: parts.wrappingPublicKey,
    leafCommitment: parts.leafCommitment
  };
  const opening = code.opening;
  const [leaf] = opening === undefined ? [null] : await leaves([opening]);
  const proved = walletKeyProvedBy(opening, parts.leafCommitment, () => leaf ?? null);
  if (
    opening === undefined ||
    proved === null ||
    proved.value.toLowerCase() !== code.committeeKey.value.toLowerCase()
  ) {
    throw new CodeNotTaken(
      'This code does not show that its seat is made for the wallet that signed it, so nobody can be added ' +
        'from it. Ask the person to make a new code.'
    );
  }
  const seatAddress = seatAddressOfTheCode(code.seatAddress, opening.walletKey, company, parts, inviteAddressOf);
  /*
   * A code's seat is made before anybody chose its role, for every right on every vault (`makeSignerCodeHere`): it is
   * added only as an admin, whose rights those are. Any other role is given by address, where the seat is made for it.
   */
  if (signer.role !== 'admin') {
    throw new CodeNotTaken(
      `A seat joined by a code is made for every right on every vault, so it can be added only as an admin, ` +
        `not as an ${signer.role}. Invite this person by their address to give them that role.`
    );
  }
  refuseVaultsBeyondTheSeat(
    seat,
    undefined,
    '; invite this person by their address instead, naming vaults within your own'
  );
  /* The invitation names the leaf the joiner's wallet signed, and the person it signed for. */
  const made = await fileSignerInvitation(
    company,
    seat,
    { ...signer, person: code.person },
    asks.writes,
    parts.leafCommitment
  );
  /** This proof says this device vouched for these keys, not that the joiner made them: the code's signature,
   * the opening and the fingerprint the adding person compares are what tie the keys to the joiner. */
  const waiting: PendingSignerPayload = {
    name: signer.name,
    role: signer.role,
    ...keys,
    seatProof: proveSeatKeys(made.proved, keys, { person: code.person, invitationId: made.invited.terms.invitation }),
    person: code.person,
    opening,
    invited: made.invited,
    seatAddress
  };
  const b = answered(
    await asks.invitations.acceptSigner(made.id, {
      acceptance: acceptanceProofOf(made.token),
      waiting: sealToInbox(waiting, inboxOf(made.sealing.key, company.id)),
      for: code.person
    }),
    201
  );
  if (typeof b.id !== 'string') throw new Error('the service did not say which seat request it filed.');
  return { id: b.id, fingerprint: seatKeyFingerprint(keys) };
}

/** An employee added from their code: their record and invitation are made and accepted here with that code.
 * Admitting them is a separate act; returns the person and the fingerprint of the address they are paid at. */
export async function addPayeeFromCodeHere(
  company: InvitingCompany,
  seat: InvitingSeat,
  text: string,
  spec: EmployeeSpec,
  asks: CodeAsks
): Promise<{ readonly person: string; readonly fingerprint: string }> {
  const code = codeFor(text, company, 'payee');
  const made = await filePayeeInvitation(company, seat, spec, asks.writes);
  answered(
    await asks.invitations.acceptPayee(made.id, {
      acceptance: acceptanceProofOf(made.token),
      handover: payeeHandoverOf(code, inboxOf(made.sealing.key, company.id)),
      kind: 'employee'
    }),
    201
  );
  return { person: made.person, fingerprint: payeeCodeFingerprint(code) };
}
