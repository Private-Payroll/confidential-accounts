/** A company as a fixture wrote it, with its raised leg made again as a signer's device raises one now. */
import { pureCircuits } from 'vaults-contracts/account';
import { fromHex, type Hex, parseCanonical, type Sealed, toHex, unseal } from 'vaults-core/core/crypto.js';
import { assetOfLeg, legEmployees, openSealedRun, payRecordsOf, sealedRunOf } from 'vaults-core/core/run-legs.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { RunLeg, RunPayout, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { buildRun } from 'vaults-core/midnight/payout-tree.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';

import { payingStateOf } from './payslips-of-a-run-drawn-here.js';

/**
 * The run `runId`'s one raised leg built again under the company's first pay key, its run record sealed again, and its
 * proposal and open round named by the identity that leg now has; the proposal keeps the salt it was written with.
 */
export const aRunRaisedAgainHere = (
  w: {
    readonly viewingKey: string;
    readonly sealedState: Sealed;
    readonly runs: readonly SealedRun[];
    readonly proposals: readonly SealedProposal[];
    readonly openProposals: readonly { readonly id: string; readonly approvals: number }[];
  },
  runId: string
) => {
  const key = w.viewingKey as Hex;
  const { payKey } = payingStateOf(w.sealedState, key);
  const kept = w.runs.find((r) => r.id === runId)!;
  const run = openSealedRun(kept, key);
  const leg = Object.keys(run.payout ?? {})[0] as RunLeg;
  const { epoch: _written, ...recorded } = run.payout![leg]! as RunPayout & { readonly epoch?: number };
  const records = recorded.records ?? payRecordsOf(run, legEmployees(run, leg));
  const identity = { accountId: run.accountId, runId: recorded.runId, payKeyEpoch: 0 };
  const built = buildRun(identity, [...recorded.facts], vaultDetails, { key: payKey, records }, assetOfLeg(leg));
  const { root, payees, leaves } = built.tree;
  const raised = {
    ...run,
    payout: { ...run.payout, [leg]: { ...recorded, records, payKeyEpoch: 0, root, payees, leaves } }
  };
  const was = w.proposals.find((p) => p.id === run.proposalIds[leg])!;
  const { sealedPayload } = openRecord<{ sealedPayload: Sealed }>('proposals', was.accountId, was.sealed, key);
  const { salt } = parseCanonical<{ __change: { salt: Hex } }>(unseal(sealedPayload, key)).__change;
  const window = [recorded.opensAt, recorded.closesAt, recorded.required ?? 0n] as const;
  const digest = toHex(pureCircuits.runPayload(fromHex(root), payees, ...window));
  const chainId = toHex(pureCircuits.proposalIdOf(fromHex(digest), fromHex(recorded.vault), fromHex(salt)));
  return {
    payKey,
    built,
    proposal: { id: was.id, chainId, digest },
    runs: w.runs.map((r) => (r.id === kept.id ? { ...kept, ...sealedRunOf(raised, key, kept.keyEpoch) } : r)),
    proposals: w.proposals.map((p) => (p.id === was.id ? { ...p, digest, chainId } : p)),
    openProposals: w.openProposals.map((o) => (o.id === was.chainId ? { ...o, id: chainId } : o))
  };
};
