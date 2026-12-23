/** The record a charge hands its call answers only what a charge reads, and the contract's refusal is told in its words. */
import { CompactError, ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { pureCircuits as P } from 'vaults-contracts/account';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import { NO_LEG, policyOpeningFromWire } from 'vaults-core/midnight/spending-policy-record.js';
import {
  aCallBuilder,
  type CallAsked,
  type CallBuilt,
  type CallHanded,
  recordHandedIn
} from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { TEST_SETTINGS } from 'vaults-core/testing/served-state.js';
import { describe, expect, it } from 'vitest';

import type { GovernedCallDeps } from './governed-call-builder.js';
import { buildClearRun, type RunToChargeOnTheWire } from './run-charge-builder.js';
import { anAccountLedger, payKeyEpochsOf } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';

const VAULT = 'a1'.repeat(32);
const PAY_KEY = 'd1'.repeat(32);
const BLINDING = toHex(P.assetBlindingOf(fromHex(PAY_KEY)));
const FRESH = 'f1'.repeat(32);
const NOW = 1_800_000_000n;
const OPENING = {
  terms: {
    bands: ['2000', '3000', '4000', '5000'].map((ceiling) => ({ ceiling, approvals: '1' })),
    periodLimit: '5000',
    periodStart: String(NOW - 86_400n),
    periodLength: String(30n * 86_400n)
  },
  blinding: 'c3'.repeat(32)
};
const LEAVES = ['01'.repeat(32), '02'.repeat(32)];
const AMOUNTS = [400n, 250n];
/** The fields of the record a charge reads, and those it never reads. */
const READ = ['assetBlinding', 'assetId', 'legTaken', 'payKeys', 'periodSpent', 'policy', 'totalBlinding'];
const NEVER_READ = [
  'secretKey',
  'blinding',
  'scope',
  'rights',
  'invite',
  'runOpenings',
  'proposalSalt',
  'changeAmount',
  'changeBatchDigest',
  'pinnedPath',
  'pinAnyLeaf'
] as const;

/** A run of its own over the two leaves, raised and open on a chain whose vault holds the policy it is charged under. */
const aRunOpen = () => {
  const root = sumTreeOfLeaves(LEAVES, AMOUNTS, TEST_TOKEN).root.toLowerCase();
  const salt = P.retrySaltOf(NO_LEG(), fromHex(FRESH));
  const window = { opensAt: NOW, closesAt: NOW + 3_600n };
  const id = P.proposalIdOf(P.runPayload(fromHex(root), 2n, window.opensAt, window.closesAt, 1n), fromHex(VAULT), salt);
  const policy = policyOpeningFromWire(OPENING);
  const policyKey = toHex(P.policyKeyOf(fromHex(VAULT), P.assetKeyOf(fromHex(TEST_TOKEN), fromHex(BLINDING))));
  const ledger = anAccountLedger({
    proposals: { member: (k) => toHex(k) === toHex(id) },
    proposalState: {
      member: (k) => toHex(k) === toHex(id),
      lookup: () => ({
        placedBy: new Uint8Array(32),
        releaseNeeded: 0n,
        releaseApprovals: 0n,
        releaseRemovals: 0n,
        charged: false
      })
    },
    signerRoles: { member: (k) => toHex(k) === policyKey, lookup: () => P.policyCommitmentOf(policy) },
    payKeyEpochs: payKeyEpochsOf([toHex(P.payKeyCommitmentOf(fromHex(PAY_KEY)))])
  });
  const run: RunToChargeOnTheWire = {
    proposal: toHex(id),
    vault: VAULT,
    salt: toHex(salt),
    required: '1',
    opensAt: String(window.opensAt),
    closesAt: String(window.closesAt),
    asset: TEST_TOKEN,
    assetBlinding: BLINDING,
    payKeys: [PAY_KEY],
    policy: OPENING,
    root,
    leaves: LEAVES,
    amounts: AMOUNTS.map(String),
    fresh: FRESH
  };
  return { ledger, run };
};

const charged = async (answer?: (asked: CallAsked) => Promise<CallBuilt>) => {
  const { ledger, run } = aRunOpen();
  const handed: CallHanded[] = [];
  const deps: GovernedCallDeps = {
    ledger: Ledger,
    runtimeState: { deserialize: () => new ContractState() },
    accountLedger: () => ledger,
    contracts: aCallBuilder(handed, answer),
    network: TEST_SETTINGS.networkId,
    accountCompiled: 'COMPILED',
    accountZkConfig: NO_KEY_FILES,
    accountPure: P,
    prove: async () => ({ serialize: () => new Uint8Array([1]) }),
    random: (n: number) => new Uint8Array(n)
  };
  const done = buildClearRun(deps, {
    account: 'cc'.repeat(32),
    run,
    runs: [],
    chain: { accountState: new Uint8Array(0), parameters: new Uint8Array(0) }
  });
  return { done, handed };
};

describe('THE RECORD A CHARGE HANDS ITS CALL', () => {
  it('REFUSES EVERY FIELD A CHARGE NEVER READS, IS COPIED WITHOUT READING THEM, AND IS FROZEN', async () => {
    const { done, handed } = await charged();
    await done;
    const record = recordHandedIn(handed[0]!.asked);
    for (const field of NEVER_READ) {
      /* RED WHEN: a field a charge never reads answers a value, so a charge could read a secret this device never meant to hand it. */
      expect(() => Reflect.get(record, field), field).toThrow(/charging a run read ".*" from this device/u);
    }
    /* RED WHEN: a field of the record is neither answered nor refused, so it reads as absent with no check. */
    expect([Object.keys(record).sort(), Reflect.ownKeys(record).length]).toEqual([
      READ,
      READ.length + NEVER_READ.length
    ]);
    /* RED WHEN: a refused field is copied with the record, so any copy throws. */
    expect(() => ({ ...record })).not.toThrow();
    /* RED WHEN: the record can be changed after it was composed. */
    expect(Object.isFrozen(record)).toBe(true);
  });

  it("IS REFUSED IN THE CONTRACT'S OWN WORDS WHERE THE CALL FAILS AN ASSERTION, AND ONLY THEN", async () => {
    const refusedWith = (cause: Error) =>
      charged(async () => {
        throw new Error('the call was not built', { cause });
      }).then(({ done }) => done);
    /* RED WHEN: the refusal does not carry the words of the assertion compact-runtime threw, found along the causes. */
    await expect(refusedWith(new CompactError('failed assert: the period is already spent'))).rejects.toThrow(
      /could not be charged to its period: the period is already spent\. Nothing/u
    );
    /* RED WHEN: an error is taken for the contract's by its words alone. */
    await expect(refusedWith(new Error('failed assert: words from elsewhere'))).rejects.toThrow(
      /could not be charged to its period: the call was not built\. Nothing/u
    );
  });
});
