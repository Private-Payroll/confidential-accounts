/** A run is charged on the device as its proposal was raised: on its own, or as a retry against its leg's earlier take. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { pureCircuits } from 'vaults-contracts/account';
import { assetIdHex } from 'vaults-core/core/assets.js';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import { policyOpeningFromWire } from 'vaults-core/midnight/spending-policy-record.js';
import {
  aCallBuilder,
  type CallHanded,
  fieldHandedIn
} from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { TEST_SETTINGS } from 'vaults-core/testing/served-state.js';
import { beforeEach, describe, expect, it } from 'vitest';

import type { GovernedCallDeps } from './governed-call-builder.js';
import { buildClearRun, type RunToChargeOnTheWire, type RunTreeOnTheWire } from './run-charge-builder.js';
import { anAccountLedger, payKeyEpochsOf } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';

const P = pureCircuits;
const ASSET = assetIdHex(TEST_TOKEN).toLowerCase();
const VAULT = 'a1'.repeat(32);
const ACCOUNT = 'cc'.repeat(32);
const PAY_KEY = 'd1'.repeat(32);
const LATER_KEY = 'd2'.repeat(32);
const NEWEST_KEY = 'd3'.repeat(32);
const BLINDING = toHex(P.assetBlindingOf(fromHex(PAY_KEY)));
const NOW = 1_800_000_000n;
const OPENING = {
  terms: {
    bands: [
      { ceiling: '1000', approvals: '1' },
      { ceiling: '2000', approvals: '1' },
      { ceiling: '3000', approvals: '1' },
      { ceiling: '4000', approvals: '1' }
    ],
    periodLimit: '5000',
    periodStart: String(NOW - 86_400n),
    periodLength: String(30n * 86_400n)
  },
  blinding: 'c3'.repeat(32)
};
const POLICY = policyOpeningFromWire(OPENING);
const WINDOW = { opensAt: NOW, closesAt: NOW + 3_600n };
const NO_LEG = new Uint8Array(32);

const leaf = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
/** A tree of the company's, as its record names it. */
const treeOf = (leaves: string[], amounts: bigint[]): RunTreeOnTheWire & { top: bigint; total: bigint } => {
  const t = sumTreeOfLeaves(leaves, amounts, ASSET);
  return { root: t.root.toLowerCase(), leaves, amounts: amounts.map(String), top: t.top, total: t.total };
};
const LEG = treeOf([leaf(1), leaf(2), leaf(3)], [400n, 250n, 350n]);
const THE_RETRY = treeOf([leaf(2)], [250n]);
/* The leg's earlier retries, as the records name them: none names a proposal the chain holds, so the chain excludes none. */
const EARLIER = [treeOf([leaf(1)], [400n]), treeOf([leaf(3)], [350n])].map((t) => ({ ...t, proposal: null }));
const FRESH = 'f1'.repeat(32);

/* The chain as one block holds it. */
let roles: Map<string, Uint8Array>;
/* Each open run, by whether the chain holds it charged. */
let open: Map<string, boolean>;
/* The company's pay key of each epoch the chain holds. */
let epochs: string[];
const NOT_HELD = { placedBy: new Uint8Array(32), releaseNeeded: 0n, releaseApprovals: 0n, releaseRemovals: 0n };
const view = () =>
  anAccountLedger({
    signerRoles: { member: (k) => roles.has(toHex(k)), lookup: (k) => roles.get(toHex(k))! },
    proposals: { member: (k) => open.has(toHex(k)) },
    proposalState: {
      member: (k) => open.has(toHex(k)),
      lookup: (k) => ({ ...NOT_HELD, charged: open.get(toHex(k))! })
    },
    payKeyEpochs: payKeyEpochsOf(epochs.map((k) => toHex(P.payKeyCommitmentOf(fromHex(k)))))
  });
const policyKey = () => P.policyKeyOf(fromHex(VAULT), P.assetKeyOf(fromHex(ASSET), fromHex(BLINDING)));
const periodKey = () => P.periodKeyOf(policyKey(), P.policyCommitmentOf(POLICY), 0n);
const legCharged = () => P.chargedKeyOf(periodKey(), fromHex(LEG.root));
const blindingUnder = (key: string) => P.totalBlindingOf(fromHex(key), policyKey(), 0n);
const takenOnChain = (total: bigint, key = PAY_KEY) => P.legTakenOf(total, blindingUnder(key));

/* Each call the charge asked for, with its arguments and the record it reads; none when it was refused first. */
let handed: CallHanded[];
const deps = (): GovernedCallDeps => ({
  ledger: Ledger,
  runtimeState: { deserialize: () => new ContractState() },
  accountLedger: () => view(),
  contracts: aCallBuilder(handed),
  network: TEST_SETTINGS.networkId,
  accountCompiled: 'COMPILED',
  accountZkConfig: NO_KEY_FILES,
  accountPure: P,
  prove: async () => ({ serialize: () => new Uint8Array([1]) }),
  random: (n: number) => new Uint8Array(n)
});
const lastCall = () => {
  const asked = handed.at(-1)?.asked;
  if (asked === undefined) throw new Error('the charge asked for no call');
  return asked;
};
const lastArgs = () => {
  const { args } = lastCall();
  if (args === undefined) throw new Error('the charge asked for a call with no arguments');
  return args;
};
const lastRecord = (field: string) => fieldHandedIn(lastCall(), field);

/** A run raised over `tree` with salt `retrySaltOf(leg, fresh)`, open on the chain, as it is handed to be charged. */
const raised = (
  tree: RunTreeOnTheWire,
  leg: Uint8Array,
  retry?: RunToChargeOnTheWire['retry'],
  fresh = FRESH
): RunToChargeOnTheWire => {
  const salt = P.retrySaltOf(leg, fromHex(fresh));
  const id = P.proposalIdOf(
    P.runPayload(fromHex(tree.root), BigInt(tree.leaves.length), WINDOW.opensAt, WINDOW.closesAt, 1n),
    fromHex(VAULT),
    salt
  );
  open.set(toHex(id), false);
  return {
    proposal: toHex(id),
    vault: VAULT,
    salt: toHex(salt),
    required: '1',
    opensAt: String(WINDOW.opensAt),
    closesAt: String(WINDOW.closesAt),
    asset: ASSET,
    assetBlinding: BLINDING,
    payKeys: epochs,
    policy: OPENING,
    root: tree.root,
    leaves: tree.leaves,
    amounts: tree.amounts,
    fresh,
    ...(retry === undefined ? {} : { retry })
  };
};
const charge = (run: RunToChargeOnTheWire) =>
  buildClearRun(deps(), {
    account: ACCOUNT,
    run,
    runs: [],
    chain: { accountState: new Uint8Array(0), parameters: new Uint8Array(0) }
  });
const asRetry = { leg: { root: LEG.root, leaves: LEG.leaves, amounts: LEG.amounts }, others: EARLIER };

beforeEach(() => {
  handed = [];
  roles = new Map([[toHex(policyKey()), P.policyCommitmentOf(POLICY)]]);
  open = new Map();
  epochs = [PAY_KEY];
});

describe('A RUN IS CHARGED AS WHAT ITS PROPOSAL WAS RAISED AS', () => {
  it('A RUN OF ITS OWN NAMES NO LEG AND THE FRESH HALF OF ITS SALT', async () => {
    await charge(raised(LEG, NO_LEG));
    /* RED WHEN: a run of its own is charged naming a leg, or with another fresh salt than its record keeps. */
    expect(lastArgs().slice(-4)).toEqual([NO_LEG, fromHex(FRESH), 0n, 0n]);
  });

  it("A RETRY NAMES ITS LEG, ITS FRESH SALT AND ITS LEG'S TOP AND TOTAL", async () => {
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: a retry is charged without its leg, so the chain charges its people whole a second time. */
    expect(lastArgs().slice(-4)).toEqual([fromHex(LEG.root), fromHex(FRESH), LEG.top, LEG.total]);
  });

  it("THE RUN'S TERMS GO AS ONE, WITH THE PAY KEY AND THE BLINDING ITS PERIOD'S TOTAL IS KEPT UNDER", async () => {
    const run = raised(LEG, NO_LEG);
    await charge(run);
    /* RED WHEN: a term of the run is left out or swapped, so the chain finds no proposal with them. */
    expect(lastArgs()[0]).toEqual({
      proposal: fromHex(run.proposal),
      runVault: fromHex(VAULT),
      root: fromHex(LEG.root),
      payees: BigInt(LEG.leaves.length),
      opensAt: WINDOW.opensAt,
      closesAt: WINDOW.closesAt,
      required: 1n,
      salt: fromHex(run.salt)
    });
    /* RED WHEN: the total is opened under any blinding but the pay key's for this policy and period. */
    expect(lastRecord('payKeys')).toEqual({ '0': fromHex(PAY_KEY) });
    expect(lastRecord('totalBlinding')).toEqual(P.totalBlindingOf(fromHex(PAY_KEY), policyKey(), 0n));
  });

  it('A SALT THAT IS NOT retrySaltOf(LEG OR NONE, FRESH) IS REFUSED BEFORE ANYTHING IS BUILT', async () => {
    /* RED WHEN: a run raised as a retry is charged as a run of its own. */
    await expect(charge({ ...raised(THE_RETRY, fromHex(LEG.root), asRetry), retry: undefined })).rejects.toThrow(
      /was not raised as a run of its own with the salt its record holds/
    );
    /* RED WHEN: a run of its own is charged as a retry of a leg its salt does not name. */
    await expect(charge({ ...raised(THE_RETRY, NO_LEG), retry: asRetry })).rejects.toThrow(
      /was not raised over the leg its record names/
    );
    expect(handed).toEqual([]);
  });

  it("A STATE WHOSE ASSET BLINDING THE COMPANY'S FIRST PAY KEY DOES NOT MAKE IS REFUSED BY NAME BEFORE ANYTHING IS BUILT", async () => {
    /* RED WHEN: a stored blinding is charged with unchecked against the one the contract derives from the pay key. */
    await expect(charge({ ...raised(LEG, NO_LEG), assetBlinding: 'b2'.repeat(32) })).rejects.toThrow(
      /holds an asset blinding its first pay key does not make/u
    );
    expect(handed).toEqual([]);
  });

  it('A RUN WHOSE TERMS DO NOT MAKE THE PROPOSAL IT NAMES IS REFUSED BEFORE ANYTHING IS BUILT', async () => {
    /* RED WHEN: the run's identity is not made again from its terms by the account's own function. */
    await expect(charge({ ...raised(LEG, NO_LEG), required: '2' })).rejects.toThrow(
      /are not the ones its proposal was raised with/u
    );
    expect(handed).toEqual([]);
  });
});

describe("WHAT A LEG'S RETRIES HAVE TAKEN, WORKED OUT AGAIN FROM THE RECORDS", () => {
  it('IS NOTHING WHILE THE CHAIN HOLDS ONLY THE MARK THAT THE LEG WAS CHARGED, OR THE LEG WAS NOT CHARGED IN THE PERIOD', async () => {
    roles.set(toHex(legCharged()), P.chargedMark());
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: a leg's first retry says earlier retries took something, which the chain refuses. */
    expect(lastRecord('legTaken')).toBe(0n);
    roles.delete(toHex(legCharged()));
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: a retry of a leg not charged in its period says its leg's retries took something: the chain charges it as a run of its own. */
    expect(lastRecord('legTaken')).toBe(0n);
  });

  it("IS THE TOTAL OF THE LEG'S OTHER RETRIES THAT OPENS WHAT THE CHAIN KEEPS", async () => {
    roles.set(toHex(legCharged()), takenOnChain(350n));
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: what the leg's retries took is not found among the records' retries, or another total that does not open the chain's is used. */
    expect(lastRecord('legTaken')).toBe(350n);
    roles.set(toHex(legCharged()), takenOnChain(750n));
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: only one earlier retry at a time is tried, so a third retry after two free ones is refused and its people left unpaid. */
    expect(lastRecord('legTaken')).toBe(750n);
  });

  it('WHEN NO TOTAL OF THE RECORDS OPENS IT, NOTHING IS CHARGED, AND THE REFUSAL SAYS WHAT IS MISSING AND WHAT A RUN OF ITS OWN WOULD COST', async () => {
    roles.set(toHex(legCharged()), takenOnChain(300n));
    /* RED WHEN: a retry whose leg's taken total cannot be made again is charged anyway, as free or as a run of its own. */
    await expect(charge(raised(THE_RETRY, fromHex(LEG.root), asRetry))).rejects.toThrow(
      /a retry of this leg that was charged is missing from the company's records[\s\S]*charge its whole 250 to the period/
    );
    expect(handed).toEqual([]);
  });

  it('A LEG WHOSE RECORD DOES NOT MAKE ITS ROOT, OR MORE RETRIES THAN ARE WORKED OVER, IS REFUSED, AND NOTHING IS BUILT', async () => {
    roles.set(toHex(legCharged()), takenOnChain(350n));
    const run = raised(THE_RETRY, fromHex(LEG.root), asRetry);
    /* RED WHEN: a leg whose leaves and amounts do not make its root is taken, so the retry is refused in the wrong words. */
    await expect(
      charge({ ...run, retry: { ...asRetry, leg: { ...asRetry.leg, amounts: ['400', '250', '351'] } } })
    ).rejects.toThrow(/the leg this retry pays again does not make the root its record names/);
    /* RED WHEN: the totals of any number of retries are worked over, which doubles the work with every one. */
    await expect(
      charge({ ...run, retry: { ...asRetry, others: Array.from({ length: 21 }, () => EARLIER[0]!) } })
    ).rejects.toThrow(/worked out over more than 20 retries of one leg/);
    expect(handed).toEqual([]);
  });

  it("A RETRY THE CHAIN HOLDS OPEN AND NEVER CLEARED IS NOT COUNTED: A SEAT'S SPARE RETRIES CROWD OUT NONE THAT WERE", async () => {
    roles.set(toHex(legCharged()), takenOnChain(350n));
    /* The retry that took 350 was cleared; twenty-one more of the same people were raised and never approved. */
    const cleared = { ...EARLIER[1]!, proposal: 'e0'.repeat(32) };
    open.set(cleared.proposal, true);
    const spares = Array.from({ length: 21 }, (_, i) => ({
      ...EARLIER[0]!,
      proposal: (i + 1).toString(16).padStart(2, '0').repeat(32)
    }));
    for (const s of spares) open.set(s.proposal, false);
    /* RED WHEN: retries the chain never cleared are worked over - one seat's spare retries stop every free retry of the leg. */
    await charge(raised(THE_RETRY, fromHex(LEG.root), { ...asRetry, others: [cleared, ...spares] }));
    /* RED WHEN: the cleared retry's take is not the one found, so the leg's taken total is not the chain's. */
    expect(lastRecord('legTaken')).toBe(350n);
  });

  it('A RETRY THE CHAIN NO LONGER HOLDS OPEN IS STILL AMONG THE TOTALS TRIED: THIS DEVICE DOES NOT READ WHETHER IT WAS CLEARED BEFORE IT CLOSED', async () => {
    roles.set(toHex(legCharged()), takenOnChain(350n));
    const closed = { ...EARLIER[1]!, proposal: 'e1'.repeat(32) };
    /* RED WHEN: only retries the chain still holds as cleared are counted, so a leg whose cleared retry has since closed is charged whole again. */
    await charge(raised(THE_RETRY, fromHex(LEG.root), { ...asRetry, others: [closed] }));
    expect(lastRecord('legTaken')).toBe(350n);
  });
});

describe('A CHARGE AFTER THE PAY KEY CHANGED', () => {
  it("OPENS A TOTAL WRITTEN UNDER AN OLDER EPOCH'S KEY, AND HANDS THE CALL EVERY KEY IT HOLDS", async () => {
    epochs = [PAY_KEY, LATER_KEY, NEWEST_KEY];
    roles.set(toHex(periodKey()), P.periodTotalOf(0n, blindingUnder(LATER_KEY)));
    await charge(raised(LEG, NO_LEG));
    /* RED WHEN: only the newest key's blinding is tried, so a period charged before the key changed is never charged again. */
    expect(lastRecord('totalBlinding')).toEqual(blindingUnder(LATER_KEY));
    /* RED WHEN: the newest key the chain writes the new total under is not handed to the call. */
    expect(lastRecord('payKeys')).toEqual({
      '0': fromHex(PAY_KEY),
      '1': fromHex(LATER_KEY),
      '2': fromHex(NEWEST_KEY)
    });
  });

  it("OPENS A LEG'S TAKE WRITTEN UNDER AN OLDER EPOCH'S KEY WITH THAT KEY'S BLINDING", async () => {
    epochs = [PAY_KEY, LATER_KEY];
    roles.set(toHex(legCharged()), takenOnChain(350n, PAY_KEY));
    await charge(raised(THE_RETRY, fromHex(LEG.root), asRetry));
    /* RED WHEN: the leg's take is opened under the period's blinding, which the chain refuses for a free retry. */
    expect([lastRecord('legTaken'), lastRecord('totalBlinding')]).toEqual([350n, blindingUnder(PAY_KEY)]);
  });

  it('IS REFUSED BY NAME, AND NOTHING IS BUILT, WITHOUT THE NEWEST KEY OR THE KEY A TOTAL WAS WRITTEN UNDER', async () => {
    epochs = [PAY_KEY, LATER_KEY, NEWEST_KEY];
    /* RED WHEN: a charge is built without the key the chain writes the new total under. */
    await expect(charge({ ...raised(LEG, NO_LEG), payKeys: [PAY_KEY, LATER_KEY, null] })).rejects.toThrow(
      /does not hold the company's pay key this run is charged under, so it cannot charge it/u
    );
    roles.set(toHex(periodKey()), P.periodTotalOf(0n, blindingUnder(LATER_KEY)));
    /* RED WHEN: a total that opens under no key held is said to be a missing run rather than a missing key. */
    await expect(charge({ ...raised(LEG, NO_LEG), payKeys: [PAY_KEY, null, NEWEST_KEY] })).rejects.toThrow(
      /does not hold all of the company's pay keys, and the period's total opens under none it holds/u
    );
    /* RED WHEN: a key handed in for an epoch is used without opening that epoch's commitment on the chain. */
    await expect(charge({ ...raised(LEG, NO_LEG), payKeys: [PAY_KEY, NEWEST_KEY, LATER_KEY] })).rejects.toThrow(
      /pay key does not open the commitment the chain holds for it/u
    );
    expect(handed).toEqual([]);
  });
});
