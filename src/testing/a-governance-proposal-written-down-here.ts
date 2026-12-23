/** A governance proposal and a seat request written down as a signer's device writes them, for tests that read one back. */
import { nanoid } from 'nanoid';
import { assetIdBytes, NO_ASSET } from 'vaults-core/core/assets.js';
import { commit, type Hex, newBlinding } from 'vaults-core/core/crypto.js';
import {
  type GovernancePayloadBody,
  newProposalId,
  sealGovernanceProposal,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import { sealToInbox } from 'vaults-core/core/sealed-records.js';
import type { PendingSignerPayload, Role } from 'vaults-core/core/types.js';
import type { GovernedThroughTheRecords } from 'vaults-web-shared/company-change-on-device.js';
import { governanceIdentityOfTheContract } from 'vaults-web-shared/testing/invitation-approved.js';
import type { ProposalWrittenAt } from 'vaults-web-shared/testing/seat-round-bound.js';

import type { CompanyWritesAt } from '../db/company-at.js';
import { partVersionsOf } from '../db/postgres-store.js';

type GovernanceKind = Parameters<typeof sealGovernanceProposal>[0]['kind'];

const KIND_OF: Readonly<Record<GovernedThroughTheRecords['kind'], GovernanceKind>> = {
  'add-signer': 'add-signer',
  'remove-signer': 'remove-signer',
  threshold: 'set-threshold',
  'vault-threshold': 'set-vault-threshold',
  'spending-policy': 'set-spending-policy',
  'policy-bar': 'set-policy-bar',
  'pay-key': 'pay-key'
};

/** A governance proposal written down: its name at the service, its identity on the chain, the salt sealed in it and its change. */
interface GovernanceWrittenDown {
  readonly id: string;
  readonly chainId: string;
  readonly digest: string;
  readonly salt: Hex;
  readonly summary: string;
  readonly half: { readonly assetId: string; readonly changeAmount: string; readonly changeBatchDigest: string };
}

/**
 * Writes down `change` as the seat `seat` would, under `salt` and the name `id` (fresh when not given).
 * The filing is signed only when `signingSecret` is given.
 */
export const aGovernanceProposalWrittenDownHere = async (
  company: ProposalWrittenAt,
  c: { readonly accountId: string; readonly viewingKey: Hex },
  r: {
    readonly change: GovernedThroughTheRecords;
    readonly summary: string;
    readonly body: GovernancePayloadBody;
    readonly seat: string;
    readonly signingSecret?: Hex;
    readonly proposerRole?: Role;
    readonly salt?: Hex;
    readonly id?: string;
  }
): Promise<GovernanceWrittenDown> => {
  const salt = r.salt ?? newBlinding();
  const identity = await governanceIdentityOfTheContract(r.change, salt);
  const change = { asset: NO_ASSET, amount: 0n, batchDigest: commit('', ''), salt };
  const unsigned = {
    id: r.id ?? newProposalId(),
    digest: identity.digest as Hex,
    chainId: identity.chainId as Hex,
    keyEpoch: 0,
    createdAt: new Date().toISOString(),
    sealed: sealGovernanceProposal({
      accountId: c.accountId,
      viewingKey: c.viewingKey,
      kind: KIND_OF[r.change.kind],
      summary: r.summary,
      noVault: identity.noVault as Hex,
      body: r.body,
      change,
      proposedBy: r.seat,
      ...(r.proposerRole === undefined ? {} : { proposerRole: r.proposerRole })
    })
  };
  const filing = r.signingSecret === undefined ? unsigned : signProposalFiling(c.accountId, unsigned, r.signingSecret);
  await company.write((ops) =>
    ops.putProposal(
      {
        id: filing.id,
        accountId: c.accountId,
        status: 'open',
        createdAt: filing.createdAt,
        digest: filing.digest,
        chainId: filing.chainId,
        approvalCount: 0,
        keyEpoch: filing.keyEpoch,
        sealed: filing.sealed,
        wiring: null,
        ...('filedBy' in filing ? { filedBy: filing.filedBy } : {})
      },
      0
    )
  );
  return {
    id: filing.id,
    chainId: identity.chainId,
    digest: identity.digest,
    salt,
    summary: r.summary,
    half: {
      assetId: Buffer.from(assetIdBytes(NO_ASSET)).toString('hex'),
      changeAmount: '0',
      changeBatchDigest: change.batchDigest
    }
  };
};

/** `request`, by the person signed in as `userId`, waiting in `accountId`'s inbox; returns its name there. */
export const aSeatRequestWaitingHere = async (
  company: Pick<CompanyWritesAt, 'read' | 'write'>,
  accountId: string,
  userId: string,
  request: PendingSignerPayload
): Promise<{ readonly id: string }> => {
  const rec = await company.read((r) => r.getAccount());
  if (rec === null) throw new Error(`the test's store holds no company ${accountId}`);
  const pending = {
    id: `sgn_${nanoid(10)}`,
    userId,
    createdAt: new Date().toISOString(),
    sealed: sealToInbox(request, rec.inboxPublicKey)
  };
  await company.write((ops) =>
    ops.writePendingSigners([...rec.pendingSigners, pending], partVersionsOf(rec).pendingSigners)
  );
  return { id: pending.id };
};
