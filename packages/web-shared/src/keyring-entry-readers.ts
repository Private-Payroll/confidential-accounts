/** The schemas a saved keyring's entries are read with when the keys open, and checked with before they are sealed. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { isCompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import type { DirectoryEntryStatement, SeatOpening } from 'midnight-identity/profile/records-key';
import type {
  Inviter,
  SeatInvitationAddress,
  SeatInvitationTerms,
  SignedOffer,
  SignedSeatInvitation,
  SignerOffer
} from 'vaults-core/core/invitation.js';
import { isRole, isSignerRole, type Role, type SignerRole } from 'vaults-core/core/roles.js';
import type { RightsRecord } from 'vaults-core/core/seat-rights.js';
import type { CommitteeKey } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import type { KeptSeatInvitation } from './invitation-refusals.js';

export const companyLabel = z.custom<CompanyLabel>(isCompanyLabel);
export const accountAddress = z.custom<AccountAddress>((v) => readAccountAddress(v) !== null);
export const role = z.custom<Role>(isRole);
export const signerRole = z.custom<SignerRole>(isSignerRole);

export const taggedKey: z.ZodType<CommitteeKey> = z.object({ tag: z.string(), value: z.string() });

export const statement: z.ZodType<DirectoryEntryStatement> = z.object({
  account: z.string(),
  signingKey: z.string(),
  wrappingKey: z.string(),
  seat: z.string(),
  signature: z.string()
});

const seatOpening: z.ZodType<SeatOpening> = z.object({
  publicKey: z.string(),
  scope: z.string(),
  blinding: z.string(),
  walletKey: taggedKey,
  salt: z.string()
});

const inviter: z.ZodType<Inviter> = z.object({ committeeKey: taggedKey, statement, opening: seatOpening });

const inviteAddress: z.ZodType<SeatInvitationAddress> = z.object({
  address: z.string(),
  salt: z.string(),
  scope: z.string(),
  threshold: z.string().optional()
});

export const termsShown = z.object({
  company: z.string(),
  invitation: z.string(),
  person: z.string(),
  name: z.string(),
  role,
  leaf: z.string().optional(),
  replaces: z.object({ invitation: z.string(), signedBy: z.string(), signature: z.string() }).optional()
});

const terms: z.ZodType<SeatInvitationTerms> = termsShown.extend({
  vaults: z.array(z.string()).optional(),
  invite: inviteAddress.optional(),
  proposal: z.string().optional()
});

export const signedInvitation: z.ZodType<SignedSeatInvitation> = z.object({
  terms,
  signedBy: z.string(),
  signature: z.string()
});

const rights: z.ZodType<RightsRecord> = z.object({
  mayRaise: z.boolean(),
  mayApprove: z.boolean(),
  mayHold: z.boolean(),
  everyVault: z.boolean(),
  vaults: z.array(z.string())
});

const registryMark = z.object({
  leaf: z.string(),
  written: z.literal(true).optional(),
  sent: z.object({ index: z.number(), at: z.string() }).optional()
});

/** Where a seat's private registry entry stands: the leaf it is for, and whether it was written or only sent. */
export type RegistryMark = z.infer<typeof registryMark>;

const seatParts = {
  signingSecret: z.string(),
  wrappingSecret: z.string(),
  blinding: z.string(),
  rights: rights.optional(),
  invitedBy: inviter.optional(),
  invited: signedInvitation.optional(),
  opening: seatOpening.optional(),
  seat: z.number().optional()
};

export const savedAccountKeys = z.object({
  signerId: z.string(),
  ...seatParts,
  scope: z.unknown().optional(),
  registry: registryMark.optional()
});

/** A seat as saved: its scope is kept as it was written, since seats saved before scopes may carry none. */
export type SavedAccountKeys = z.infer<typeof savedAccountKeys>;

/** A seat this device holds on a company, with the scope its leaf commits to. */
export type AccountKeys = Omit<SavedAccountKeys, 'scope'> & { scope: string };

export const formerSeat = savedAccountKeys.extend({ accountId: z.string() });

/** A seat set aside so a new one on its company can be kept, under its signing public key. */
export type FormerSeat = z.infer<typeof formerSeat>;

const signerOffer: z.ZodType<SignerOffer> = z.object({
  kind: z.literal('signer'),
  name: z.string(),
  role,
  seat: z.object({ nonce: z.string(), secret: z.string() }),
  invited: signedInvitation,
  byAddress: z.object({ address: z.string(), proposalSalt: z.string() }).optional()
});

export const pendingSeat = z.object({
  accountId: z.string(),
  signingPublicKey: z.string(),
  ...seatParts,
  scope: z.string(),
  joining: z
    .object({
      invitation: z.string(),
      acceptance: z.string(),
      inbox: z.string(),
      label: z.string(),
      account: z.string(),
      offer: signerOffer,
      /* When the offer stops being answered, in milliseconds; absent, the seat is kept for good. */
      expiresAt: z.number().optional(),
      confirmed: z.literal(true).optional()
    })
    .optional()
});

/** A seat made on this device whose leaf is not yet on the account, kept under its signing public key. */
export type PendingSeat = z.infer<typeof pendingSeat>;

const signedSeatOffer: z.ZodType<SignedOffer> = z.object({
  offer: z.object({
    company: z.string(),
    companyName: z.string(),
    label: companyLabel,
    account: accountAddress,
    inboxPublicKey: z.string(),
    expiresAt: z.number(),
    madeAt: z.string().optional(),
    for: signerOffer,
    inviter
  }),
  signature: z.string()
});

export const keptSeatInvitation: z.ZodType<KeptSeatInvitation> = z.object({
  company: z.string(),
  id: z.string(),
  token: z.string(),
  link: z.string(),
  offer: signedSeatOffer
});

export const owedDirectoryEntry = z.object({
  person: z.string(),
  company: companyLabel,
  signed: z.object({ committeeKey: taggedKey, entry: statement }),
  opening: seatOpening.optional(),
  invited: signedInvitation.optional()
});

/** A seat's directory entry this device signed and has not yet seen filed. */
export type OwedDirectoryEntry = z.infer<typeof owedDirectoryEntry>;

export const payeeJoinKept = z.object({ company: z.string(), address: z.string() });

/** A join as a payee this device sent, kept under its invitation. */
export type PayeeJoinKept = z.infer<typeof payeeJoinKept>;
