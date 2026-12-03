/** Type guards for the signed filings a route takes, each passing exactly what the filing's own refusal passes. */
import { type WaitingSignerWithdrawal, withdrawalRefusal } from '../core/invitation.js';
import { type InvitationFiling, whyThisIsNotAnInvitation } from '../core/invitation-filing.js';
import { proposalFilingRefusal, type SignedProposalFiling } from '../core/proposal-filing.js';
import { runFilingRefusal, type SignedRunFiling } from '../core/run-filing.js';
import { type ManifestEntry, manifestEntryRefusal } from '../midnight/record-manifest.js';
import { type TreeHeader, treeHeaderShapeRefusal } from '../midnight/record-tree.js';

/** Whether a filing is a run this company can keep: its refusal finds nothing. */
export const isRunFiling = (company: string, f: unknown): f is SignedRunFiling => runFilingRefusal(company, f) === null;

/** Whether a filing is a proposal this company can write down: its refusal finds nothing. */
export const isProposalFiling = (company: string, f: unknown): f is SignedProposalFiling =>
  proposalFilingRefusal(company, f) === null;

/** Whether a filing is an invitation this company can keep: its refusal finds nothing. */
export const isInvitationFiling = (company: string, f: unknown): f is InvitationFiling =>
  whyThisIsNotAnInvitation(f, company) === null;

/** Whether a filing is a signed withdrawal of somebody waiting for a seat in this company: its refusal finds nothing. */
export const isWithdrawalFiling = (company: string, f: unknown): f is WaitingSignerWithdrawal =>
  withdrawalRefusal(f, company) === null;

/** Whether a value is an entry of this company's records: its refusal finds nothing. */
export const isManifestEntry = (company: string, e: unknown): e is ManifestEntry =>
  manifestEntryRefusal(company, e) === null;

/** Whether a value is a header of this company's record tree in its shape: its refusal finds nothing. */
export const isTreeHeader = (company: string, h: unknown): h is TreeHeader =>
  treeHeaderShapeRefusal(company, h) === null;
