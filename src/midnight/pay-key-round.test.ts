/** The pay-record key's proposal is the same on every device, and a signer's sealed copy is read under keys only they work out. */
import { CompactError } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../../contracts/managed/contract/index.js';
import { payKeyCommitmentOf, payKeyPayloadOf } from './pay-key-commitment.js';
import {
  payKeyCommitmentIn,
  type PayKeyPure,
  payKeyRoundOf,
  payKeyStandingOf,
  sealedPayKeyIn
} from './pay-key-round.js';

const P: PayKeyPure = pureCircuits;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const KEY = '9a'.repeat(32);
const ADDRESS = 'c0'.repeat(32);
const SK = '1c'.repeat(32);

/** A roles map as the account's ledger serves one. */
const rolesOf = (entries: [Uint8Array, Uint8Array][]) => {
  const m = new Map(entries.map(([k, v]) => [hex(k), v]));
  return { member: (k: Uint8Array) => m.has(hex(k)), lookup: (k: Uint8Array) => m.get(hex(k))! };
};

describe("the pay-record key's proposal", () => {
  it("is made from the key alone, with the account's own functions, and is the same every time", () => {
    const round = payKeyRoundOf(P, KEY);
    /* RED WHEN: the commitment or the payload is made any way but the contract's own. */
    expect(round.commitment).toBe(payKeyCommitmentOf(KEY));
    expect(round.payload).toBe(payKeyPayloadOf(round.commitment));
    expect(round.proposal).toBe(
      hex(P.proposalIdOf(Buffer.from(round.payload, 'hex'), P.noVault(), Buffer.from(round.salt, 'hex')))
    );
    /* RED WHEN: the salt is drawn afresh, so a device that stopped half way, or another device, raises a second proposal. */
    expect(payKeyRoundOf(P, KEY)).toEqual(round);
    /* RED WHEN: the salt does not follow from the key, so two keys share a proposal's salt. */
    expect(payKeyRoundOf(P, '9b'.repeat(32)).salt).not.toBe(round.salt);
    expect(() => payKeyRoundOf(P, 'zz')).toThrow(/thirty-two bytes/);
  });
});

/** An account ledger with nothing open, whose roles map is `roles`. */
const ledgerFor = (roles: ReturnType<typeof rolesOf>) => ({
  threshold: 2n,
  signerRoles: roles,
  approvals: { member: () => false },
  openProposals: { member: () => false },
  approvalCounts: { member: () => false, lookup: () => 0n },
  proposalHolds: { member: () => false, lookup: () => ({ needed: 0n, removals: 0n }) }
});

describe("a signer's sealed copy, and the commitment, as the account holds them", () => {
  const parts = [1, 2, 3, 4].map((n) => new Uint8Array(32).fill(n));
  const wrapKeys = (address: string, sk: string) =>
    [0n, 1n, 2n, 3n].map((i) => P.payKeyWrapKeyOf(Buffer.from(address, 'hex'), Buffer.from(sk, 'hex'), i));
  const roles = rolesOf([
    ...wrapKeys(ADDRESS, SK).map((k, i) => [k, parts[i]!] as [Uint8Array, Uint8Array]),
    [P.payKeyCommitmentKey(), Buffer.from(payKeyCommitmentOf(KEY), 'hex')]
  ]);

  it("reads the four entries under the keys the account's address and the signer's secret make, and none for anybody else", () => {
    /* RED WHEN: the entries are looked up under keys made from other bytes than the address's own, or another secret. */
    expect(sealedPayKeyIn(P, roles, ADDRESS, SK)).toEqual(parts.map(hex));
    expect(sealedPayKeyIn(P, roles, ADDRESS.toUpperCase(), SK)).toEqual(parts.map(hex));
    expect(sealedPayKeyIn(P, roles, 'c1'.repeat(32), SK)).toBeNull();
    expect(sealedPayKeyIn(P, roles, ADDRESS, '1d'.repeat(32))).toBeNull();
    expect(payKeyCommitmentIn(P, roles)).toBe(payKeyCommitmentOf(KEY));
    expect(payKeyCommitmentIn(P, rolesOf([]))).toBeNull();
  });

  /* RED WHEN: an address that is not a contract address is read by a rule other than the runtime's own. */
  it('refuses an address the runtime does not read as a contract address, before anything is looked up', () => {
    const looked: string[] = [];
    const watched = { member: (k: Uint8Array) => (looked.push(hex(k)), false), lookup: () => new Uint8Array(32) };
    for (const address of ['c0'.repeat(31), `0x${ADDRESS}`]) {
      expect(() => sealedPayKeyIn(P, watched, address, SK)).toThrow(CompactError);
      expect(() => sealedPayKeyIn(P, watched, address, SK)).toThrow(/is not a contract address/);
      expect(() => payKeyStandingOf(P, { address, account: ledgerFor(rolesOf([])), key: KEY, secretKey: SK })).toThrow(
        /is not a contract address/
      );
    }
    expect(looked).toEqual([]);
  });

  it('where it stands: committed to this key or another, sealed or not, and the proposal open at its approvals', () => {
    const round = payKeyRoundOf(P, KEY);
    const id = Buffer.from(round.proposal, 'hex');
    const marker = (sk: string) => hex(P.approvalNullifierOf(Buffer.from(sk, 'hex'), Buffer.from(ADDRESS, 'hex'), id));
    const ledger = (
      r: ReturnType<typeof rolesOf>,
      open: boolean,
      approvals: bigint,
      approvedBy: readonly string[] = []
    ) => ({
      threshold: 2n,
      signerRoles: r,
      approvals: { member: (m: Uint8Array) => approvedBy.map(marker).includes(hex(m)) },
      openProposals: { member: (k: Uint8Array) => open && hex(k) === hex(id) },
      approvalCounts: { member: (k: Uint8Array) => hex(k) === hex(id), lookup: () => approvals },
      proposalHolds: { member: () => false, lookup: () => ({ needed: 0n, removals: 0n }) }
    });
    const sealed = payKeyStandingOf(P, {
      address: ADDRESS,
      account: ledger(roles, false, 0n),
      key: KEY,
      secretKey: SK
    });
    expect([sealed.committed, sealed.isThisKey, sealed.sealedMine]).toEqual([payKeyCommitmentOf(KEY), true, true]);
    /* RED WHEN: a commitment to another key is read as this one's. */
    const other = payKeyStandingOf(P, {
      address: ADDRESS,
      account: ledger(roles, false, 0n),
      key: '9b'.repeat(32),
      secretKey: SK
    });
    expect(other.isThisKey).toBe(false);
    /* RED WHEN: the proposal's approvals or the bar it needs are read from anything but the account's own ledger. */
    const open = payKeyStandingOf(P, {
      address: ADDRESS,
      account: ledger(rolesOf([]), true, 1n),
      key: KEY,
      secretKey: SK
    });
    expect([open.committed, open.sealedMine, open.round.open, open.round.approvals, open.round.needed]).toEqual([
      null,
      false,
      true,
      1,
      2
    ]);
    /* RED WHEN: the asking seat's approval is read with anything but the account's own marker for this seat, this account and this proposal. */
    expect(
      payKeyStandingOf(P, { address: ADDRESS, account: ledger(rolesOf([]), true, 1n, [SK]), key: KEY, secretKey: SK })
        .round.approvedHere
    ).toBe(true);
    expect(open.round.approvedHere).toBe(false);
    expect(
      payKeyStandingOf(P, {
        address: ADDRESS,
        account: ledger(rolesOf([]), true, 1n, ['9c'.repeat(32)]),
        key: KEY,
        secretKey: SK
      }).round.approvedHere
    ).toBe(false);
  });
});
