/** A change to the company open past its deadline is read as expired and is never carried out from here. */
import { describe, expect, it } from 'vitest';

import { ProposalKind, pureCircuits as P } from '../../contracts/managed/contract/index.js';
import { pureCircuits as V } from '../../contracts/managed-vault/contract/index.js';
import { CLOCK_AHEAD_SECONDS } from '../core/proposal-filing.js';
import { aProposalRecord } from '../testing/a-proposal-record.js';
import { anAccountLedger } from '../testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { adoptionRoundOf, startStandingOf, type VaultLedgerForAStart } from './vault-start.js';

const VAULT = 'ab'.repeat(32);
const DEADLINE = 5_000n;
/** A map of the vault's that holds nothing: a vault with no secret yet. */
const nothingHeld = <T>() => ({
  isEmpty: () => true,
  size: () => 0n,
  member: () => false,
  lookup: (): T => {
    throw new Error('this vault holds nothing yet');
  },
  [Symbol.iterator]: (): Iterator<[Uint8Array, T]> => [][Symbol.iterator]()
});

describe('A CHANGE PAST ITS DEADLINE', () => {
  it("reads as expired in a vault's start from its deadline less the clock margin, and not a moment before", () => {
    const round = adoptionRoundOf(P, VAULT);
    const record = aProposalRecord({ kind: ProposalKind.governance, needed: 2n, deadline: DEADLINE });
    const account = anAccountLedger({
      threshold: 2n,
      removals: 0n,
      vaults: { member: () => false },
      proposals: { member: () => true, lookup: () => record },
      approvalCounts: { lookup: () => ({ read: () => 2n }) }
    });
    const vaultLedger: VaultLedgerForAStart = {
      nonceCommitment: new Uint8Array(32),
      copiesWritten: new Uint8Array(32),
      copiesRoot: nothingHeld<{ field: bigint }>(),
      copies: nothingHeld<Uint8Array[]>()
    };
    const at = (now: bigint) =>
      startStandingOf({ vault: V, account: P }, { vault: VAULT, account, vaultLedger, now }).adoption;
    const past = DEADLINE - BigInt(CLOCK_AHEAD_SECONDS);
    /* RED WHEN: an adoption the account may refuse by the time an approval sent now lands reads as ready to carry out. */
    expect(at(past)).toMatchObject({ proposal: round.proposal, open: true, approvals: 2, expired: true });
    /* RED WHEN: an adoption reads as expired while an approval sent now still reaches the chain in time. */
    expect(at(past - 1n).expired).toBeUndefined();
  });
});
