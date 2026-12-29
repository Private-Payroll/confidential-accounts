import type { ActEnded, KeptOver } from 'midnight-identity/profile/channel';
import { toHex } from 'vaults-core/core/crypto.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import {
  type Keyring,
  openKeyring,
  type PendingSeat,
  sealKeyring,
  withPendingSeat
} from 'vaults-web-shared/keyring-blob.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { KeyringMark } from '../keyring/keyring-marks.js';
import { keyringSealKeyFor } from '../keyring/seal-key.js';
import { seatAt } from '../keyring/seat-at.js';
import {
  aChainServing,
  anActingChannel,
  anActRequest,
  endedInto,
  intent,
  nothingElse
} from './a-company-reach.test-support.js';
import {
  ACCOUNT,
  company,
  holdersOf,
  identity,
  LABEL,
  LEAF,
  reachWith,
  resetTheSteps,
  SEAT,
  secret,
  t,
  THE_WALLETS_BUILDER,
  upkeepSteps,
  WALLETS_INDEXER
} from './a-seat-action-over-its-shared-steps.test-support.js';
import type { StepContext } from './definition.js';
import { runAction } from './run.js';
import { admissionEnded } from './seat-invited-pinned.js';

/* A seat kept for an invitation nobody took leaves the saved keys once it can no longer be taken, by the upkeep of an
 * act on its company, run here by the wallet's own runner over saved keys sealed as the page hands them. */

const DAY = 86_400_000;
const OFFER_ENDS = Date.UTC(2026, 0, 15);
/** The first time a seat may go: a proposal raised as its offer ended has run out, and a day has passed. */
const LONG_OVER = OFFER_ENDS + 8 * DAY + 1;
const PROPOSAL = '77'.repeat(32);
const ALL = MidnightCommitments.allVaults();
const MADE = seatAt(identity, LABEL, 1, ALL, MidnightCommitments);
const OTHER = seatAt(identity, LABEL, 2, ALL, MidnightCommitments);

const invited = {
  terms: {
    company: 'acc_1',
    invitation: '61'.repeat(32),
    person: 'adr_00000000000000000000',
    name: 'dee',
    role: 'admin' as const,
    invite: { address: '62'.repeat(32), salt: '63'.repeat(32), scope: ALL },
    proposal: PROPOSAL
  },
  signedBy: '64'.repeat(32),
  signature: '65'.repeat(64)
};
const joining = {
  invitation: '61'.repeat(32),
  acceptance: '66'.repeat(32),
  inbox: '67'.repeat(32),
  label: LABEL,
  account: ACCOUNT,
  offer: {
    kind: 'signer' as const,
    name: 'dee',
    role: 'admin' as const,
    seat: { nonce: '68'.repeat(32), secret: '69'.repeat(32) },
    invited,
    byAddress: { address: 'mn_shield-addr_undeployed1dee', proposalSalt: '6a'.repeat(32) }
  },
  confirmed: true as const,
  expiresAt: OFFER_ENDS
};
const KEPT: PendingSeat = {
  accountId: 'acc_1',
  signingPublicKey: MADE.signingPublicKey,
  signingSecret: MADE.signingSecret,
  wrappingSecret: MADE.wrappingSecret,
  blinding: MADE.blinding,
  scope: MADE.scope,
  invited,
  seat: 1,
  joining
};

interface Now {
  /** Seats kept beside `kept`. */
  readonly more?: readonly PendingSeat[];
  /** What this device's own clock says. */
  readonly clock?: number;
  readonly kept?: PendingSeat;
  /** Seats the saved keys hold beside this company's own. */
  readonly accounts?: Keyring['accounts'];
  /** The newest block's time; an error where it cannot be read. */
  readonly at?: number | Error;
  /** The seats the account holds; an error where they cannot be read. */
  readonly seats?: readonly string[] | Error;
  /** The leaf the invitation's proposal seated; an error where that cannot be read, undefined where it is not answered. */
  readonly took?: string | null | Error | undefined;
  readonly olderCopy?: boolean;
  /** What the page answers the `n`th copy of the saved keys handed to it; kept unless a case says. */
  readonly page?: (n: number) => KeptOver | Promise<KeptOver>;
  /** The act whose end looks for the seat: an upkeep, unless it is the admission of another seat. */
  readonly admission?: true;
  readonly stop?: AbortSignal;
  /** A registry entry the act names owed, written after its steps. */
  readonly owed?: (c: StepContext) => Promise<void>;
}

/** One act's last upkeep step over saved keys keeping `now.kept`: how it ended, what it read, and the seats kept after. */
const afterAnAct = async (now: Now = {}) => {
  const kept = now.kept ?? KEPT;
  if (now.clock !== undefined) vi.setSystemTime(now.clock);
  const keys = [kept, ...(now.more ?? [])].reduce(withPendingSeat, {
    accounts: { acc_1: SEAT, ...now.accounts },
    counter: 1
  });
  const asked = anActRequest(intent('set-recovery-window', {}), Date.now() + 600_000);
  const key = toHex(keyringSealKeyFor(identity, { requester: asked.requester, person: 'usr_a' }));
  const { sealed } = sealKeyring(keys, key);
  let seen: KeyringMark | null = now.olderCopy === true ? { counter: 9, digest: 'ab'.repeat(32), under: 2 } : null;
  let page = sealed;
  const writes: number[] = [];
  const reads: string[] = [];
  const told: ActEnded[] = [];
  const answer = <T>(what: string, value: T | Error): T => {
    reads.push(what);
    if (value instanceof Error) throw value;
    return value;
  };
  const took = 'took' in now ? now.took : null;
  const reach = reachWith({
    holders: async () => holdersOf([LEAF], []),
    builder: {
      ...THE_WALLETS_BUILDER,
      accountPresence: async () => ({
        held: true,
        blockHeight: 9,
        blockTime: answer('time', now.at ?? LONG_OVER),
        transactions: [],
        ttl: null
      }),
      invitedSeats: async () => {
        const seated = answer('invitation', took);
        const others = Object.fromEntries((now.more ?? []).map((p) => [p.invited!.terms.proposal!, null]));
        return seated === undefined ? {} : { ...others, [PROPOSAL]: seated };
      }
    },
    chain: aChainServing({
      indexer: WALLETS_INDEXER,
      holders: async () => holdersOf(answer('seats', now.seats ?? [LEAF]), [])
    })
  });
  const end = await runAction({
    definition: {
      headline: 'ask.act.headline',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => [
        {
          title: { key: 'x' },
          run: async (c) => {
            if (now.owed !== undefined) c.registryEntryOwed!(now.owed);
            if (now.admission !== true) return upkeepSteps(company([reach]).doors, {}).last.run(c);
            const { n, signingSecret, wrappingSecret, blinding, scope, leaf, publicKey, salt, walletKey } = OTHER;
            const opening = { publicKey, scope, blinding, walletKey, salt };
            await admissionEnded(
              {
                chain: () => reach.chain,
                builder: () => reach.builder,
                network: 'undeployed',
                commitments: async () => MidnightCommitments,
                retiredSeatKeyOf: nothingElse('the key of a retired seat')
              },
              { ...c, intent: intent('seat-invited', { company: LABEL, account: ACCOUNT, record: 'acc_1' }) },
              'acc_1',
              { n, signingSecret, wrappingSecret, blinding, scope, leaf, opening }
            );
          }
        }
      ]
    },
    request: { ...asked, person: 'usr_a', keyring: { sealed, version: 5 } },
    channel: anActingChannel({
      call: async () => ({ of: 'answered', status: 200, body: {} }),
      keep: async (_at, again, ifVersion): Promise<KeptOver> => {
        writes.push(ifVersion);
        const answered = await (now.page?.(writes.length) ?? { of: 'kept', version: ifVersion + 1 });
        if (typeof answered === 'object') page = again;
        return answered;
      },
      answer: endedInto(told)
    }),
    held: { identity, secret, account: 0 },
    stop: now.stop ?? new AbortController().signal,
    marks: { markOf: () => seen, raise: (_p, m) => void (seen = m) }
  });
  const after = openKeyring(page, key).keyring;
  return { ended: end.ended, told: told[0], reads, writes, pending: Object.keys(after.pendingSeats ?? {}), after };
};
const STAYS = [MADE.signingPublicKey];

describe('A SEAT NEVER TAKEN LEAVES THE SAVED KEYS, AND ONE THAT WAS OR MAY STILL BE TAKEN NEVER DOES', () => {
  beforeEach(resetTheSteps);
  afterEach(() => {
    vi.useRealTimers();
  });

  it('RED WHEN: a seat nobody took is still in the saved keys long after its offer ended', async () => {
    const act = await afterAnAct();
    expect(act.ended).toMatchObject({ ended: 'done' });
    expect(act.pending).toEqual([]);
    expect(act.after.accounts).toEqual({ acc_1: SEAT });
    /* RED WHEN: the seats are read before the block they are judged at, so a seat taken between the two is missed. */
    expect(act.reads[0]).toBe('time');
    expect([...act.reads].sort()).toEqual(['invitation', 'seats', 'time']);
    expect(act.writes).toEqual([5]);
    /* RED WHEN: the saved keys are written before what the company is owed is done. */
    expect(t.order.at(-1)).toBe('anchor');
  });

  it("RED WHEN: a seat the wallet's words do not make again is dropped, with the only copy of its key", async () => {
    const other = 'ab'.repeat(32);
    for (const older of [
      { ...KEPT, signingSecret: other },
      { ...KEPT, wrappingSecret: other },
      { ...KEPT, blinding: other },
      { ...KEPT, seat: 2 },
      { ...KEPT, seat: undefined }
    ]) {
      const act = await afterAnAct({ kept: older });
      expect(act.pending).toEqual(STAYS);
      expect(act.reads).toEqual([]);
      expect(act.ended).toMatchObject({ ended: 'done' });
    }
  });

  it("RED WHEN: a seat is dropped while a proposal raised as its offer ended may still seat it, or with no offer's end kept", async () => {
    const { expiresAt: _notKept, ...noEnd } = joining;
    for (const now of [
      { at: OFFER_ENDS - 1 },
      { at: OFFER_ENDS + 2 * DAY },
      { at: LONG_OVER - 1 },
      { kept: { ...KEPT, joining: noEnd } }
    ]) {
      const act = await afterAnAct(now);
      expect(act.pending).toEqual(STAYS);
      expect(act.writes).toEqual([]);
      /* RED WHEN: who is seated is asked of the chain for a seat that could not go yet. */
      expect(act.reads).toEqual('at' in now ? ['time'] : []);
    }
  });

  it("RED WHEN: a block's time far ahead lets a seat go that this device's own clock still counts", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const aYearAhead = LONG_OVER + 365 * DAY;
    for (const clock of [OFFER_ENDS - 13 * DAY, LONG_OVER - 1]) {
      const act = await afterAnAct({ at: aYearAhead, clock });
      expect(act.pending).toEqual(STAYS);
      expect(act.ended).toMatchObject({ ended: 'done' });
    }
    expect((await afterAnAct({ at: aYearAhead, clock: LONG_OVER })).pending).toEqual([]);
  });

  it('RED WHEN: seats that go together are sealed and handed to the page one by one, or one that stays holds back the rest', async () => {
    const another = (n: number, over: Partial<PendingSeat['joining']> = {}): PendingSeat => {
      const { signingPublicKey, signingSecret, wrappingSecret, blinding } = seatAt(
        identity,
        LABEL,
        n,
        ALL,
        MidnightCommitments
      );
      const its = { ...invited, terms: { ...invited.terms, proposal: String(n).repeat(64) } };
      return {
        ...KEPT,
        signingPublicKey,
        signingSecret,
        wrappingSecret,
        blinding,
        seat: n,
        invited: its,
        joining: { ...joining, ...over }
      };
    };
    const live = another(4, { expiresAt: LONG_OVER });
    const act = await afterAnAct({ more: [another(2), another(3), live] });
    expect(act.pending).toEqual([live.signingPublicKey]);
    expect(act.writes).toEqual([5]);
  });

  it('RED WHEN: a seat that was taken is dropped: its leaf seated at its rights or at all vaults, its invitation used, or the seat saved', async () => {
    const narrow = seatAt(identity, LABEL, 1, '75'.repeat(32), MidnightCommitments);
    const { signingSecret, wrappingSecret, blinding, scope } = MADE;
    for (const now of [
      { seats: [LEAF, MADE.leaf] },
      { kept: { ...KEPT, scope: narrow.scope }, seats: [LEAF, narrow.leaf.toUpperCase()] },
      { kept: { ...KEPT, scope: narrow.scope }, seats: [LEAF, narrow.leafAtAll] },
      { took: MADE.leaf },
      { took: 'ee'.repeat(32) },
      { accounts: { acc_2: { signerId: 'sgn_2', signingSecret, wrappingSecret, blinding, scope } } }
    ]) {
      const act = await afterAnAct(now);
      expect(act.pending).toEqual(STAYS);
      expect(act.writes).toEqual([]);
    }
  });

  it('RED WHEN: a read that fails, or does not answer for the seat, drops it or fails the act', async () => {
    for (const now of [
      { at: new Error('no block') },
      { at: Number.NaN },
      { seats: new Error('no state') },
      { seats: [] },
      { took: new Error('no history') },
      { took: undefined }
    ]) {
      const act = await afterAnAct(now);
      expect(act.pending).toEqual(STAYS);
      expect(act.writes).toEqual([]);
      expect(act.ended).toMatchObject({ ended: 'done', outcome: { upkeep: 'done' } });
    }
  });

  it('RED WHEN: a seat of another company, or of another account under its label, is judged by what this one shows', async () => {
    for (const kept of [
      { ...KEPT, accountId: 'acc_2' },
      { ...KEPT, joining: { ...joining, account: 'c1'.repeat(32) } }
    ]) {
      const act = await afterAnAct({ kept });
      expect(act.pending).toEqual(STAYS);
      expect(act.reads).toEqual([]);
    }
  });

  it('RED WHEN: an act over an older copy of the saved keys, which it may only read, is stopped by a seat it would let go', async () => {
    const act = await afterAnAct({ olderCopy: true });
    expect(act.ended).toMatchObject({ ended: 'done' });
    expect(act.pending).toEqual(STAYS);
  });
});

describe('LETTING A SEAT GO IS THE LAST THING AN ACT DOES, AND NEVER CHANGES HOW IT ENDS', () => {
  beforeEach(() => {
    resetTheSteps();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const never = () => new Promise<KeptOver>(() => undefined);
  const said = () => vi.mocked(console.warn).mock.calls.filter(([w]) => String(w).includes('never taken'));

  it('the page is told of the saved keys without the seat once it kept them so', async () => {
    for (const now of [{}, { admission: true as const }]) {
      const act = await afterAnAct(now);
      expect(act.told).toMatchObject({ ended: 'done', keys: { metadata: { counter: 3, pendingSeats: [] } } });
      expect(act.pending).toEqual([]);
    }
    expect(said()).toEqual([]);
  });

  it('RED WHEN: a page that refuses that write, or never answers it, ends an upkeep or an admission as stopped, or is told what the saved keys hold', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const act of [{}, { admission: true as const }])
      for (const page of [() => 'refused' as const, () => 'unanswered' as const, never]) {
        vi.mocked(console.warn).mockClear();
        const running = afterAnAct({ ...act, page });
        let over = false;
        void running.then(() => (over = true));
        for (let waited = 0; !over && waited < 60; waited += 1) {
          await vi.advanceTimersByTimeAsync(1_000);
          await new Promise((resolve) => setImmediate(resolve));
        }
        /* RED WHEN: a person whose act is done waits on a page that does not answer for as long as an act may run. */
        expect(over).toBe(true);
        const { ended, told, pending, writes } = await running;
        expect(ended).toMatchObject({ ended: 'done' });
        expect(ended).not.toHaveProperty('why');
        expect(told).toEqual(ended);
        /* The page may have written the copy or not, so nothing is said of what the saved keys hold. */
        expect(told).not.toHaveProperty('keys');
        expect(pending).toEqual(STAYS);
        expect(writes).toEqual([5]);
        expect(said()).toEqual([[expect.any(String), expect.any(Error)]]);
      }
  });

  it('RED WHEN: a Stop pressed while the page is silent about that write waits for it, or ends a done act as stopped', async () => {
    const stop = new AbortController();
    const started = Date.now();
    const act = await afterAnAct({
      stop: stop.signal,
      page: () => {
        setTimeout(() => {
          stop.abort();
        }, 0);
        return never();
      }
    });
    expect(act.ended).toMatchObject({ ended: 'done' });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('RED WHEN: a registry entry written after the steps is sealed from a copy the page may already have replaced', async () => {
    let reached = 0;
    const act = await afterAnAct({
      owed: async (c) => {
        await c.keyring!.keep((k) => ({ ...k, paidBy: [LABEL] }));
        reached += 1;
      },
      page: (n) => (n === 1 ? { of: 'kept', version: 6 } : 'refused')
    });
    expect(reached).toBe(1);
    expect(act.writes).toEqual([5, 6]);
    expect(act.after.paidBy).toEqual([LABEL]);
    expect(act.pending).toEqual(STAYS);
    expect(act.ended).toMatchObject({ ended: 'done' });
  });
});
