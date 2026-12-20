/** An approval of a run is built only for the run this device made again: each case is the check where the approval
 * is built, run with the account's and the vault's own compiled circuits. */
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { pureCircuits as vaultCircuits } from '../../../contracts/managed-vault/contract/index.js';
import { fromHex, type Hex, toHex } from '../../../src/core/crypto.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { cellsOf, SEALING_KEY_BYTES } from '../../../src/midnight/on-chain-seal.js';
import {
  buildPayoutTree,
  buildRetryRun,
  buildRun,
  paidOnceOfNonce,
  type PaymentFacts
} from '../../../src/midnight/payout-tree.js';
import { vouchedFreshOf } from '../../../src/midnight/record-tree.js';
import { payRecordNonceOf } from '../../../src/midnight/run-keys.js';
import { secretRunOf } from '../../../src/midnight/vault-start.js';
import { aSeat } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import {
  anAccountLedger,
  payKeyEpochsOf
} from '../../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { TEST_TOKEN } from '../../../src/testing/assets.js';
import { payeeFor, payFor } from '../../../src/testing/payees.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { paymentEntriesOf } from './payment-entries.js';
import {
  type AccountLedgerView,
  type MadeHere,
  NotMadeOnThisDevice,
  payKeyMadeWith,
  refuseWhatThisDeviceDidNotMake,
  type RunMadeHere,
  RunNotUnderTheNewestKey,
  type VouchedHere,
  type WalletReadFacts
} from './what-this-device-made.js';

const NET = 'undeployed' as const;
const facts: PaymentFacts[] = [
  { payee: payeeFor('a1'.repeat(32), NET), token: TEST_TOKEN, amount: 250n },
  { payee: payeeFor('a2'.repeat(32), NET), token: TEST_TOKEN, amount: 90n },
  { payee: payeeFor('a3'.repeat(32), NET), token: TEST_TOKEN, amount: 7n }
];
const pay = payFor(facts, { people: ['p1', 'p2', 'p3'] });
const WINDOW = { opensAt: 1_800_000_000n, closesAt: 1_800_600_000n };
/** What the proposal's filing seals beside its salt: the head its raiser checked and a random value, checked here too. */
const VOUCHED = { head: '1a'.repeat(32), r: 'f2'.repeat(32), checkedHere: true };
/** The fresh half of the proposal's salt, made from them. */
const FRESH = vouchedFreshOf(VOUCHED.head as Hex, VOUCHED.r as Hex);

const made = (over: Partial<RunMadeHere> = {}): RunMadeHere => ({
  kind: 'payroll',
  payKeys: [pay.key],
  identity: { accountId: 'acc_1', runId: 'run_1:leg', payKeyEpoch: 0 },
  facts,
  records: pay.records,
  asset: TEST_TOKEN,
  opensAt: String(WINDOW.opensAt),
  closesAt: String(WINDOW.closesAt),
  required: '0',
  ...over
});

/** The pay key of the leg a run was made from. */
const legKeyOf = (m: RunMadeHere): Hex => payKeyMadeWith(m, m.identity.payKeyEpoch);
/** The root of the leg the run was made from: what a retry's salt names. */
const legRootOf = (m: RunMadeHere): Uint8Array =>
  fromHex(
    buildRun(m.identity, [...m.facts], vaultDetails, { key: legKeyOf(m), records: [...m.records] }, m.asset).tree.root
  );
/** The salt the raising device made the proposal's identity with: the account's own, over the leg a retry pays again or none. */
const saltOf = (m: RunMadeHere, leg: Uint8Array = m.retry === undefined ? new Uint8Array(32) : legRootOf(m)): string =>
  toHex(pureCircuits.retrySaltOf(leg, fromHex(FRESH)));

/** The payload of the run as the raising device made it: what the chain's proposal commits to. */
const payloadOf = (m: RunMadeHere): string => {
  const built = buildRun(
    m.identity,
    [...m.facts],
    vaultDetails,
    { key: legKeyOf(m), records: [...m.records] },
    m.asset
  );
  return toHex(
    pureCircuits.runPayload(
      fromHex(built.tree.root),
      built.tree.payees,
      BigInt(m.opensAt),
      BigInt(m.closesAt),
      BigInt(m.required)
    )
  );
};

/* A retry's payload from the leg's own leaves with the tree builder alone, not the retry builder the check uses, so a
   retry builder that picked other people, other leaves or the whole leg is caught. */
const payloadOfRetry = (m: RunMadeHere): string => {
  const leg = buildRun(m.identity, [...m.facts], vaultDetails, { key: legKeyOf(m), records: [...m.records] }, m.asset);
  const tree = buildPayoutTree(
    m.retry!.map((i) => leg.payments[i]!),
    m.retry!.map((i) => m.facts[i]!.amount),
    leg.tree.asset
  );
  expect(tree.leaves).toEqual(m.retry!.map((i) => leg.tree.leaves[i]));
  return toHex(
    pureCircuits.runPayload(
      fromHex(tree.root),
      BigInt(m.retry!.length),
      BigInt(m.opensAt),
      BigInt(m.closesAt),
      BigInt(m.required)
    )
  );
};

const CHAIN_ID = 'c1'.repeat(32);
/** The seats a vault's secret is sealed to, each with the sealing key it published on the account. */
const READERS = [aSeat(0xe1), aSeat(0xe2)];
const sealingKeyAt = (seat: Uint8Array): Uint8Array | undefined =>
  READERS.find((r) => r.seat === toHex(seat))?.sealingKey;
type ChainSays = { open?: boolean; paid?: readonly Hex[]; epochs?: readonly Hex[] };
const commitmentOf = (key: Hex): Uint8Array => pureCircuits.payKeyCommitmentOf(fromHex(key));
/** The account as the chain holds it: whether the proposal is open, who is paid and each pay key epoch's key. */
const chain = (o: ChainSays = {}): AccountLedgerView & { readonly says: ChainSays } =>
  Object.assign(
    anAccountLedger({
      proposals: { member: (id: Uint8Array) => (o.open ?? true) && toHex(id) === CHAIN_ID },
      movements: { member: (x: Uint8Array) => (o.paid ?? []).some((n) => paidOnceOfNonce(n) === toHex(x)) },
      sealingKeys: {
        member: (seat) => sealingKeyAt(seat) !== undefined,
        lookup: (seat) => cellsOf(sealingKeyAt(seat)!, SEALING_KEY_BYTES)
      },
      payKeyEpochs: payKeyEpochsOf((o.epochs ?? [pay.key]).map((k) => toHex(commitmentOf(k))))
    }),
    { says: o }
  );
/** What the person's own wallet reads off the chain about a run's payments: the entries asked about, those held, the commitments. */
const walletRead = (m: RunMadeHere, o: ChainSays): WalletReadFacts => {
  const asked = paymentEntriesOf(m, pureCircuits.paidOnceOf);
  const paid = new Set((o.paid ?? []).map((n) => paidOnceOfNonce(n)));
  return {
    asked,
    held: asked.filter((e) => paid.has(e as Hex)),
    heldBefore: [],
    payKeyCommitments: (o.epochs ?? [pay.key]).map((k) => toHex(commitmentOf(k))),
    openRounds: (o.open ?? true) ? [CHAIN_ID] : [],
    entries: 2 * (o.paid ?? []).length
  };
};

type MadeHereDeps = Parameters<typeof refuseWhatThisDeviceDidNotMake>[0];
const deps: MadeHereDeps = {
  runPayload: pureCircuits.runPayload,
  vaultDetails,
  payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
  retrySaltOf: pureCircuits.retrySaltOf,
  secretRun: { vault: vaultCircuits, account: pureCircuits }
};
/* Unless a case says otherwise, the wallet reads the same chain the ledger is: a run carries what it read. */
const check = (
  m: MadeHere | undefined,
  digest: string,
  ledger: (AccountLedgerView & { says?: ChainSays }) | null = chain(),
  d: MadeHereDeps = deps,
  salt: string | undefined = m?.kind === 'payroll' ? saltOf(m) : undefined,
  /** What the proposal's filing seals beside its salt, as this device opened it; null for a filing that seals none. */
  vouched: VouchedHere | null = VOUCHED
) => {
  const read =
    m?.kind === 'payroll' && m.wallet === undefined ? { ...m, wallet: walletRead(m, ledger?.says ?? {}) } : m;
  return () =>
    refuseWhatThisDeviceDidNotMake(
      d,
      {
        chainId: CHAIN_ID,
        digest,
        ...(salt === undefined ? {} : { salt }),
        ...(vouched === null ? {} : { vouched }),
        ...(read === undefined ? {} : { made: read })
      },
      ledger
    );
};
/** A pay key of the company other than its first, as a later epoch's. */
const OTHER_KEY = newNonceSecret();
const nonceOf = (i: number, occurrence = 0) => payRecordNonceOf(pay.key, { ...pay.records[i]!, occurrence });

describe('AN APPROVAL OF A PAYROLL RUN', () => {
  it('IS BUILT FOR THE RUN THIS DEVICE MADE AGAIN, WHEN IT IS THE PROPOSAL THE CHAIN HOLDS OPEN', () => {
    /* RED WHEN: the run made again here from the company's records is refused. */
    expect(check(made(), payloadOf(made()))).not.toThrow();
  });

  it('IS REFUSED WHEN THIS DEVICE MADE NOTHING AGAIN, OR CANNOT READ THE CHAIN OR MAKE A LEAF', () => {
    /* RED WHEN: an approval is built for a proposal this device did not rebuild. */
    expect(check(undefined, payloadOf(made()))).toThrow(/did not rebuild what this proposal pays/);
    /* RED WHEN: an approval is built with no read of the chain to check it against. */
    expect(check(made(), payloadOf(made()), null)).toThrow(/cannot read the company's account on the chain/);
    /* RED WHEN: a run is taken as rebuilt where no payee's leaf could be made. */
    expect(check(made(), payloadOf(made()), chain(), { ...deps, vaultDetails: undefined })).toThrow(
      /cannot rebuild a payroll run/
    );
  });

  it('IS REFUSED, BY NAME, WHEN A WINDOW OR A NUMBER OF APPROVALS IT MADE IS NOT A WHOLE NUMBER', () => {
    const raised = payloadOf(made());
    for (const [what, m] of [
      ['window', made({ opensAt: 'soon' })],
      ['window', made({ closesAt: '1.5' })],
      ['approvals required', made({ required: '-1' })]
    ] as const) {
      /* RED WHEN: a window or a count that is not a whole number reaches the payload, where it would be read as something else. */
      expect(check(m, raised), m.opensAt + m.closesAt + m.required).toThrow(
        new RegExp(`what this device worked out for the ${what} is not a whole number`)
      );
    }
  });

  it('IS REFUSED WHEN THE CHAIN HOLDS NO OPEN PROPOSAL BY THAT NAME', () => {
    /* RED WHEN: a proposal the chain does not hold open is approved. */
    expect(check(made(), payloadOf(made()), chain({ open: false }))).toThrow(/holds no open proposal by this name/);
  });

  it('IS REFUSED WHEN THE PROPOSAL PAYS ANYTHING BUT THE RUN MADE HERE: ANOTHER AMOUNT, PERSON, MONTH, WINDOW OR RUN', () => {
    const raised = payloadOf(made());
    const cases: [string, RunMadeHere][] = [
      ['another amount', made({ facts: facts.map((f, i) => (i === 1 ? { ...f, amount: 91n } : f)) })],
      [
        'another person',
        made({ facts: facts.map((f, i) => (i === 2 ? { ...f, payee: payeeFor('a9'.repeat(32), NET) } : f)) })
      ],
      ['another month', made({ records: pay.records.map((r) => ({ ...r, month: '2026-10' })) })],
      ['another window', made({ closesAt: String(WINDOW.closesAt + 1n) })],
      ['another run', made({ identity: { accountId: 'acc_1', runId: 'run_2:leg', payKeyEpoch: 0 } })],
      ['another number of approvals', made({ required: '2' })]
    ];
    for (const [why, m] of cases) {
      /* RED WHEN: the payload is not worked out again here from every part, so a proposal paying something else is approved. */
      expect(check(m, raised), why).toThrow(NotMadeOnThisDevice);
      expect(check(m, raised), why).toThrow(/is not what this device rebuilt/);
    }
  });

  it('IS REFUSED WHEN THE STATE IT WAS MADE FROM CARRIES A PAY-RECORD KEY OTHER THAN THE ONE THE COMPANY COMMITTED TO', () => {
    /* RED WHEN: a state whose pay-record key is not the committed one gives the nonces payments are recorded under. */
    expect(check(made(), payloadOf(made()), chain({ epochs: [OTHER_KEY] }))).toThrow(/that the chain does not hold/);
    /* RED WHEN: a company that committed to no pay-record key has a run approved. */
    expect(check(made(), payloadOf(made()), chain({ epochs: [] }))).toThrow(/that the chain does not hold/);
    /* RED WHEN: the commitment is taken as read where the page cannot read it. */
    expect(check(made(), payloadOf(made()), chain(), { ...deps, payKeyCommitmentOf: undefined })).toThrow(
      /cannot read the company's pay-record key/
    );
  });

  it('IS REFUSED WHEN ANYBODY IT PAYS IS ALREADY RECORDED AS PAID FOR THAT MONTH', () => {
    /* RED WHEN: a run paying somebody the chain records as paid for the month is approved. */
    expect(check(made(), payloadOf(made()), chain({ paid: [nonceOf(1)] }))).toThrow(
      /already recorded as paid for 2026-09/
    );
  });

  it('PAYS A NUMBERED EXTRA ONLY AS THE NEXT ONE: THE PAYMENT BEFORE IT MADE', () => {
    const extra = made({ records: pay.records.map((r, i) => (i === 0 ? { ...r, occurrence: 1 } : r)) });
    /* RED WHEN: a first extra is approved while the regular payment for that month is unpaid: two payments for one month. */
    expect(check(extra, payloadOf(extra))).toThrow(/whose payment before it has not been made/);
    /* RED WHEN: a first extra after the regular payment was made is refused. */
    expect(check(extra, payloadOf(extra), chain({ paid: [nonceOf(0, 0)] }))).not.toThrow();
    /* RED WHEN: the extra itself already paid is approved again. */
    expect(check(extra, payloadOf(extra), chain({ paid: [nonceOf(0, 0), nonceOf(0, 1)] }))).toThrow(
      /already recorded as paid/
    );
  });

  it("WHO IS PAID AND THE PAY-RECORD KEY ARE THE PERSON'S OWN WALLET'S READ: A SERVED LIE ABOUT EACH IS REFUSED", () => {
    const served = chain();
    /* RED WHEN: the paid entry is read from the served state, which says nobody is paid, while the wallet reads somebody paid. */
    expect(check(made({ wallet: walletRead(made(), { paid: [nonceOf(1)] }) }), payloadOf(made()), served)).toThrow(
      /already recorded as paid/
    );
    const extra = made({ records: pay.records.map((r, i) => (i === 0 ? { ...r, occurrence: 1 } : r)) });
    /* RED WHEN: the payment before an extra is taken as made because the served state says so and the wallet reads it unmade. */
    expect(
      check({ ...extra, wallet: walletRead(extra, {}) }, payloadOf(extra), chain({ paid: [nonceOf(0, 0)] }))
    ).toThrow(/whose payment before it has not been made/);
    /* RED WHEN: the served state's pay key epochs are taken where the wallet read others. */
    expect(check(made({ wallet: walletRead(made(), { epochs: [OTHER_KEY] }) }), payloadOf(made()), served)).toThrow(
      /other pay keys of the company than the chain holds/
    );
    /* And the served state is not believed the other way: a served "paid" the wallet does not read refuses nothing. */
    expect(
      check(made({ wallet: walletRead(made(), {}) }), payloadOf(made()), chain({ paid: [nonceOf(1)] }))
    ).not.toThrow();
  });

  it('A RUN THE WALLET READ NOTHING FOR, OR WAS NOT ASKED ABOUT IN FULL, IS REFUSED', () => {
    const m = made();
    const full = walletRead(m, {});
    /* RED WHEN: a run is approved with no read through the wallet at all, falling back on the served state. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(deps, { chainId: CHAIN_ID, digest: payloadOf(m), made: m }, chain())
    ).toThrow(/Your wallet did not read whether the people on this run were already paid/);
    /* RED WHEN: an entry the wallet was not asked about is taken as unpaid. */
    expect(check(made({ wallet: { ...full, asked: full.asked.slice(1) } }), payloadOf(m))).toThrow(
      /was not asked about every payment/
    );
  });

  it('A RETRY IS CHECKED OVER A TREE OF ONLY THE PEOPLE IT NAMES, AND ONLY THEY ARE ASKED ABOUT', () => {
    const retry = made({ retry: [2], closesAt: String(WINDOW.closesAt + 600n) });
    /* RED WHEN: a retry is approved as a proposal over the leg's whole tree - its approval would then pay anybody on the leg. */
    expect(check(retry, payloadOf(retry))).toThrow(/is not what this device rebuilt/);
    /* RED WHEN: a retry whose earlier people were paid is refused, which is every retry. */
    expect(check(retry, payloadOfRetry(retry), chain({ paid: [nonceOf(0), nonceOf(1)] }))).not.toThrow();
    /* RED WHEN: a retry paying somebody already paid is approved. */
    expect(check(retry, payloadOfRetry(retry), chain({ paid: [nonceOf(2)] }))).toThrow(/already recorded as paid/);
    /* RED WHEN: a retry naming a position the run does not have, or one twice, is approved. */
    for (const bad of [[3], [], [2, 2], [-1]]) {
      const m = made({ retry: bad });
      expect(check(m, payloadOf(m)), JSON.stringify(bad)).toThrow(/names people who are not on the run it retries/);
    }
  });
});

describe("A RUN IS RAISED AND APPROVED ONLY UNDER THE CHAIN'S NEWEST PAY KEY", () => {
  const rotated = chain({ epochs: [pay.key, OTHER_KEY] });
  const underNewest = made({
    payKeys: [pay.key, OTHER_KEY],
    identity: { accountId: 'acc_1', runId: 'run_1:leg', payKeyEpoch: 1 }
  });
  const LATER = String(WINDOW.closesAt + 600n);
  /** A retry's payload with its people made again under the newest key at their places on the leg. */
  const payloadOfNewerRetry = (m: RunMadeHere): string => {
    const leg = buildRun(
      m.identity,
      [...m.facts],
      vaultDetails,
      { key: legKeyOf(m), records: [...m.records] },
      m.asset
    );
    const { tree } = buildRetryRun(leg, [...m.retry!], { payKeyEpoch: 1, key: OTHER_KEY, detailsOf: vaultDetails });
    return toHex(
      pureCircuits.runPayload(
        fromHex(tree.root),
        tree.payees,
        BigInt(m.opensAt),
        BigInt(m.closesAt),
        BigInt(m.required)
      )
    );
  };

  it('A RUN UNDER AN OLDER EPOCH IS REFUSED BY NAME, AND ONE UNDER THE NEWEST IS BUILT', () => {
    const older = made({ payKeys: [pay.key, OTHER_KEY] });
    /* RED WHEN: a run made under a key the chain has moved on from is approved. */
    expect(check(older, payloadOf(older), rotated)).toThrow(RunNotUnderTheNewestKey);
    /* RED WHEN: the refusal names epochs and the chain instead of saying the run was drawn before the key changed. */
    expect(check(older, payloadOf(older), rotated)).toThrow(
      /drawn before the company's pay key changed.*draw it again/su
    );
    /* RED WHEN: a run under the newest key is refused, or checked under the first key. */
    expect(check(underNewest, payloadOf(underNewest), rotated)).not.toThrow();
  });

  it("CHECKS EACH EPOCH'S PAY KEY AGAINST THE CHAIN ONCE, HOWEVER MANY OF THE RUN'S USES NAME IT", () => {
    const hashed: string[] = [];
    const counting: MadeHereDeps = {
      ...deps,
      payKeyCommitmentOf: (key) => {
        hashed.push(toHex(key));
        return pureCircuits.payKeyCommitmentOf(key);
      }
    };
    expect(check(underNewest, payloadOf(underNewest), rotated, counting)).not.toThrow();
    /* RED WHEN: a pay key the approval already checked against the chain is hashed again for another of its uses. */
    expect(hashed).toHaveLength(new Set(hashed).size);
    expect(new Set(hashed)).toEqual(new Set([pay.key, OTHER_KEY].map((k) => k.toLowerCase())));
  });

  it("A KEY THAT DOES NOT OPEN ITS EPOCH'S COMMITMENT, OR AN EPOCH THIS DEVICE HOLDS NO KEY OF, IS REFUSED", () => {
    const retryUnder = (payKeys: readonly Hex[]) =>
      made({ payKeys, retry: [2], retryPayKeyEpoch: 1, closesAt: LATER, wallet: walletRead(made(), rotated.says) });
    for (const [why, wrong] of [
      ["the retry's", retryUnder([pay.key, newNonceSecret()])],
      ["the leg's", retryUnder([newNonceSecret(), OTHER_KEY])]
    ] as const) {
      /* RED WHEN: the key of the retry's epoch, or of its leg's, is not checked against that epoch's commitment. */
      expect(check(wrong, payloadOf(made()), rotated), why).toThrow(/that the chain does not hold/);
    }
    const unheld = made({ ...underNewest, payKeys: [pay.key, null], wallet: walletRead(underNewest, rotated.says) });
    /* RED WHEN: an epoch this device holds no key of is taken as held. */
    expect(check(unheld, payloadOf(underNewest), rotated)).toThrow(
      /does not hold the company's pay key this run was made under/
    );
  });

  it("A RETRY OF A LEG RAISED BEFORE THE CHANGE PAYS ITS PEOPLE UNDER THE NEWEST KEY, NEVER THE LEG'S", () => {
    const retry = made({ payKeys: [pay.key, OTHER_KEY], retry: [2], retryPayKeyEpoch: 1, closesAt: LATER });
    /* RED WHEN: a retry under the newest key of a leg raised under an older one is refused. */
    expect(check(retry, payloadOfNewerRetry(retry), rotated)).not.toThrow();
    /* RED WHEN: the retry's people are made again under the leg's key, so it pays at the leg's leaves. */
    expect(check(retry, payloadOfRetry(retry), rotated)).toThrow(/is not what this device rebuilt/);
    const stale = made({ payKeys: [pay.key, OTHER_KEY], retry: [2], closesAt: LATER });
    /* RED WHEN: a retry under the leg's older key is approved after the chain moved on. */
    expect(check(stale, payloadOfRetry(stale), rotated)).toThrow(RunNotUnderTheNewestKey);
  });
});

describe("WHAT THE PROPOSAL'S SALT SAYS IT IS: A FIRST PAYMENT NAMES NO LEG, AND A RETRY NAMES THE LEG IT PAYS AGAIN", () => {
  const OTHER_LEG = fromHex('0b'.repeat(32));
  const retry = made({ retry: [2], closesAt: String(WINDOW.closesAt + 600n) });

  it('A FIRST PAYMENT WHOSE SALT NAMES A LEG IS REFUSED: THE CHAIN WOULD CHARGE IT NOTHING AGAINST THAT LEG', () => {
    /* RED WHEN: an approver takes a run as a first payment without making its salt again, so a retry passes as one. */
    expect(check(made(), payloadOf(made()), chain(), deps, saltOf(made(), OTHER_LEG))).toThrow(
      /salt says it pays a leg's people again/
    );
  });

  it('A RETRY WHOSE SALT NAMES ANOTHER LEG, OR NONE, IS REFUSED', () => {
    /* RED WHEN: a retry's salt is not made over the root of the leg rebuilt here. */
    expect(check(retry, payloadOfRetry(retry), chain(), deps, saltOf(retry, OTHER_LEG))).toThrow(
      /salt was not made over the leg it pays again/
    );
    /* RED WHEN: a retry raised as a first payment is approved, so the chain would charge its people whole as a run of their own. */
    expect(check(retry, payloadOfRetry(retry), chain(), deps, saltOf(retry, new Uint8Array(32)))).toThrow(
      /salt was not made over the leg it pays again/
    );
    /* Over its own leg, it is approved. */
    expect(check(retry, payloadOfRetry(retry))).not.toThrow();
  });

  it('A PROPOSAL WHOSE FILING DOES NOT SAY HOW ITS SALT WAS MADE, OR A PAGE THAT CANNOT MAKE ONE, IS REFUSED', () => {
    /* RED WHEN: a run whose proposal seals no fresh half beside its salt is approved with nothing to make its salt from. */
    expect(check(made(), payloadOf(made()), chain(), deps, saltOf(made()), null)).toThrow(
      /does not say how its salt was made/
    );
    /* RED WHEN: the fresh half is not made from the sealed head and value - another value, or another head, makes another salt. */
    expect(check(made(), payloadOf(made()), chain(), deps, saltOf(made()), { ...VOUCHED, r: 'f3'.repeat(32) })).toThrow(
      /salt says it pays a leg's people again/
    );
    expect(
      check(made(), payloadOf(made()), chain(), deps, saltOf(made()), { ...VOUCHED, head: '1b'.repeat(32) })
    ).toThrow(/salt says it pays a leg's people again/);
    /* RED WHEN: a proposal that seals the old fresh half alone, from a page before this version, is approved. */
    expect(check(made(), payloadOf(made()), chain(), deps, saltOf(made()), null)).toThrow(
      /raised before this version: withdraw it and raise it again/
    );
    /* RED WHEN: a sealed pair that names the empty head, or no value, is made into a salt. */
    expect(
      check(made(), payloadOf(made()), chain(), deps, saltOf(made()), { ...VOUCHED, head: '00'.repeat(32) })
    ).toThrow(/does not say how its salt was made/);
    /* RED WHEN: a proposal opened with no salt is approved, its salt never made again. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(
        deps,
        {
          chainId: CHAIN_ID,
          digest: payloadOf(made()),
          vouched: VOUCHED,
          made: { ...made(), wallet: walletRead(made(), {}) }
        },
        chain()
      )
    ).toThrow(/salt says it pays a leg's people again/);
    /* RED WHEN: the salt is taken as checked where the page holds no account function to make it. */
    expect(check(made(), payloadOf(made()), chain(), { ...deps, retrySaltOf: undefined })).toThrow(
      /cannot make a run's salt again/
    );
  });

  it("A RUN RAISED OVER A HEAD OF THE COMPANY'S RECORDS THIS DEVICE HAS NOT CHECKED ITSELF IS NOT APPROVED HERE", () => {
    /* RED WHEN: an approver approves over a head it never checked, so its approval vouches for records nobody honest read. */
    expect(check(made(), payloadOf(made()), chain(), deps, saltOf(made()), { ...VOUCHED, checkedHere: false })).toThrow(
      /raised over the company's records as they stood at a point this device has not checked itself/
    );
    /* RED WHEN: the check is skipped when nothing says whether it was checked. */
    expect(
      check(made(), payloadOf(made()), chain(), deps, saltOf(made()), { head: VOUCHED.head, r: VOUCHED.r })
    ).toThrow(/a point this device has not checked itself/);
    /* Over a head it checked, the same run is approved. */
    expect(check(made(), payloadOf(made()))).not.toThrow();
  });
});

describe("AN APPROVAL OF A VAULT'S SECRET RUN", () => {
  const VAULT = 'd4'.repeat(32) as Hex;
  const secret = {
    kind: 'vault-secret' as const,
    vault: VAULT,
    secret: `${'5c'.repeat(31)}00`,
    readers: READERS.map((r) => r.seat),
    opensAt: '100',
    closesAt: '200'
  };
  const madeRun = secretRunOf(
    { vault: vaultCircuits, account: pureCircuits },
    { vault: VAULT, secret: secret.secret as Hex, readers: READERS }
  );
  const payload = toHex(pureCircuits.runPayload(fromHex(madeRun.root), madeRun.payees, 100n, 200n, 0n));
  it('IS BUILT ONLY FOR THE RUN MADE AGAIN HERE FROM THE SECRET, THE VAULT AND ITS READERS', () => {
    /* RED WHEN: the secret run made again here is refused. */
    expect(check(secret, payload)).not.toThrow();
    /* RED WHEN: a proposal over any other run - another secret, vault, reader or window - is approved as this one. */
    expect(check({ ...secret, secret: `${'5d'.repeat(31)}00` }, payload)).toThrow(/is not what this device rebuilt/);
    expect(check({ ...secret, vault: 'd5'.repeat(32) }, payload)).toThrow(/is not what this device rebuilt/);
    expect(check({ ...secret, readers: secret.readers.slice(0, 1) }, payload)).toThrow(
      /is not what this device rebuilt/
    );
    expect(check({ ...secret, closesAt: '201' }, payload)).toThrow(/is not what this device rebuilt/);
    /* RED WHEN: a payroll run's payload passes as a vault's secret run: no secret makes a payroll run's root. */
    expect(check(secret, payloadOf(made()))).toThrow(/is not what this device rebuilt/);
    /* RED WHEN: a secret run is taken as made again where the page cannot make one. */
    expect(check(secret, payload, chain(), { ...deps, secretRun: undefined })).toThrow(
      /cannot make a vault's secret run again/
    );
  });

  it('A RUN REPLACING THE SECRET IS BUILT ONLY OVER THE COMMITMENT IT REPLACES', () => {
    const previous = '9c'.repeat(32);
    const replacing = secretRunOf(
      { vault: vaultCircuits, account: pureCircuits },
      { vault: VAULT, secret: secret.secret as Hex, readers: READERS, previous }
    );
    const replacingPayload = toHex(pureCircuits.runPayload(fromHex(replacing.root), replacing.payees, 100n, 200n, 0n));
    /* RED WHEN: the run made again here drops the commitment it replaces, so no replacement is ever approved. */
    expect(check({ ...secret, previous }, replacingPayload)).not.toThrow();
    /* RED WHEN: a run over another commitment, or a first secret's run, passes for this replacement. */
    expect(check({ ...secret, previous: '9d'.repeat(32) }, replacingPayload)).toThrow(
      /is not what this device rebuilt/
    );
    expect(check(secret, replacingPayload)).toThrow(/is not what this device rebuilt/);
  });
});
