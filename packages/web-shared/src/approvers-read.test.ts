import { describe, expect, it } from 'vitest';

import type { Hex } from '../../../src/core/crypto.js';
import { invitedSeatRightsOf, scopeOfRole } from '../../../src/core/seat-rights.js';
import {
  approversOf,
  EVERY_RIGHT,
  removalRefusal,
  seatThresholdRefusal,
  vaultsLeftShort
} from '../../../src/core/vault-approvers.js';
import { activeSeatsOnTheChain, approversFrom, rightsBelievedIn, seatAndThreshold } from './approvers-read.js';

const PAYROLL = 'aa'.repeat(32) as Hex;
const TREASURY = 'bb'.repeat(32) as Hex;
const WIDE = 'cc'.repeat(32);
const SEATS = ['e1', 'e2', 'e3'];
const held = { seats: SEATS, approvals: 1, vaultThresholds: [], adoptedVaults: [PAYROLL, TREASURY] };
const onPayroll = invitedSeatRightsOf({ role: 'approver', vaults: [PAYROLL] }, scopeOfRole('approver', [PAYROLL]));

describe('the count of who approves each vault is made from reads, on the page and in the wallet alike', () => {
  it('each seat is counted on the vaults its directory entry names, and a seat with no entry on none', () => {
    /* RED WHEN: a seat's count is not read from its directory entry's rights, or a seat with no entry is counted on every vault. */
    const rights = rightsBelievedIn([
      { seat: 'E1', retired: null, rights: EVERY_RIGHT },
      { seat: 'e2', retired: null, rights: onPayroll }
    ]);
    const roster = approversFrom({ held, companyWide: WIDE, rights });
    expect(approversOf(roster, PAYROLL)).toBe(2);
    expect(approversOf(roster, TREASURY)).toBe(1);
    expect(roster.seats.get('e3')).toEqual({ every: false, mayApprove: false, everyVault: false, onVaults: [] });
  });

  it('a retired entry, or one with no rights, gives its seat no rights', () => {
    /* RED WHEN: a retired seat's rights, or an entry that carries none, are counted. */
    const rights = rightsBelievedIn([
      { seat: 'e1', retired: 4, rights: EVERY_RIGHT },
      { seat: 'e2', retired: null }
    ]);
    expect(rights.size).toBe(0);
  });

  it('only active seats the chain holds are counted', () => {
    /* RED WHEN: a pending signer, or one the chain no longer holds, is counted as seated. */
    const mixed = [
      { status: 'pending', leafCommitment: 'e1' },
      { status: 'active', leafCommitment: 'E2' },
      { status: 'active', leafCommitment: 'e9' },
      { status: 'active', leafCommitment: null }
    ];
    expect(activeSeatsOnTheChain(mixed, ['e1', 'e2'])).toEqual(['E2']);
  });

  it('removals since an open run are counted on every vault the account holds, naming the run', () => {
    /* RED WHEN: the signers removed since a run was raised are not counted against every vault. */
    const rights = rightsBelievedIn(SEATS.map((seat) => ({ seat, retired: null, rights: EVERY_RIGHT })));
    const roster = approversFrom({
      held,
      companyWide: WIDE,
      rights,
      outrun: { removals: 1, run: 'run-1' }
    });
    expect(roster.removals).toBe(1);
    expect(roster.outrunBy).toBe('run-1');
    expect([...(roster.openRuns ?? [])].sort()).toEqual([PAYROLL, TREASURY, WIDE].sort());
    /* RED WHEN: an open run with no removal is counted for anything but a removal. */
    const open = { removals: 0, run: null, open: 'run-2' };
    expect(approversFrom({ held, companyWide: WIDE, rights, outrun: open }).openRuns).toBeUndefined();
    expect(approversFrom({ held, companyWide: WIDE, rights, outrun: open, removal: true }).openRun).toBe('run-2');
  });

  it('a seat invited with a threshold is checked as the change the wallet checks: its rights and the approvals then needed', () => {
    /* RED WHEN: the invited seat's rights or the approvals asked for are not the ones the threshold check counts. */
    expect(seatAndThreshold(onPayroll, 3)).toEqual({ kind: 'seatAndThreshold', rights: onPayroll, threshold: 3 });
    const rights = rightsBelievedIn(SEATS.map((seat) => ({ seat, retired: null, rights: EVERY_RIGHT })));
    const roster = approversFrom({ held, companyWide: WIDE, rights });
    expect(seatThresholdRefusal(roster, { seats: SEATS.length }, seatAndThreshold(EVERY_RIGHT, 5))).toMatch(
      /cannot need 5 approvals/u
    );
    expect(seatThresholdRefusal(roster, { seats: SEATS.length }, seatAndThreshold(EVERY_RIGHT, 4))).toBeNull();
  });
});

describe('a removal or reseat of a seat whose rights this device cannot read', () => {
  const V = 'dd'.repeat(32) as Hex;
  const [A, X, B] = ['a1', 'a2', 'a3'] as const;
  const onV = invitedSeatRightsOf({ role: 'approver', vaults: [V] }, scopeOfRole('approver', [V]));
  const onWide = invitedSeatRightsOf({ role: 'approver', vaults: [WIDE] }, scopeOfRole('approver', [WIDE]));
  const atBar = (bar: number) => ({
    seats: [A, X, B],
    approvals: 1,
    vaultThresholds: [{ vault: V, threshold: bar }],
    adoptedVaults: [V]
  });
  const bounds = { seats: [A, X, B], approvals: 1, policyBar: null };
  const known = { seat: A, retired: null, rights: EVERY_RIGHT };
  const wide = { seat: B, retired: null, rights: onWide };

  it('is refused when a vault could end short of its bar, as when its rights are read', () => {
    const unread = approversFrom({ held: atBar(2), companyWide: WIDE, rights: rightsBelievedIn([known, wide]) });
    /* RED WHEN: the seat a vault may need is removed or reseated because the device counted it on no vault. */
    expect(removalRefusal(unread, bounds, X, 0)).toEqual(
      expect.stringMatching(/its runs need 2 approvals and 1 signer could give them/u)
    );
    expect(vaultsLeftShort(unread, { kind: 'reseat', from: X, to: 'a4' as Hex, rights: onWide })).toEqual([
      { vault: V, approvers: 1, needs: 2 }
    ]);
    const read = rightsBelievedIn([known, wide, { seat: X, retired: null, rights: onV }]);
    expect(removalRefusal(approversFrom({ held: atBar(2), companyWide: WIDE, rights: read }), bounds, X, 0)).toEqual(
      expect.stringMatching(/its runs need 2 approvals and 1 signer could give them/u)
    );
  });

  it('passes when every vault keeps its bar without it, and judges the other seats as before', () => {
    const unread = approversFrom({ held: atBar(1), companyWide: WIDE, rights: rightsBelievedIn([known, wide]) });
    /* RED WHEN: a seat whose rights are unread can never be removed, though no vault is left short. */
    expect(removalRefusal(unread, bounds, X, 0)).toBeNull();
    /* RED WHEN: a seat whose rights are read is counted as approving every vault when it leaves. */
    const short = approversFrom({ held: atBar(2), companyWide: WIDE, rights: rightsBelievedIn([known, wide]) });
    expect(removalRefusal(short, bounds, B, 0)).toBeNull();
    expect(removalRefusal(unread, bounds, A, 0)).toEqual(
      expect.stringMatching(/its runs need 1 approval and 0 signers could give them/u)
    );
  });
});
