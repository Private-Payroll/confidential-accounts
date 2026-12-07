/** A seat proposal bound to its invitation as a signer's device raises it (`seatSignerOnDevice`), for tests that file or serve one. */
import { type Hex, parseCanonical, type Sealed, unseal } from '../core/crypto.js';
import {
  invitationProposalSalt,
  seatByAddressChangeOf,
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signSeatInvitation
} from '../core/invitation.js';
import { sealGovernanceProposal, signProposalFiling } from '../core/proposal-filing.js';
import { openRecord } from '../core/sealed-records.js';
import type { SealedProposal } from '../core/types.js';
import type { CompanyOps } from '../db/company-store/operations.js';

const { identityOfAChange } = await import('vaults-web-shared/governed-call-builder.js');
const { pureCircuits } = await import('../../contracts/managed/contract/index.js');

/** A company where only a proposal is written: a company's writes at a scope, or a catcher of the one proposal a raise writes. */
export interface ProposalWrittenAt {
  write<T>(fn: (ops: Pick<CompanyOps, 'putProposal'>) => Promise<T>): Promise<T>;
}

/**
 * The proposal `rec` bound to its invitation: the same id, its invitation and filing signed again by `signingSecret`, the seat that signed them.
 */
export const seatRoundBound = (
  rec: SealedProposal,
  accountId: string,
  viewingKey: Hex,
  signingSecret: Hex,
  over: Partial<SeatInvitationTerms> = {}
): SealedProposal => {
  const { id } = rec;
  const envelope = openRecord<{ kind: string; summary: string; vault: Hex; proposedBy: string; sealedPayload: Sealed }>(
    'proposals',
    accountId,
    rec.sealed,
    viewingKey
  );
  const {
    entries: _e,
    __change: change,
    ...body
  } = parseCanonical<{
    invited: SignedSeatInvitation;
    entries?: unknown;
    __change: { asset: string; amount: string; batchDigest: Hex };
  }>(unseal(envelope.sealedPayload, viewingKey));
  const { proposal: _p, ...signed } = body.invited.terms;
  const terms = { ...signed, ...over };
  const salt = invitationProposalSalt({ terms, signedBy: body.invited.signedBy });
  const made = identityOfAChange({ accountPure: pureCircuits }, seatByAddressChangeOf(terms.invite!), salt);
  const invited = signSeatInvitation({ ...terms, proposal: made.chainId.toLowerCase() as Hex }, signingSecret);
  const sealed = sealGovernanceProposal({
    accountId,
    viewingKey,
    kind: 'add-signer',
    summary: envelope.summary,
    noVault: made.noVault as Hex,
    body: { ...body, invite: { address: terms.invite!.address, scope: terms.invite!.scope }, invited },
    change: { asset: change.asset, amount: BigInt(change.amount), batchDigest: change.batchDigest, salt: salt as Hex },
    proposedBy: envelope.proposedBy
  });
  const unsigned = {
    id,
    digest: made.digest as Hex,
    chainId: made.chainId as Hex,
    keyEpoch: rec.keyEpoch ?? 0,
    createdAt: rec.createdAt,
    sealed
  };
  /* Filed as the record was: signed again by the filer only where the service's record carried a filer's signature. */
  return {
    ...rec,
    ...(rec.filedBy === undefined ? unsigned : signProposalFiling(accountId, unsigned, signingSecret))
  } as SealedProposal;
};

/**
 * Raises a seat proposal through `raise`, catching it on its way, and files it in the company only once bound, as a filing never changes.
 * @returns what `raise` answered under the bound identity, the proposal as raised, and the bound proposal the service serves.
 */
export const aSeatRoundFiledBound = async <T extends { readonly chainId: string; readonly digest: string }>(
  at: ProposalWrittenAt,
  raise: (into: ProposalWrittenAt) => Promise<T>,
  accountId: string,
  viewingKey: Hex,
  signingSecret: Hex
): Promise<{ readonly round: T; readonly unbound: SealedProposal; readonly bound: SealedProposal }> => {
  const raisedAs: SealedProposal[] = [];
  const raised = await raise({
    /* Answered with the version a new row is written at, though the raise as caught is never written. */
    write: (fn) =>
      fn({
        putProposal: (p) => {
          raisedAs.push(p);
          return Promise.resolve(1);
        }
      })
  });
  const [unbound] = raisedAs;
  if (unbound === undefined || raisedAs.length !== 1)
    throw new Error('the raise did not write down exactly one proposal');
  const bound = seatRoundBound(unbound, accountId, viewingKey, signingSecret);
  await at.write((ops) => ops.putProposal(bound, 0));
  return { round: { ...raised, chainId: bound.chainId, digest: bound.digest }, unbound, bound };
};
