import { readFileSync } from 'node:fs';

import * as L from '@midnightntwrk/ledger-v9';
import { committeeUpdateOf } from 'midnight-identity/profile/committee-sign';
import { CommitteeChain } from 'vaults-contracts/test/a-chain-holding-contracts-under-a-committee';
import { ACCOUNT_KEYS, keysOnDisk, provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { buildCommitteeChange, signaturesThatCount } from 'vaults-core/midnight/company-authority.js';
import {
  authorityFromContractState,
  type AuthorityRead,
  authorityShapeOf,
  authorityValueRefusals,
  checkEndState,
  compareAuthority,
  compareVerifierKeys,
  intendedAuthorityValue,
  operationsFromContractState,
  planAuthorityReplacement,
  readContractAuthority,
  requireBuildableAuthority,
  verifierKeyRefusals
} from 'vaults-core/midnight/ledger.js';
import {
  type MaintenanceAuthorityChoice,
  operationVersionOfKeyFile,
  requireMaintenanceAuthority,
  type TaggedKey
} from 'vaults-core/midnight/partial-contract.js';
import { describe, expect, it } from 'vitest';

/* A contract's maintenance authority: read back off the chain, compared with the one chosen on disk, refused when malformed,
 * and planned into a change, none of it through a harness. */

/* Public constants, not generated keys: the verifying keys of the signing values 1, 2 and 3, the secp256k1 generator and its
 * first two multiples, so nothing is generated or deployed each run and no value here is worth anything. */
const authKey = (value: string): TaggedKey => ({ tag: 'schnorr', value });
const AUTH_KEY_1 = authKey('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
const AUTH_KEY_2 = authKey('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5');
const AUTH_KEY_3 = authKey('f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9');
/** A verifying key a deployed account carries on a public chain. */
const LIVE_ACCOUNT_KEY = authKey('50101e92e4679df5c9ddac69c5acb491d24ee42467e972d97ff99960a94ae8b1');
const strict = { emptyCommitteeIsDeliberate: false };

const stateWith = (committee: unknown[], threshold: number, counter: unknown = 0n) => ({
  data: {},
  maintenanceAuthority: { committee, threshold, counter }
});
const readOf = (committee: TaggedKey[], threshold: number, counter: bigint, address = 'addr'): AuthorityRead => ({
  state: 'read',
  address,
  authority: {
    committee,
    threshold,
    counter,
    shape: authorityShapeOf(committee, threshold),
    hasDuplicateMembers: false
  }
});

/* The refusals of `requireMaintenanceAuthority`, pinned at the account's validator, the one place a committee is a real answer.
 * Taken there because `open` deploys nothing on a chain, so the account door never reaches it. */
describe("a committee the SDK could never sign with is refused at the account's validator", () => {
  const KEY = { tag: 'schnorr', value: 'ff'.repeat(32) } as const;

  it('refuses an EMPTY committee by name, rather than deploying an unmaintainable contract quietly', () => {
    /* Saying no maintenance, ever has to be said, and `[]` is not saying it. */
    expect(() => requireMaintenanceAuthority({ kind: 'committee', committee: [], threshold: 1 })).toThrow(
      /needs at least one verifying key/
    );
  });

  it("refuses a threshold ABOVE the committee size, which is unmaintainable wearing a committee's clothes", () => {
    expect(() => requireMaintenanceAuthority({ kind: 'committee', committee: [KEY], threshold: 2 })).toThrow(
      /cannot have threshold/
    );
  });

  it('refuses a threshold BELOW one, which is the same refusal reached from the other side', () => {
    /* The guard has three clauses (non-integer, below one, above the size); a case for only the upper bound would stay green
     * if the lower one were dropped. */
    expect(() => requireMaintenanceAuthority({ kind: 'committee', committee: [KEY], threshold: 0 })).toThrow(
      /cannot have threshold/
    );
  });

  /* The positive control: without it the three refusals above pass on a validator that refuses every committee. */
  it('and a well-formed committee is accepted, unchanged', () => {
    const choice = { kind: 'committee' as const, committee: [KEY], threshold: 1 };
    expect(requireMaintenanceAuthority(choice)).toEqual(choice);
  });
});

describe("reading a deployed contract's maintenance authority back off the chain", () => {
  it('reads the committee, the threshold and the counter off a queried contract state', async () => {
    const r = await readContractAuthority(async () => stateWith([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 2, 4n), 'addr');
    expect(r.state).toBe('read');
    if (r.state !== 'read') return;
    expect(r.authority.committee).toEqual([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3]);
    expect(r.authority.threshold).toBe(2);
    expect(r.authority.counter).toBe(4n);
    expect(r.authority.shape).toBe('committee');
  });

  it('reads a committee the same way it reads one key, because it consults no signing key', async () => {
    /* A committee switches the SDK's maintenance interface off for that contract; this read is a ledger property and
     * touches no key, so the two cost the same. */
    const one = await readContractAuthority(async () => stateWith([AUTH_KEY_1], 1), 'a');
    const many = await readContractAuthority(async () => stateWith([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 3), 'b');
    expect(one.state).toBe('read');
    expect(many.state).toBe('read');
    if (one.state !== 'read' || many.state !== 'read') return;
    /* RED WHEN: a `read` carries a garbage authority, or one that silently cut the committee to one key. */
    expect(one.authority.committee).toEqual([AUTH_KEY_1]);
    expect(one.authority.threshold).toBe(1);
    expect(many.authority.committee).toEqual([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3]);
    expect(many.authority.threshold).toBe(3);
    expect(many.authority.shape).toBe('committee');
  });

  it('calls a threshold of zero `anyone` and never `no-one`, at any committee size', () => {
    /* At zero the ledger accepts an update with no signatures, so the most dangerous value must not carry the name of the
     * safest, `no-one`. */
    expect(authorityShapeOf([], 0)).toBe('anyone');
    expect(authorityShapeOf([AUTH_KEY_1], 0)).toBe('anyone');
    expect(authorityShapeOf([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 0)).toBe('anyone');
    expect(authorityShapeOf([], 0)).not.toBe('no-one');
    expect(authorityShapeOf([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 0)).not.toBe('committee');
  });

  it('reports a committee that lists one key more than once, because its threshold is not what it looks like', async () => {
    /* `requireMaintenanceAuthority` checks size and range, not distinctness. */
    const dup = await readContractAuthority(async () => stateWith([AUTH_KEY_1, AUTH_KEY_1, AUTH_KEY_2], 3), 'a');
    const clean = await readContractAuthority(async () => stateWith([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 3), 'b');
    expect(dup.state).toBe('read');
    expect(clean.state).toBe('read');
    if (dup.state !== 'read' || clean.state !== 'read') return;
    expect(dup.authority.hasDuplicateMembers).toBe(true);
    expect(clean.authority.hasDuplicateMembers).toBe(false);
  });

  it('reports the SHAPE of the value and never claims to know which kind was chosen', () => {
    /* A `single-key` authority and a `committee` of that one key at threshold one serialize to the same bytes, so the chain
     * carries no kind. */
    expect(authorityShapeOf([AUTH_KEY_1], 1)).toBe('one-key');
    expect(authorityShapeOf([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 2)).toBe('committee');
    expect(authorityShapeOf([AUTH_KEY_1], 2)).toBe('no-one');
    expect(authorityShapeOf([], 1)).toBe('no-one');
  });

  it('answers `absent` and not `unreachable` when the provider holds no state', async () => {
    expect((await readContractAuthority(async () => null, 'addr')).state).toBe('absent');
  });

  it('answers `unreachable` and not `absent` when the provider throws', async () => {
    /* An unreachable chain is not an empty one. */
    const r = await readContractAuthority(async () => {
      throw new Error('ECONNREFUSED');
    }, 'addr');
    expect(r.state).toBe('unreachable');
    if (r.state !== 'unreachable') return;
    expect(r.why).toContain('ECONNREFUSED');
  });

  it('refuses state whose authority field is missing or the wrong shape rather than guessing', async () => {
    expect((await readContractAuthority(async () => ({ data: {} }), 'a')).state).toBe('unreadable');
    /* A `counter` that arrives as a number is a changed runtime, not a readable authority. */
    const wrong = await readContractAuthority(async () => stateWith([AUTH_KEY_1], 1, 0), 'a');
    expect(wrong.state).toBe('unreadable');
    if (wrong.state !== 'unreadable') return;
    expect(wrong.why).toContain('counter');
  });

  it('reads the shape a deployed account contract answered with', () => {
    const a = authorityFromContractState(stateWith([LIVE_ACCOUNT_KEY], 1, 0n));
    expect('why' in a).toBe(false);
    if ('why' in a) return;
    expect(a.committee).toEqual([LIVE_ACCOUNT_KEY]);
    expect(a.threshold).toBe(1);
    expect(a.shape).toBe('one-key');
  });

  it("reads every committee key in lower case, whatever case the chain's state carries it in", () => {
    /* RED WHEN: the authority is read by anything but `authorityIn`, so a key's digits are kept as the state wrote them. */
    const a = authorityFromContractState(stateWith([authKey(LIVE_ACCOUNT_KEY.value.toUpperCase())], 1, 0n));
    expect('why' in a).toBe(false);
    if ('why' in a) return;
    expect(a.committee).toEqual([LIVE_ACCOUNT_KEY]);
  });

  it.each([
    ['a committee key that is not hex digits', [authKey('not-a-key')], 1, 0n],
    ['a committee key written with a 0x prefix', [authKey('0x' + LIVE_ACCOUNT_KEY.value)], 1, 0n],
    ['a threshold below zero', [LIVE_ACCOUNT_KEY], -1, 0n],
    ['a threshold too large to be a whole number the chain could hold', [LIVE_ACCOUNT_KEY], 2 ** 60, 0n],
    ['a counter below zero', [LIVE_ACCOUNT_KEY], 1, -1n]
  ])('refuses %s instead of reading it as an authority', async (_name, committee, threshold, counter) => {
    /* RED WHEN: the authority is read by anything but `authorityIn`, so a key, a threshold or a counter it refuses is accepted. */
    expect('why' in authorityFromContractState(stateWith(committee, threshold, counter))).toBe(true);
    expect((await readContractAuthority(async () => stateWith(committee, threshold, counter), 'a')).state).toBe(
      'unreadable'
    );
  });

  it('still counts a key listed twice when only the case of its kind differs', () => {
    /* RED WHEN: the duplicate check stops folding the kind of key, so a committee listing one key twice reads as two members. */
    const a = authorityFromContractState(
      stateWith([{ tag: 'Schnorr', value: LIVE_ACCOUNT_KEY.value }, LIVE_ACCOUNT_KEY], 2, 0n)
    );
    expect('why' in a).toBe(false);
    if ('why' in a) return;
    expect(a.hasDuplicateMembers).toBe(true);
  });

  it('keeps two members with the same digits and a different kind of key apart', () => {
    /* RED WHEN: the duplicate check ignores the kind of key, so two kinds of key sharing digits read as one member listed twice. */
    const a = authorityFromContractState(
      stateWith(
        [
          { tag: 'schnorr', value: LIVE_ACCOUNT_KEY.value },
          { tag: 'other', value: LIVE_ACCOUNT_KEY.value }
        ],
        2,
        0n
      )
    );
    expect('why' in a).toBe(false);
    if ('why' in a) return;
    expect(a.hasDuplicateMembers).toBe(false);
  });
});

describe('comparing the chain against the maintenance authority chosen on disk', () => {
  /* A placeholder: the address is only copied onto the result, never compared, and a literal one goes stale on a redeploy. */
  const PLACEHOLDER_ACCOUNT_ADDRESS = 'an-account-address-that-is-not-a-real-one';
  /* A placeholder signing key: a real one would let its holder swap a verifier key, and this file is public. */
  const PLACEHOLDER_SIGNING_KEY = authKey('a-signing-key-that-is-not-a-real-one');

  /** The runtime's derivation, stubbed. */
  const derive = (signingKey: TaggedKey) =>
    signingKey.value === PLACEHOLDER_SIGNING_KEY.value ? LIVE_ACCOUNT_KEY : authKey(`vk-of-${signingKey.value}`);

  it('says AGREE when the chain carries the key the single-key file on disk derives to', () => {
    const intended = intendedAuthorityValue(
      { kind: 'single-key', signingKey: PLACEHOLDER_SIGNING_KEY, temporary: { fixedBy: 'a later replacement' } },
      derive
    );
    const r = compareAuthority(readOf([LIVE_ACCOUNT_KEY], 1, 0n, PLACEHOLDER_ACCOUNT_ADDRESS), intended);
    expect(r.verdict).toBe('agree');
  });

  it('says AGREE when only the replay counter differs, because the end state is what is compared', () => {
    /* A settled contract whose counter has moved is settled. */
    const r = compareAuthority(readOf([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 2, 9n), {
      committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3],
      threshold: 2
    });
    expect(r.verdict).toBe('agree');
  });

  it('says DISAGREE when the chain carries a different key set at the same threshold', () => {
    const r = compareAuthority(readOf([AUTH_KEY_1, AUTH_KEY_2], 2, 0n), {
      committee: [AUTH_KEY_1, AUTH_KEY_3],
      threshold: 2
    });
    expect(r.verdict).toBe('disagree');
  });

  it('says DISAGREE when the chain still carries one key and a committee was intended', () => {
    /* The half-applied change: the account took the update and a vault did not, or the reverse. */
    const r = compareAuthority(readOf([AUTH_KEY_1], 1, 0n), {
      committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3],
      threshold: 2
    });
    expect(r.verdict).toBe('disagree');
  });

  it('says DISAGREE and names the reason when the members match but the order does not', () => {
    /* The same keys in another order serialize differently, so the value differs while the signers do not; saying so
     * keeps a real update from being spent on an equivalent value. */
    const r = compareAuthority(readOf([AUTH_KEY_3, AUTH_KEY_2, AUTH_KEY_1], 2, 0n), {
      committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3],
      threshold: 2
    });
    expect(r.verdict).toBe('disagree');
    expect(r.why).toContain('SAME MEMBERS, DIFFERENT ORDER');
  });

  it('says UNKNOWN and never DISAGREE when the chain could not be asked', () => {
    /* `The ledger cannot answer` is not `the answer is no`: `disagree` would send a caller to re-sign against a chain it
     * never read. */
    const r = compareAuthority(
      { state: 'unreachable', address: 'addr', why: 'the indexer did not answer' },
      { committee: [AUTH_KEY_1], threshold: 1 }
    );
    expect(r.verdict).toBe('unknown');
    expect(r.verdict).not.toBe('disagree');
  });

  it('says UNKNOWN and not DISAGREE when the provider holds no state for the address', () => {
    /* `queryContractState` answers `null` for no contract and for an indexer that has not caught up alike, so a definite
     * negative would come from an ambiguous answer. */
    const r = compareAuthority(
      { state: 'absent', address: 'addr', why: 'no contract state at this address' },
      { committee: [AUTH_KEY_1], threshold: 1 }
    );
    expect(r.verdict).toBe('unknown');
  });

  it('REFUSES to compare a chosen threshold of zero rather than agreeing about it', () => {
    /* A comparator that agrees about a zero, which anybody in the world may satisfy, is worse than one that refuses. */
    expect(() =>
      intendedAuthorityValue({ kind: 'committee', committee: [AUTH_KEY_1, AUTH_KEY_2], threshold: 0 }, derive)
    ).toThrow(/threshold below one|NO SIGNATURES AT ALL/);
  });

  it('projects all three choices to the on-chain value each one installs', () => {
    /* RED WHEN: the mapping changes: a committee installs as given, a single key as a committee of its verifying key at
     * threshold one, the unmaintainable choice as an empty committee at threshold one. */
    const chosen = (choice: MaintenanceAuthorityChoice) => intendedAuthorityValue(choice, derive);
    expect(chosen({ kind: 'unmaintainable' })).toEqual({ committee: [], threshold: 1 });
    expect(chosen({ kind: 'committee', committee: [AUTH_KEY_1, AUTH_KEY_2], threshold: 2 })).toEqual({
      committee: [AUTH_KEY_1, AUTH_KEY_2],
      threshold: 2
    });
    expect(chosen({ kind: 'single-key', signingKey: PLACEHOLDER_SIGNING_KEY, temporary: { fixedBy: 'x' } })).toEqual({
      committee: [LIVE_ACCOUNT_KEY],
      threshold: 1
    });
  });
});

describe('what a maintenance authority may not be, refused before anything is built', () => {
  it('refuses a threshold of zero and calls it WORLD-WRITABLE, never unmaintainable', () => {
    /* The state must not be named with the word for its opposite: an update with no signatures is well formed against it. */
    const r = authorityValueRefusals([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 0, strict);
    expect(r.map((x) => x.code)).toContain('threshold-below-one');
    expect(r.find((x) => x.code === 'threshold-below-one')!.why).toMatch(
      /at zero anybody could change the contract's rules with no signature at all/
    );
    expect(authorityValueRefusals([AUTH_KEY_1], -1, strict).map((x) => x.code)).toContain('threshold-below-one');
    expect(authorityValueRefusals([AUTH_KEY_1, AUTH_KEY_2], 1.5, strict).map((x) => x.code)).toContain(
      'threshold-below-one'
    );
  });

  it('refuses a threshold above the committee size, and a REMOVAL reaches it without touching the threshold', () => {
    /* There is no instruction that removes a member: removing four of seven at threshold five arrives as three at five,
     * so the check is on the pair. */
    expect(authorityValueRefusals([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 5, strict).map((x) => x.code)).toContain(
      'threshold-above-committee'
    );
    expect(authorityValueRefusals([AUTH_KEY_1], 2, strict).map((x) => x.code)).toContain('threshold-above-committee');
    expect(authorityValueRefusals([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 3, strict)).toEqual([]);
  });

  it('refuses a committee that lists one key more than once, and says the threshold is not what it looks like', () => {
    /* `requireMaintenanceAuthority` checks size and range, not distinctness. */
    const r = authorityValueRefusals([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_1], 3, strict);
    expect(r.map((x) => x.code)).toContain('repeated-committee-member');
    expect(r.find((x) => x.code === 'repeated-committee-member')!.why).toMatch(/keys 1 and 3 are the same key/);
    /* A committee is compared case-insensitively, so a duplicate that differs only in case is a duplicate. */
    expect(
      authorityValueRefusals([AUTH_KEY_1, { tag: 'SCHNORR', value: AUTH_KEY_1.value.toUpperCase() }], 2, strict).map(
        (x) => x.code
      )
    ).toContain('repeated-committee-member');
  });

  it('refuses an emptied committee unless emptying it is a NAMED choice', () => {
    /* A committee emptied by removal equals the deliberate `unmaintainable` choice, so only a named choice may produce it. */
    expect(authorityValueRefusals([], 1, strict).map((x) => x.code)).toContain('committee-emptied');
    expect(authorityValueRefusals([], 1, { emptyCommitteeIsDeliberate: true })).toEqual([]);
  });

  it('refuses a malformed committee key rather than seating one nobody can sign for', () => {
    expect(authorityValueRefusals([AUTH_KEY_1, { tag: 'schnorr', value: '' }], 2, strict).map((x) => x.code)).toContain(
      'malformed-committee-key'
    );
    expect(
      authorityValueRefusals([AUTH_KEY_1, { tag: '  ', value: AUTH_KEY_2.value }], 2, strict).map((x) => x.code)
    ).toContain('malformed-committee-key');
  });

  it('requireBuildableAuthority throws with EVERY reason, not the first one', () => {
    /* A caller that fixes one refusal should not meet the next on the next round trip. */
    let message = '';
    try {
      requireBuildableAuthority([AUTH_KEY_1, AUTH_KEY_1], 0, strict);
    } catch (e) {
      message = String(e);
    }
    expect(message).toMatch(/threshold-below-one/);
    expect(message).toMatch(/repeated-committee-member/);
    expect(requireBuildableAuthority([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 2, strict)).toEqual({
      committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3],
      threshold: 2
    });
  });
});

describe("planning one contract's authority change, where UNKNOWN refuses", () => {
  it('the deliberate unmaintainable state is buildable and the 2-of-1 accident is not', () => {
    /* The chosen unmaintainable authority `([], 1)` is itself over its threshold, and the accident this refusal exists for is
     * the same pair of numbers: only the named flag separates them. */
    expect(authorityValueRefusals([], 1, { emptyCommitteeIsDeliberate: true })).toEqual([]);
    expect(authorityValueRefusals([AUTH_KEY_1], 2, { emptyCommitteeIsDeliberate: true }).map((x) => x.code)).toContain(
      'threshold-above-committee'
    );
  });

  it('REFUSES when the chain could not be asked, and never calls that a disagreement', () => {
    /* Reading `could not be asked` as `build it again` would re-sign against a chain never read and spend a real update on a
     * contract that may already be correct. */
    const intended = { committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], threshold: 2 };
    for (const read of [
      { state: 'unreachable' as const, address: 'a', why: 'the indexer did not answer' },
      { state: 'absent' as const, address: 'a', why: 'nothing is deployed there' },
      { state: 'unreadable' as const, address: 'a', why: 'no maintenanceAuthority field' }
    ]) {
      const p = planAuthorityReplacement(read, intended, strict);
      expect(p.action).toBe('refuse');
      expect(p.why).toMatch(/NOTHING MAY BE BUILT/);
      expect(p.action === 'refuse' && p.comparison?.verdict).toBe('unknown');
    }
  });

  it('says SETTLED and builds nothing when the chain already carries the end state', () => {
    /* A byte-identical resubmission hits `ReplayCounterMismatch`, which carries only the address and cannot say whose update
     * landed, so re-running a settled change does nothing. */
    const p = planAuthorityReplacement(
      readOf([AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], 2, 7n),
      { committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], threshold: 2 },
      strict
    );
    expect(p.action).toBe('settled');
    expect(p.why).toMatch(/no-op/);
  });

  it('builds against the counter JUST READ and expects exactly one more', () => {
    /* The counter is inside the signed data, so every signature collected against an older one is dead; the expected counter
     * is derived here, never taken from a caller. */
    const p = planAuthorityReplacement(
      readOf([AUTH_KEY_1], 1, 4n),
      { committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], threshold: 2 },
      strict
    );
    expect(p.action).toBe('build');
    if (p.action !== 'build') throw new Error('unreachable');
    expect(p.updateCounter).toBe(4n);
    expect(p.expectedCounter).toBe(5n);
    expect(p.intended).toEqual({ committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_3], threshold: 2 });
  });

  it('refuses an unbuildable intended value without asking the chain for a verdict on it', () => {
    /* The refusals run before the comparison, so a `0` typed into a choice never reaches a comparison that would agree about it. */
    const p = planAuthorityReplacement(readOf([AUTH_KEY_1], 0, 0n), { committee: [AUTH_KEY_1], threshold: 0 }, strict);
    expect(p.action).toBe('refuse');
    expect(p.action === 'refuse' && p.comparison).toBeUndefined();
    expect(p.action === 'refuse' && p.refusals.map((r) => r.code)).toContain('threshold-below-one');
  });
});

describe('the end-state record, and the counter that says something else happened here', () => {
  const record = {
    address: 'addr',
    label: 'ACCOUNT',
    committee: [AUTH_KEY_1, AUTH_KEY_2],
    threshold: 2,
    builtAgainstCounter: 3n,
    expectedCounter: 4n,
    verifierKeyInserts: [],
    builtAt: 'x'
  };

  it('SETTLED only when the value AND the counter are what the record expected', () => {
    expect(checkEndState(record, readOf([AUTH_KEY_1, AUTH_KEY_2], 2, 4n)).verdict).toBe('settled');
  });

  it('UNEXPLAINED when the value matches and the counter has moved past it', () => {
    /* The counter never rolls back, so it tells `we installed this` from `somebody replaced it, did something else in the same
     * update, and put the same authority back`, as a verifier-key swap would be packaged. */
    const c = checkEndState(record, readOf([AUTH_KEY_1, AUTH_KEY_2], 2, 9n));
    expect(c.verdict).toBe('unexplained');
    expect(c.comparison.verdict).toBe('agree');
    expect(c.why).toMatch(/THE VALUE MATCHES AND THE COUNTER DOES NOT/);
    expect(c.why).toMatch(/verifier keys back/);
  });

  it('NOT-YET when the value differs, and UNKNOWN when the chain could not be asked', () => {
    expect(checkEndState(record, readOf([AUTH_KEY_1], 1, 4n)).verdict).toBe('not-yet');
    expect(
      checkEndState(record, { state: 'unreachable', address: 'addr', why: 'the indexer did not answer' }).verdict
    ).toBe('unknown');
  });

  it('carries no field a signing key fits, checked rather than promised', () => {
    /* A record is a plaintext home for whatever is put in it and is read by a second device; its keys are verifying keys. */
    const keys = Object.keys(record);
    expect(keys.some((k) => /signing|secret|private|seed/i.test(k))).toBe(false);
  });
});

/* Measured against the ledger build the node pins, in memory: a blank ledger, a deployed contract, and `wellFormed` with
 * proofs off and signatures checked. No value here is secret: the signing keys are the integers 1, 2 and 3. */
describe('what ledger 9 actually accepts, measured', () => {
  const NET = 'undeployed';
  const be = (n: number) => {
    const b = new Uint8Array(32);
    b[31] = n;
    return b;
  };
  const sk = (n: number) => L.signingKeyFromBip340(be(n));
  const vk = (n: number) => L.signatureVerifyingKey(sk(n));
  const ttl = () => new Date(Date.now() + 1_800_000);
  const maintenance = (update: L.MaintenanceUpdate) =>
    L.Transaction.fromParts(NET, undefined, undefined, L.Intent.new(ttl()).addMaintenanceUpdate(update));
  const replacing = (
    address: string,
    committee: L.SignatureVerifyingKey[],
    threshold: number,
    counter: bigint,
    at: bigint
  ) =>
    new L.MaintenanceUpdate(
      address,
      [new L.ReplaceAuthority(new L.ContractMaintenanceAuthority(committee, threshold, counter))],
      at
    );

  it('builds a committee update the chain accepts, signed by the OLD committee at the OLD threshold', async () => {
    /* A 2-of-3 being replaced is signed by two of the old three: the ledger counts against the current committee and threshold.
     * RED WHEN: `buildCommitteeChange` counts against the threshold being installed. */
    const chain = new CommitteeChain(NET);
    const now = [vk(1), vk(2), vk(3)];
    const address = chain.deploy(now, 2);
    const read = readOf(now, 2, 0n, address);
    const to = { committee: [vk(1)], threshold: 1 };
    const update = committeeUpdateOf(L, { address, counter: 0n, to });
    expect(chain.wellFormedness(maintenance(update))).toMatch(/does not meet required threshold \(0\/2/);
    const one = update.addSignature(0n, L.signData(sk(1), update.dataToSign));
    expect(chain.wellFormedness(maintenance(one))).toMatch(/does not meet required threshold \(1\/2/);
    expect(chain.wellFormedness(maintenance(one.addSignature(2n, L.signData(sk(3), update.dataToSign))))).toBe(
      'WELL-FORMED'
    );
    const counted = (signatures: { index: number; signature: L.Signature }[]) =>
      buildCommitteeChange(L, { read, to, signatures, network: NET, ttl: ttl(), label: 'ACCOUNT' });
    expect(counted([{ index: 0, signature: L.signData(sk(1), update.dataToSign) }])).toMatchObject({
      have: 1,
      required: 2,
      unproven: null
    });
    const both = counted([
      { index: 2, signature: L.signData(sk(3), update.dataToSign) },
      { index: 0, signature: L.signData(sk(1), update.dataToSign) }
    ]);
    expect(both).toMatchObject({ have: 2, required: 2, indexesSigned: [0, 2] });
    expect(both.unproven).not.toBeNull();
  });

  it('gives the new authority exactly `updateCounter + 1`, which is the only value the chain accepts', () => {
    /* Any other value, `0` included, is refused as `not in normal form`; this goes red if the derivation becomes a caller's. */
    const chain = new CommitteeChain(NET);
    const address = chain.deploy([vk(1)], 1);
    const update = committeeUpdateOf(L, { address, counter: 0n, to: { committee: [vk(1), vk(2)], threshold: 2 } });
    expect(chain.wellFormedness(maintenance(update.addSignature(0n, L.signData(sk(1), update.dataToSign))))).toBe(
      'WELL-FORMED'
    );

    /* The same update with a hand-built authority at the wrong counter shows the value is load-bearing. */
    const wrong = replacing(address, [vk(1), vk(2)], 2, 0n, 0n);
    const signedWrong = wrong.addSignature(0n, L.signData(sk(1), wrong.dataToSign));
    expect(chain.wellFormedness(maintenance(signedWrong))).toMatch(/not in normal form/);
  });

  it('counts nothing at a place outside the committee, nothing twice at one place, and no signature that does not verify', () => {
    /* Each is a refusal the chain makes after the fee: a refused update lands as `partialSuccess`.
     * RED WHEN: `signaturesThatCount` keeps any of the three. */
    const data = new Uint8Array([7, 7, 7]);
    const holders = [vk(1), vk(2)];
    const by0 = L.signData(sk(1), data);
    expect(
      signaturesThatCount(L, data, holders, [
        { index: 5, signature: by0 },
        { index: -1, signature: by0 },
        { index: 1, signature: by0 }
      ])
    ).toEqual([]);
    expect(
      signaturesThatCount(L, data, holders, [
        { index: 0, signature: by0 },
        { index: 0, signature: by0 }
      ])
    ).toEqual([{ index: 0, signature: by0 }]);
  });

  it('a committee holding one key at three seats is NOT satisfied by that one holder: ledger 9.1 counts each signature once', () => {
    /* One signature attached at seats 0, 1 and 2 of `[K,K,K]` at threshold 3 was well formed before 9.1.
     * RED WHEN the ledger accepts one signature at several seats again. */
    const chain = new CommitteeChain(NET);
    const address = chain.deploy([vk(1), vk(1), vk(1)], 3);
    let u = replacing(address, [vk(2)], 1, 1n, 0n);
    const one = L.signData(sk(1), u.dataToSign);
    u = u.addSignature(0n, one).addSignature(1n, one).addSignature(2n, one);
    expect(chain.wellFormedness(maintenance(u))).toMatch(/committee signature used more than once/);
  });

  it('a contract at threshold ZERO accepts an update with NO signatures, measured on ledger 9', () => {
    /* The opposite of unmaintainable: anybody in the world can rewrite that contract's verifier keys for the price of a fee. */
    const chain = new CommitteeChain(NET);
    const address = chain.deploy([vk(1), vk(2), vk(3)], 0);
    const u = replacing(address, [vk(1)], 1, 1n, 0n);
    expect(u.signatures).toHaveLength(0);
    expect(chain.wellFormedness(maintenance(u))).toBe('WELL-FORMED');
  });

  it('the SAME signature index twice is refused, so the bypass is in the committee list and not the signature list', () => {
    /* The ascending-index guard reaches ledger 9; the repeated-key bypass is the same bypass moved to the committee list. */
    const chain = new CommitteeChain(NET);
    const address = chain.deploy([vk(1), vk(2)], 2);
    const base = replacing(address, [vk(1)], 1, 1n, 0n);
    const sig = L.signData(sk(1), base.dataToSign);
    /* Ledger 9.1 refuses it as a signature counted twice, before its normal-form check would. */
    expect(chain.wellFormedness(maintenance(base.addSignature(0n, sig).addSignature(0n, sig)))).toMatch(
      /committee signature used more than once|not in normal form/
    );
  });

  it('well-formed is NOT `this will land`: a stale counter passes here and fails on chain', () => {
    /* The counter is checked at apply, so a stale update lands as `partialSuccess` with the fee spent: well-formed is no
     * prediction, and a plan reads the counter off the chain just before building. */
    const chain = new CommitteeChain(NET);
    const address = chain.deploy([vk(1)], 1);
    const stale = replacing(address, [vk(2)], 1, 2n, 1n);
    expect(chain.wellFormedness(maintenance(stale.addSignature(0n, L.signData(sk(1), stale.dataToSign))))).toBe(
      'WELL-FORMED'
    );
  });
});

/* These assertions read verifier keys that a build running the proving backend makes, so they are skipped where it has not
 * run and the skip says so; a job in the checks builds the keys and runs them. */
// Read from this file's own location, so a run started elsewhere does not answer "no keys" and skip in silence.
const KEYS = keysOnDisk([ACCOUNT_KEYS]);
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  // Printed only where the runner is attached to a terminal; the block's own name carries the reason otherwise.
  console.log(
    '  NOT CHECKED HERE: the verifier keys a deployed entry point is read back against are not on\n' +
      `  disk as this build compiled them, so the four assertions that compare them did not run: ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  'reading the verifier keys back, which is what a maintenance authority could swap [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    const NET = 'undeployed';
    const ARTEFACT = 'contracts/managed/keys/adopt.verifier';
    const sk = L.signingKeyFromBip340(new Uint8Array(32).fill(1));
    const vk = L.signatureVerifyingKey(sk);

    const load = () => {
      const file = new Uint8Array(readFileSync(ARTEFACT));
      const chain = new CommitteeChain(NET);
      const address = chain.deploy([vk], 1);
      /* Inserted under the version its own header names, as the product inserts it: the runtime refuses any other. */
      const version = operationVersionOfKeyFile(file);
      if (version === null) throw new Error(`${ARTEFACT} carries no verifier-key header the runtime knows`);
      const versioned = new L.ContractOperationVersionedVerifierKey(version, file);
      let u = new L.MaintenanceUpdate(address, [new L.VerifierKeyInsert('adopt', versioned)], 0n);
      u = u.addSignature(0n, L.signData(sk, u.dataToSign));
      const r = chain.attempt(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 1_800_000)).addMaintenanceUpdate(u)
        )
      );
      if (!r.ok) throw new Error(r.error);
      return { file, versioned, address, state: chain.contract(address) };
    };

    it('a real inserted verifier key comes back byte-identical to the FILE, header and all — and NOT as `rawVk`', () => {
      /* The constructor strips the 26-byte `midnight:verifier-key[vN]:` header into `rawVk`, and the chain hands back the FILE:
       * a comparison written against `rawVk` calls a correct contract wrong on every entry point. */
      const { file, versioned, state } = load();
      const onChain = state.operation('adopt')!.verifierKey;
      expect(Array.from(onChain)).toEqual(Array.from(file));
      expect(onChain.length).toBe(file.length);
      expect(versioned.rawVk.length).toBe(file.length - 26);
      expect(Array.from(onChain)).not.toEqual(Array.from(versioned.rawVk));
    });

    it('AGREES when every deployed entry point carries the key this build produces', () => {
      const { file, address, state } = load();
      const read = operationsFromContractState(state, address);
      expect(read.state).toBe('read');
      const c = compareVerifierKeys(read, new Map([['adopt', file]]));
      expect(c.verdict).toBe('agree');
      expect(c.matched).toEqual(['adopt']);
      expect(c.mismatched).toEqual([]);
    });

    it('DISAGREES and names the entry point when the key on chain is not the one this build produces', () => {
      /* A contract whose `recordPayment` verifier key is swapped still passes the authority check, which reads as more than it
       * says. */
      const { file, address, state } = load();
      const swapped = new Uint8Array(file);
      swapped[swapped.length - 1]! ^= 0xff;
      const c = compareVerifierKeys(operationsFromContractState(state, address), new Map([['adopt', swapped]]));
      expect(c.verdict).toBe('disagree');
      expect(c.mismatched).toEqual(['adopt']);
      expect(c.why).toMatch(/THIS IS WHAT A SWAPPED KEY LOOKS LIKE FROM OUTSIDE/);
      expect(c.fingerprints[0]!.name).toBe('adopt');
    });

    it('DISAGREES when the entry-point SETS differ, because a key it cannot name is a key it cannot check', () => {
      /* A silently weakened key is 32 bytes on chain with the map listing the same names, so the map alone proves nothing. */
      const { file, address, state } = load();
      const read = operationsFromContractState(state, address);
      const extra = compareVerifierKeys(
        read,
        new Map([
          ['adopt', file],
          ['recordPayment', file]
        ])
      );
      expect(extra.verdict).toBe('disagree');
      expect(extra.missingOnChain).toEqual(['recordPayment']);
      expect(extra.mismatched).toEqual([]);
      const none = compareVerifierKeys(read, new Map());
      expect(none.verdict).toBe('disagree');
      expect(none.onChainOnly).toEqual(['adopt']);
    });
  }
);

/* Outside the block above, which is skipped where the keys are not: no key is read here. */
describe('reading a state that cannot be read: never `agree`, and never a partial answer', () => {
  it('answers UNKNOWN and never `agree` when the state cannot be read, and refuses a partial answer', () => {
    /* A partial answer would let a swapped key hide behind an unreadable one. */
    expect(operationsFromContractState(null, 'a').state).toBe('unreadable');
    expect(operationsFromContractState({}, 'a').state).toBe('unreadable');
    /* `a` is whole: its one key in the newer slot, and the operation's bytes that hold it. */
    const enc = new TextEncoder();
    const key = Uint8Array.from([...enc.encode('midnight:verifier-key[v7]:'), 1 << 2, 1]);
    const bytes = Uint8Array.from([...enc.encode('midnight:contract-operation[v6]:'), 0, 1, 1 << 2, 1, 0]);
    const whole = { verifierKey: key, serialize: () => bytes };
    expect(operationsFromContractState({ operations: () => ['a'], operation: () => whole }, 'addr').state).toBe('read');
    const halfRead = operationsFromContractState(
      {
        operations: () => ['a', 'b'],
        operation: (n: unknown) => (n === 'a' ? whole : {})
      },
      'addr'
    );
    expect(halfRead.state).toBe('unreadable');
    expect(halfRead.state === 'unreadable' && halfRead.why).toMatch(/"b" carries no readable/);
    const c = compareVerifierKeys(halfRead, new Map());
    expect(c.verdict).toBe('unknown');
    expect(c.why).toMatch(/NOTHING may be concluded/);
  });
});

describe('the verifier-key half of the builder refuses what the keys themselves can carry', () => {
  it('refuses an unnamed entry point, empty key bytes, and a version the runtime does not have', () => {
    /* A drain through a maintenance authority is a verifier-key swap, so the builder must refuse what the keys carry as well
     * as who may change a contract. */
    const good = { operation: 'adopt', version: 'v3' as const, verifierKey: new Uint8Array([1]) };
    expect(verifierKeyRefusals([good])).toEqual([]);
    expect(verifierKeyRefusals([{ ...good, operation: '  ' }]).map((r) => r.code)).toContain(
      'unnamed-verifier-key-operation'
    );
    expect(verifierKeyRefusals([{ ...good, verifierKey: new Uint8Array() }]).map((r) => r.code)).toContain(
      'empty-verifier-key'
    );
    /* A version as it can arrive off the wire. */
    const unknownVersion = { ...good, ...JSON.parse('{"version":"v9"}') };
    expect(verifierKeyRefusals([unknownVersion]).map((r) => r.code)).toContain('unknown-verifier-key-version');
    /* The runtime's version is a header parse, not a label: `v3` wants a `[v6]` header, `v4` a `[v7]`, and it throws on a
     * mismatch. */
    expect(verifierKeyRefusals([{ ...good, version: 'v4' as const }])).toEqual([]);
  });

  it('compareVerifierKeys answers UNKNOWN over an empty comparison rather than agreeing about nothing', () => {
    /* Both sides empty must not answer `agree` over zero entry points: the failure is an absence where evidence should be. */
    const c = compareVerifierKeys({ state: 'read', address: 'a', operations: [] }, new Map());
    expect(c.verdict).toBe('unknown');
    expect(c.why).toMatch(/NOTHING may be concluded/);
  });

  it("says in AGREE's own words that it compared both key slots of each entry point", () => {
    /* An operation keeps a key per proving system and the ledger checks each proof against the slot of its own version. */
    const bytes = new Uint8Array([1, 2, 3]);
    const c = compareVerifierKeys(
      {
        state: 'read',
        address: 'a',
        operations: [{ name: 'adopt', verifierKey: bytes, slots: [{ slot: 'v3', key: bytes }] }]
      },
      new Map([['adopt', bytes]])
    );
    expect(c.verdict).toBe('agree');
    /* RED WHEN: the agreement stops saying it covers both slots the ledger keeps. */
    expect(c.why).toMatch(/in BOTH key slots the ledger keeps for each/);
  });
});

describe('the chosen half: the validator every deploy path goes through refuses a repeated committee key too', () => {
  it('refuses a committee that lists one key twice, at the door every deploy path goes through', () => {
    /* `requireMaintenanceAuthority` is where an authority is chosen: the account's deploy, the vault's deploy and the check of
     * a choice against the chain all reach it, so one check covers every deploy path. */
    expect(() =>
      requireMaintenanceAuthority({ kind: 'committee', committee: [AUTH_KEY_1, AUTH_KEY_2, AUTH_KEY_1], threshold: 3 })
    ).toThrow(/lists at least one key more than once/);
    /* Case-folded, exactly as the chain compares them. */
    expect(() =>
      requireMaintenanceAuthority({
        kind: 'committee',
        threshold: 2,
        committee: [AUTH_KEY_1, { tag: 'SCHNORR', value: AUTH_KEY_1.value.toUpperCase() }]
      })
    ).toThrow(/more than once/);
    /* A real M-of-N still passes, with every check it already made intact. */
    expect(
      requireMaintenanceAuthority({ kind: 'committee', committee: [AUTH_KEY_1, AUTH_KEY_2], threshold: 2 })
    ).toEqual({
      kind: 'committee',
      committee: [AUTH_KEY_1, AUTH_KEY_2],
      threshold: 2
    });
    expect(() =>
      requireMaintenanceAuthority({ kind: 'committee', committee: [AUTH_KEY_1, AUTH_KEY_2], threshold: 3 })
    ).toThrow(/cannot have threshold 3/);
    expect(() => requireMaintenanceAuthority({ kind: 'committee', committee: [], threshold: 1 })).toThrow(
      /at least one verifying key/
    );
  });
});

describe("the modules that must load without the ledger read a contract's authority through the reader that imports nothing", () => {
  const importsOf = (path: string): string[] => {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    const found: string[] = [];
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*['"]([^'"]+)['"]/gmu))
      found.push(m[1]!);
    for (const m of text.matchAll(/^import\s*['"]([^'"]+)['"]/gmu)) found.push(m[1]!);
    return found;
  };
  const LEDGER_PACKAGES = /^@midnight-?ntwrk\//u;
  const READER = 'midnight-identity/profile/contract-authority';

  it.each([
    '../../packages/core/src/midnight/contract-authority-read.ts',
    '../../packages/core/src/midnight/account-deploy.ts'
  ])("%s reads a contract's authority from the reader that imports nothing", (file) => {
    /* RED WHEN: the authority reader loads the ledger, or either module stops reading a contract's authority through `authorityIn`. */
    const own = importsOf(file);
    expect(
      own.filter((s) => LEDGER_PACKAGES.test(s)),
      `${file} loads a ledger package`
    ).toEqual([]);
    expect(own, `${file} reads the authority through authorityIn`).toContain(READER);
    expect(
      importsOf('../../packages/identity/src/profile/contract-authority.ts'),
      'the reader loads something, so it can load the ledger'
    ).toEqual([]);
  });
});
