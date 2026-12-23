/** The company's records as a signer's device seals them, and stand-ins for their opening, for tests. */
import { canonical, type Hex, seal } from 'vaults-core/core/crypto.js';
import { sealRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import {
  type CompanyRecordKind,
  SEALED_UNDER_PURPOSE,
  type SealedCompanyRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import type { OpenedRound } from 'vaults-web-shared/governed-call-builder.js';

export interface ARecord {
  readonly id: string;
  readonly chainId: string;
  readonly kind?: string;
  readonly summary?: string;
  readonly vault?: string;
  readonly digest?: string;
  readonly salt: string;
  readonly asset?: string;
  readonly amount?: bigint;
  readonly batchDigest?: string;
  /** What else the sealed payload carries; `__change: undefined` seals none, as some kinds are written. */
  readonly payload?: Record<string, unknown>;
}

/** The header the company stores a proposal under: open, with no approval yet, at the first key. */
export const aProposalHeader = (
  accountId: string,
  id: string,
  chainId: string,
  digest: string = '00'.repeat(32)
): Omit<SealedProposal, 'sealed'> => ({
  id,
  accountId,
  status: 'open',
  createdAt: '2026-09-26T00:00:00.000Z',
  digest,
  chainId,
  approvalCount: 0,
  keyEpoch: 0
});

/** A proposal as the service serves it: its header and a sealed body no key here opens. */
export const aServedProposal = (accountId: string, id: string, over: Partial<SealedProposal> = {}): SealedProposal => ({
  ...aProposalHeader(accountId, id, `chain_${id}`),
  sealed: { iv: 'aa', tag: 'bb', body: 'cc' },
  ...over
});

/** One proposal, sealed as the company stores it, for the company named. */
export function sealedProposalFor(accountId: string, viewingKey: Hex, r: ARecord): SealedProposal {
  const change = {
    asset: r.asset ?? 'GBP',
    amount: r.amount ?? 0n,
    batchDigest: r.batchDigest ?? '77'.repeat(32),
    salt: r.salt
  };
  const payload = { entries: [], __change: change, ...(r.payload ?? {}) };
  if (payload.__change === undefined) delete (payload as { __change?: unknown }).__change;
  const sealedPayload = seal(canonical(payload), viewingKey);
  return {
    ...aProposalHeader(accountId, r.id, r.chainId, r.digest),
    sealed: sealRecord(
      'proposals',
      accountId,
      {
        kind: r.kind ?? 'payroll',
        summary: r.summary ?? 'a round',
        vault: r.vault ?? '99'.repeat(32),
        sealedPayload,
        proposedBy: 'sgn_1',
        approvals: []
      },
      viewingKey
    )
  };
}

/** The device's opening, stood in for: each proposal named opens with the identity given. */
export const opensAs =
  (chainIds: Readonly<Record<string, string>>) =>
  async (proposalId: string): Promise<OpenedRound> => {
    const chainId = chainIds[proposalId];
    if (chainId === undefined) throw new Error(`no record of ${proposalId} to open`);
    return { chainId, digest: '', vault: '', salt: '', summary: '' };
  };

/** The keys a test's company record carries for the database to keep it: one seat's for a kind under the company's key, none under a purpose key. */
export const wrappedForTheDatabase = (kind: CompanyRecordKind, signerId: string): SealedCompanyRecord['wrapped'] =>
  SEALED_UNDER_PURPOSE[kind] === undefined
    ? [{ signerId, wrapped: { ephemeral: 'ee'.repeat(32), iv: 'i', tag: 't', body: 'b' } }]
    : [];
