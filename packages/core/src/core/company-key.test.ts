import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { payKeyCommitmentOf } from '../midnight/pay-key-commitment.js';
import {
  companyKeyOfPayKey,
  type CompanyKeys,
  epochInForce,
  keyCheckOf,
  keyInForce,
  keyOf,
  keysHeld,
  openedWithAnyKey,
  payKeysHeld,
  payoutSeedOfPayKey,
  sealingWith
} from './company-key.js';
import { fromHex, type Hex, HEX64, newSymmetricKey, toHex, utf8 } from './crypto.js';
import { sealGovernanceProposal, seatStillProposedFor } from './proposal-filing.js';
import type { SealedProposal } from './types.js';

const CO = 'acc_key';

describe('A COMPANY KEY: NAMED BY ITS CHECK', () => {
  it('a key check changes with the company, the epoch and the key, and is the same for the same three', () => {
    const key = newSymmetricKey();
    const check = keyCheckOf(CO, 1, key);
    expect(check).toMatch(HEX64);
    expect(keyCheckOf(CO, 1, key.toUpperCase() as Hex)).toBe(check);
    /* RED WHEN: a key check leaves out the company, so one company's check matches another's. */
    expect(keyCheckOf('acc_other', 1, key)).not.toBe(check);
    /* RED WHEN: a key check leaves out the epoch, so an old key passes for the new one. */
    expect(keyCheckOf(CO, 2, key)).not.toBe(check);
    /* RED WHEN: a key check leaves out the key, so any key passes for the one the directory names. */
    expect(keyCheckOf(CO, 1, newSymmetricKey())).not.toBe(check);
    expect(() => keyCheckOf(CO, -1, key)).toThrow(/epoch/u);
    expect(() => keyCheckOf(CO, 1, 'ab' as Hex)).toThrow(/32-byte key/u);
  });
});

describe("THE COMPANY'S KEYS AS A READER OR SEALER IS GIVEN THEM", () => {
  const k0 = newSymmetricKey();
  const k1 = newSymmetricKey();
  const PAY_KEY = '5e'.repeat(32) as Hex;
  const keys: CompanyKeys = {
    epoch: 1,
    key: k1,
    newest: 1,
    payKeys: new Map([[payKeyCommitmentOf(PAY_KEY), PAY_KEY]]),
    keyAt: (e) => {
      if (e === 0) return k0;
      if (e === 1) return k1;
      throw new Error(`no key at epoch ${e}`);
    },
    sealing: () => ({ key: k1, epoch: 1 })
  };

  it("opens each record under its own epoch's key, seals under the key in force, and tries every key held, newest first", () => {
    /* RED WHEN: a record is opened under the key in force rather than the key of the epoch it names. */
    expect([keyOf(keys, 0), keyOf(keys, 1), keyOf(keys, undefined)]).toEqual([k0, k1, k0]);
    /* RED WHEN: a new record is sealed under a key a removed signer holds. */
    expect(sealingWith(keys, 0)).toEqual({ key: k1, epoch: 1 });
    expect(keysHeld(keys)).toEqual([k1, k0]);
    expect(keyInForce(keys)).toBe(k1);
    /* RED WHEN: a pay key the company's changes of its key reached is not offered to a run's rebuild. */
    expect(payKeysHeld(keys)).toEqual(['5e'.repeat(32)]);
    /* RED WHEN: a record naming no epoch is tried with only one key, or the oldest first. */
    expect(
      openedWithAnyKey(keys, (k) => {
        if (k !== k0) throw new Error('not this one');
        return 'opened';
      })
    ).toBe('opened');
    /* A spending policy's label: the epoch in force, never the pause. */
    expect(
      epochInForce(
        {
          ...keys,
          sealing: () => {
            throw new Error('paused');
          }
        },
        0
      )
    ).toBe(1);
  });

  it('takes a bare key as the one key of a company never changed', () => {
    /* RED WHEN: a bare key is not used for every record whatever its epoch, or seals at another epoch than its caller names. */
    expect([keyOf(k0, 3), keyInForce(k0), keysHeld(k0)]).toEqual([k0, k0, [k0]]);
    expect(sealingWith(k0, 0)).toEqual({ key: k0, epoch: 0 });
    expect(payKeysHeld(k0)).toEqual([]);
  });

  it("finds a proposal to add a seat sealed after the change of the key only under that change's key", () => {
    const add = (key: Hex, keyEpoch: number): SealedProposal => ({
      id: `p${keyEpoch}`,
      accountId: 'acc_k',
      status: 'open',
      createdAt: '',
      digest: '00'.repeat(32) as Hex,
      chainId: 'c1'.repeat(32) as Hex,
      approvalCount: 0,
      keyEpoch,
      sealed: sealGovernanceProposal({
        accountId: 'acc_k',
        viewingKey: key,
        kind: 'add-signer',
        summary: 'Seat Dee',
        noVault: '00'.repeat(32) as Hex,
        body: { signerId: 'sgn_dee', invite: { address: 'ad'.repeat(32), scope: '5c'.repeat(32) } },
        change: { asset: '00', amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: '11'.repeat(32) as Hex },
        proposedBy: 'ada'
      })
    });
    /* RED WHEN: a proposal to add a seat sealed after the change is opened under the founding key, so it names no seat. */
    expect(seatStillProposedFor([add(k1, 1)], 'acc_k', keys, 'sgn_dee', ['c1'.repeat(32)])).toBe(true);
    expect(seatStillProposedFor([add(k0, 0)], 'acc_k', keys, 'sgn_dee', ['c1'.repeat(32)])).toBe(true);
    /* The signer who left, holding only the founding key, reads none sealed after the change. */
    expect(seatStillProposedFor([add(k1, 1)], 'acc_k', k0, 'sgn_dee', ['c1'.repeat(32)])).toBe(false);
  });
});

describe("what an epoch's pay key derives", () => {
  const key = newSymmetricKey();
  const expected = (what: string) =>
    toHex(hkdf(sha256, fromHex(key), utf8('confidential-accounts/pay-key-derived/v1'), utf8(what), 32));

  it('derives the company key and the payout seed apart, each under its own tag', () => {
    /* RED WHEN: either derivation drops its domain tag or its name (broken: both named 'company-key'). */
    expect(companyKeyOfPayKey(key)).toBe(expected('company-key'));
    expect(payoutSeedOfPayKey(key)).toBe(expected('payout-seed'));
    expect(companyKeyOfPayKey(key)).not.toBe(payoutSeedOfPayKey(key));
  });
});
