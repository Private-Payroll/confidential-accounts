import { readFileSync } from 'node:fs';

import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { believeAll } from '../../../../packages/web-shared/src/company-view.test-support.js';
import type * as invitationByCodeModule from '../../../../packages/web-shared/src/invitation-by-code.js';
import type * as invitationOnDeviceModule from '../../../../packages/web-shared/src/invitation-on-device.js';
import type * as invitationTakenOnDeviceModule from '../../../../packages/web-shared/src/invitation-taken-on-device.js';
import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import type * as signerByLinkModule from '../../../../packages/web-shared/src/signer-by-link.js';
import type { DirectoryHere } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type * as waitingSignerWithdrawnModule from '../../../../packages/web-shared/src/waiting-signer-withdrawn.js';
import type { Hex } from '../../../../src/core/crypto.js';
import type * as invitationModule from '../../../../src/core/invitation.js';
import type { Inviter } from '../../../../src/core/invitation.js';
import { inboxPublicKey, sealToInbox } from '../../../../src/core/sealed-records.js';
import type { PendingSigner } from '../../../../src/core/types.js';
import { aSealedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import { sealedProposalFor } from '../../../../src/testing/sealed-records.js';
import type * as nothingSecretCrossesModule from '../keyring/nothing-secret-crosses.js';
import {
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectoryWith,
  aKeyringReading,
  aStepContext,
  judgesServing,
  rosterReadsServing
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { type Held, type StepContext, StepRefused, type Words } from './definition.js';
import type * as inviteModule from './invite.js';
import { viewOverItsApi } from './step-views.test-support.js';
import type * as upkeepModule from './upkeep.js';

// What each waiting-signer action and a re-issued invitation hand the shared code (stood in here) is pinned: the
// wallet's own reads, this wallet's seat, what only the window shows, and the words of every stop.

/** One field of a value of unknown shape, or undefined where it is not an object. */
const fieldIn = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined;

const t = vi.hoisted(() => ({
  calls: [] as string[],
  withdrawalReads: null as null | ((...a: unknown[]) => Promise<unknown>),
  withdraw: null as null | ((...a: unknown[]) => Promise<unknown>),
  reissue: null as null | ((...a: unknown[]) => Promise<unknown>),
  take: null as null | ((...a: unknown[]) => Promise<unknown>),
  addByCode: null as null | ((...a: unknown[]) => Promise<unknown>),
  raise: null as null | ((...a: unknown[]) => Promise<unknown>),
  watched: [] as string[],
  offer: null as unknown
}));
vi.mock('../../../../packages/web-shared/src/waiting-signer-withdrawn.js', async (real) => ({
  ...(await real<typeof waitingSignerWithdrawnModule>()),
  withdrawalReadsHere: (...a: unknown[]) => {
    t.calls.push('withdrawal-reads');
    return t.withdrawalReads!(...a);
  },
  withdrawWaitingSignerHere: (...a: unknown[]) => {
    t.calls.push('withdraw');
    return t.withdraw!(...a);
  }
}));
vi.mock('../../../../packages/web-shared/src/invitation-on-device.js', async (real) => ({
  ...(await real<typeof invitationOnDeviceModule>()),
  reissueInvitationHere: (...a: unknown[]) => {
    t.calls.push('reissue');
    return t.reissue!(...a);
  }
}));
vi.mock('../../../../packages/web-shared/src/invitation-taken-on-device.js', async (real) => ({
  ...(await real<typeof invitationTakenOnDeviceModule>()),
  takeTheReissueHere: (...a: unknown[]) => {
    t.calls.push('take');
    return t.take!(...a);
  }
}));
vi.mock('../../../../packages/web-shared/src/invitation-by-code.js', async (real) => ({
  ...(await real<typeof invitationByCodeModule>()),
  addSignerFromCodeHere: (...a: unknown[]) => {
    t.calls.push('add-by-code');
    return t.addByCode!(...a);
  }
}));
vi.mock('../../../../packages/web-shared/src/signer-by-link.js', async (real) => ({
  ...(await real<typeof signerByLinkModule>()),
  seatSignerOnDevice: (...a: unknown[]) => {
    t.calls.push('raise');
    return t.raise!(...a);
  }
}));
vi.mock('../../../../src/core/invitation.js', async (real) => ({
  ...(await real<typeof invitationModule>()),
  openOffer: () => t.offer
}));
vi.mock('../keyring/nothing-secret-crosses.js', async (real) => ({
  ...(await real<typeof nothingSecretCrossesModule>()),
  watchFor: (secret: string) => {
    t.watched.push(String(secret));
  }
}));
/* This wallet's seat, as it invites: its role read from the directory, and the inviter record the person's wallet checks. */
const SEAT = Object.freeze({
  signingSecret: '01'.repeat(32),
  held: { role: 'admin', retired: false, rights: { every: true } },
  committeeKey: { tag: 'schnorr', value: 'c1'.repeat(32) },
  statement: { seat: 'aa'.repeat(32) },
  opening: { publicKey: 'o1'.repeat(32) }
});
vi.mock('./invite.js', async (real) => ({
  ...(await real<typeof inviteModule>()),
  invitingSeatOf: async () => {
    t.calls.push('seat');
    return SEAT;
  }
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof upkeepModule>();
  return {
    ...actual,
    upkeepSteps: (company: { reach: (c: unknown) => Promise<unknown>; renew: () => void }) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: unknown) => {
          t.calls.push('upkeep-first');
          await company.reach(c);
          company.renew();
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: unknown) => {
          t.calls.push('upkeep-last');
          await company.reach(c);
        }
      }
    })
  };
});

const { withdrawWaitingSignerAction, WITHDRAW_STATE } = await import('./withdraw-waiting-signer.js');
const { reissueInvitationAction, REISSUE_STATE } = await import('./reissue-invitation.js');
const { takeReissueAction, TAKE_REISSUE_STATE } = await import('./take-reissue.js');
const { addSignerByCodeAction, ADD_BY_CODE_STATE } = await import('./add-signer-by-code.js');
const { raiseWaitingSignerAction } = await import('./raise-waiting-signer.js');
const { SeatMayNotInvite, InvitationRefused } =
  await import('../../../../packages/web-shared/src/invitation-on-device.js');
const { CodeNotTaken } = await import('../../../../packages/web-shared/src/invitation-by-code.js');
const { InvitationNotBound } = await import('../../../../packages/web-shared/src/company-change-on-device.js');
const { kindKeyOf } = await import('../../../../src/midnight/records-held.js');
const { invitationIdOf } = await import('../../../../src/core/invitation.js');

const secret = newSecret();
const identity = identityFromSecret(secret);
const HELD: Held = { identity, secret };
const LABEL = drawCompanyLabel();
const ACCOUNT = 'c0'.repeat(32);
const KEY = '11'.repeat(32) as Hex;
const LEAF = 'aa'.repeat(32);
const THEIR_LEAF = 'bb'.repeat(32);
const SCOPE = 'dd'.repeat(32);
const WORDS: Record<string, string> = JSON.parse(readFileSync(new URL('../locales/en.json', import.meta.url), 'utf8'));
const BASE = { record: 'acc_1', company: LABEL, account: ACCOUNT };
const intent = (name: ActIntent['name'], fields: Record<string, string>): ActIntent => ({ name, fields });
/* A seat that invited this one and has since left the company. */
const INVITER_LEFT: Inviter = {
  committeeKey: { tag: 'schnorr', value: 'c4'.repeat(32) },
  statement: {
    account: ACCOUNT,
    signingKey: '0a'.repeat(32),
    wrappingKey: '0b'.repeat(32),
    seat: 'ff'.repeat(32),
    signature: '0c'.repeat(64)
  },
  opening: {
    publicKey: '05'.repeat(32),
    scope: SCOPE,
    blinding: '03'.repeat(32),
    salt: '06'.repeat(32),
    walletKey: { tag: 'schnorr', value: '07'.repeat(32) }
  }
};
/* The company's anchored records name no proposal, so the proposals the service lists are read whole. */
const NO_SEAT_HERE = await aDirectoryWith('acc_1', []);
const HERE: DirectoryHere = {
  ...NO_SEAT_HERE,
  records: {
    ...NO_SEAT_HERE.records,
    history: new Map(),
    notYetAnchored: [],
    asked: { records: new Set(), kinds: new Set([kindKeyOf({ store: 'proposal', kind: 'proposal' })]) }
  },
  holders: { ...holdersAdopting([]), seats: [LEAF, THEIR_LEAF], account: accountAddressFrom(ACCOUNT) }
};
const PROPOSALS = [sealedProposalFor('acc_1', KEY, { id: 'prp_one', chainId: 'aa'.repeat(32), salt: 'bb'.repeat(32) })];
/** A request waiting for a seat, sealed to the company as the person's device sealed it. */
const waitingFor = (opening: unknown) => ({
  id: 'sgn_wes',
  userId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  sealed: sealToInbox({ name: 'Wes', opening }, inboxPublicKey(KEY, 'acc_1'))
});
let pending: PendingSigner[] = [];
let served: unknown = PROPOSALS;
const COMPANY_KEYS = aCompanyKeyHere();
const reachOf = (): CompanyReach =>
  viewOverItsApi(
    aCompanyReachServing({
      accountId: 'acc_1',
      label: LABEL,
      account: accountAddressFrom(ACCOUNT),
      leaf: LEAF,
      companyKey: KEY,
      companyKeys: COMPANY_KEYS,
      seat: {
        signerId: 's1',
        signingSecret: '01'.repeat(32),
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: '0e'.repeat(32)
      },
      api: async (path: string) => {
        t.calls.push(`GET ${path}`);
        return path === '/api/accounts/acc_1/proposals' ? served : [];
      },
      holders: async () => ({ ...holdersAdopting([]), seats: [LEAF], account: accountAddressFrom(ACCOUNT) }),
      judges: judgesServing({
        directoryHereFor: () => async () => HERE,
        filingJudgeFor: () => believeAll,
        leavesFor: () => async () => [],
        rosterReadsFor: () =>
          rosterReadsServing({
            filings: async () => [],
            leaves: async () => [],
            invitedSeats: async () => ({})
          })
      }),
      sealed: { ...aSealedAccount('acc_1', []), pendingSigners: pending },
      roster: async () => ({ ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL), notBelieved: [], refused: [] }),
      builder: aWorkerAnswering({
        roundsOnChain: async () => ({}),
        accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: 1_000, ttl: null })
      })
    })
  );
let kept: Keyring = { accounts: {} };
const ctxOf = (i: ActIntent, person: string | null = 'usr_a') => {
  const told: Readonly<Record<string, string | number>>[] = [];
  const shown: Words[] = [];
  const called: string[] = [];
  const ctx = aStepContext({
    intent: i,
    person,
    held: { identity, secret, account: 0 },
    steps: 4,
    relay: async () => {
      throw new Error('these actions send through their calls, never a bare relay');
    },
    call: async (method: string, path: string) => {
      called.push(`${method} ${path}`);
      return { status: 200, body: { offer: {} } };
    },
    tell: (x) => {
      told.push(x);
    },
    show: (w) => {
      shown.push(w);
    },
    keys: kept,
    keyring: aKeyringReading(
      () => kept,
      async (f) => {
        kept = f(kept);
      }
    )
  });
  return { ctx, told, shown, called };
};
const REACH = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: async () => undefined,
  commitments: async () => ({ inviteAddressOf: () => 'ee'.repeat(32) as Hex }),
  reachFor: async () => reachOf()
};
const run = async (
  a: { steps: (i: ActIntent) => readonly { run: (c: StepContext) => Promise<void> }[] },
  i: ActIntent,
  ctx: StepContext
): Promise<void> => {
  for (const step of a.steps(i)) await step.run(ctx);
};
const refusedWith = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  );
  expect(e).toBeInstanceOf(StepRefused);
  if (!(e instanceof StepRefused)) throw new Error(`expected a StepRefused, and got ${String(e)}`);
  return e.words.key;
};

beforeEach(() => {
  t.calls.length = 0;
  t.watched.length = 0;
  pending = [];
  served = PROPOSALS;
  kept = { accounts: {} };
});

describe('A PERSON WAITING FOR A SEAT IS WITHDRAWN FROM THE WALLET', () => {
  const WITHDRAW = intent('withdraw-waiting-signer', { ...BASE, signer: 'sgn_wes', personName: 'Wes' });
  const READS = { sealed: {}, proposals: PROPOSALS, onTheChain: [LEAF], openOnTheChain: [] };

  it('judges the withdrawal on the proposals the wallet reads open on the chain itself, then withdraws with its seat', async () => {
    let readWith: unknown[] = [];
    let withdrawnWith: unknown[] = [];
    t.withdrawalReads = async (...a) => {
      readWith = a;
      return READS;
    };
    t.withdraw = async (...a) => {
      withdrawnWith = a;
    };
    const { ctx, told } = ctxOf(WITHDRAW);
    await run(withdrawWaitingSignerAction(REACH), WITHDRAW, ctx);
    /* RED WHEN: the withdrawal is judged on proposals the chain holds open as the service says, not as this wallet reads the chain. */
    expect(typeof fieldIn(readWith[0], 'roundsOnChain')).toBe('function');
    const chainTime = fieldIn(readWith[0], 'chainTime');
    if (typeof chainTime !== 'function') throw new Error('the reads carry no chain time');
    expect(await chainTime()).toBe(1_000);
    expect(readWith.slice(2)).toEqual(['acc_1', COMPANY_KEYS, 'sgn_wes']);
    /* RED WHEN: what the wallet read is not what the withdrawal is judged on, or another seat than this wallet's signs it. */
    expect(withdrawnWith[1]).toBe(SEAT);
    expect(withdrawnWith.slice(2, 4)).toEqual(['sgn_wes', READS]);
    /* RED WHEN: the request is withdrawn without being held to the name the person was shown, so a page can show one person and withdraw another. */
    expect(withdrawnWith[5]).toBe('Wes');
    expect(t.calls.filter((c) => !c.startsWith('GET'))).toEqual([
      'upkeep-first',
      'seat',
      'withdrawal-reads',
      'withdraw',
      'upkeep-last'
    ]);
    expect(told).toEqual([{ state: WITHDRAW_STATE.withdrawn }]);
  });

  it('a chain it cannot read, a seat that may not withdraw, or a service that refuses withdraws nobody, each said in its own words', async () => {
    t.withdrawalReads = async () => {
      throw new Error('the indexer did not answer');
    };
    t.withdraw = async () => {
      throw new Error('never reached');
    };
    /* RED WHEN: a chain not read lets the withdrawal go ahead as if no proposal could still seat them. */
    expect(await refusedWith(run(withdrawWaitingSignerAction(REACH), WITHDRAW, ctxOf(WITHDRAW).ctx))).toBe(
      'act.withdraw-waiting-signer.why.chain-unread'
    );
    expect(t.calls).not.toContain('withdraw');
    t.withdrawalReads = async () => READS;
    t.withdraw = async () => {
      throw new SeatMayNotInvite('Your role on this company may not file a proposal.');
    };
    expect(await refusedWith(run(withdrawWaitingSignerAction(REACH), WITHDRAW, ctxOf(WITHDRAW).ctx))).toBe(
      'act.withdraw-waiting-signer.why.may-not'
    );
    t.withdraw = async () => {
      throw new InvitationRefused(409, 'seated-on-the-chain', 'that person has already taken their seat');
    };
    expect(await refusedWith(run(withdrawWaitingSignerAction(REACH), WITHDRAW, ctxOf(WITHDRAW).ctx))).toBe(
      'act.withdraw-waiting-signer.why.refused'
    );
    expect(
      await withdrawWaitingSignerAction(REACH).check(
        intent('withdraw-waiting-signer', { ...BASE, personName: 'Wes' }),
        HELD
      )
    ).toEqual({ key: 'act.withdraw-waiting-signer.why.not-a-signer' });
  });
});

describe("A SIGNER'S INVITATION IS SENT AGAIN FROM THE WALLET, AND KEPT IN THE WALLET OF THE PERSON IT IS FOR", () => {
  const REISSUE = intent('reissue-invitation', { ...BASE, leaf: THEIR_LEAF, personName: 'Lee' });

  it('the link is made and watched in the wallet, shown in its window only, and never told to the page', async () => {
    let with_: unknown[] = [];
    t.reissue = async (...a) => {
      with_ = a;
      return { link: `https://app.example/join/x#${String(fieldIn(a[5], 'token'))}`, id: 'inv_1' };
    };
    const { ctx, told, shown } = ctxOf(REISSUE);
    await run(reissueInvitationAction(REACH), REISSUE, ctx);
    const token = String(fieldIn(with_[5], 'token'));
    /* RED WHEN: the token is made anywhere but in this wallet, or crosses to the page unwatched. */
    expect(token).toMatch(/^[0-9a-f]{64}$/u);
    expect(t.watched).toContain(token);
    /* RED WHEN: the invitation is sent again for another seat, or judged on seats the company's records were not read against. */
    expect(fieldIn(with_[2], 'leaf')).toBe(THEIR_LEAF);
    expect(fieldIn(with_[2], 'onTheChain')).toEqual([LEAF, THEIR_LEAF]);
    expect(fieldIn(with_[2], 'proposals')).toEqual(PROPOSALS);
    expect(with_[1]).toBe(SEAT);
    /* RED WHEN: the page is told the link, which opens the person's invitation. */
    expect(JSON.stringify(told)).not.toContain(token);
    expect(told).toEqual([{ state: REISSUE_STATE.reissued }]);
    expect(shown.map((s) => s.key)).toEqual(['act.reissue-invitation.over.link']);
    expect(String(shown[0]!.values!['link'])).toContain(token);
  });

  it('names the person the link is for as the invitation it signs again names them, not as the page does', async () => {
    t.reissue = async () => ({ link: 'https://app.example/join/x#00', id: 'inv_1', name: 'Ann' });
    const { ctx, shown } = ctxOf(REISSUE);
    await run(reissueInvitationAction(REACH), REISSUE, ctx);
    /* RED WHEN: the window says to send the link to the person the page named, when the invitation it opens is another person's. */
    expect(shown[0]!.values!['name']).toBe('Ann');
  });

  it('a re-issue the shared code refuses is said in its words, and a seat that is not named is refused before anything is read', async () => {
    t.reissue = async () => {
      throw new SeatMayNotInvite("Your seat is not one the company's account holds now.");
    };
    expect(await refusedWith(run(reissueInvitationAction(REACH), REISSUE, ctxOf(REISSUE).ctx))).toBe(
      'act.reissue-invitation.why.not-made'
    );
    expect(
      await reissueInvitationAction(REACH).check(
        intent('reissue-invitation', { ...BASE, leaf: 'not a seat', personName: 'Lee' }),
        HELD
      )
    ).toEqual({ key: 'act.reissue-invitation.why.not-a-seat' });
  });

  const TAKE = intent('take-reissue', { ...BASE, token: 'ab'.repeat(32) });
  const offerFor = (over: Record<string, unknown> = {}) => ({
    offer: {
      company: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      expiresAt: Date.now() + 60_000,
      for: { kind: 'reissue' },
      ...over
    }
  });
  const INVITER = { committeeKey: { tag: 'schnorr', value: 'c2'.repeat(32) }, statement: { seat: LEAF }, opening: {} };
  const INVITED = { terms: { leaf: LEAF }, signedBy: 'c3'.repeat(32), signature: '00'.repeat(64) };

  it('is kept for the person signed in and the seat these saved keys hold, as who invited them, in the seat and in an entry still owed', async () => {
    t.offer = offerFor();
    let mine: unknown = null;
    let chain: unknown = null;
    t.take = async (_o, m, _p, c, keep) => {
      mine = m;
      chain = c;
      if (typeof keep !== 'function') throw new Error('the take was handed nothing to keep with');
      await keep({ inviter: INVITER, invited: INVITED });
    };
    /* The seat these saved keys hold was invited by a seat that has since left. */
    const leftEntry = INVITER_LEFT.statement;
    kept = {
      accounts: {
        acc_1: {
          signerId: 's1',
          signingSecret: '01'.repeat(32),
          wrappingSecret: '02'.repeat(32),
          blinding: '03'.repeat(32),
          invitedBy: INVITER_LEFT
        }
      },
      directoryEntriesOwed: {
        acc_1: {
          person: 'usr_a',
          company: LABEL,
          signed: { committeeKey: INVITER_LEFT.committeeKey, entry: leftEntry }
        }
      }
    };
    const { ctx, told, called } = ctxOf(TAKE);
    await run(takeReissueAction(REACH), TAKE, ctx);
    /* RED WHEN: a re-issue is taken for whoever the page names, or for a seat these saved keys do not hold. */
    expect(mine).toEqual({ accountId: 'acc_1', person: 'usr_a', seat: LEAF, companyKeys: COMPANY_KEYS });
    /* RED WHEN: the re-issue's inviter is judged against seats other than the ones this wallet read the chain to hold. */
    expect(chain).toEqual([LEAF, THEIR_LEAF]);
    /* RED WHEN: the wallet keeps the old inviter, so it still keeps no account on a seat the company holds. */
    expect(fieldIn(fieldIn(fieldIn(kept, 'accounts'), 'acc_1'), 'invitedBy')).toEqual(INVITER);
    expect(fieldIn(fieldIn(fieldIn(kept, 'accounts'), 'acc_1'), 'invited')).toEqual(INVITED);
    /* RED WHEN: an entry still owed is filed later under the invitation of the inviter who left. */
    expect(fieldIn(fieldIn(fieldIn(kept, 'directoryEntriesOwed'), 'acc_1'), 'invited')).toEqual(INVITED);
    /* RED WHEN: taking a re-issue sends anything; it only reads the offer under its own link. */
    expect(called).toEqual([`GET /api/invites/${invitationIdOf('ab'.repeat(32) as Hex)}/offer`]);
    expect(told).toEqual([{ state: TAKE_REISSUE_STATE.kept }]);
  });

  it("stops when the service's answer is not a list of the company's proposals, so nothing is kept", async () => {
    served = [{ id: 'prp_one', accountId: 'acc_1' }];
    t.offer = offerFor();
    t.take = async () => {
      throw new Error('never reached');
    };
    /* RED WHEN: a proposal the service served with fields missing is read on as a whole one. */
    expect(await refusedWith(run(takeReissueAction(REACH), TAKE, ctxOf(TAKE).ctx))).toBe(
      'act.take-reissue.why.not-read'
    );
  });

  it('an offer for another company, one that re-issues nothing, or nobody signed in keeps nothing', async () => {
    t.take = async () => {
      throw new Error('never reached');
    };
    t.offer = offerFor({ company: 'acc_2' });
    /* RED WHEN: a re-issue for another company is kept against this one. */
    expect(await refusedWith(run(takeReissueAction(REACH), TAKE, ctxOf(TAKE).ctx))).toBe(
      'act.take-reissue.why.another-company'
    );
    t.offer = offerFor({ for: { kind: 'signer' } });
    expect(await refusedWith(run(takeReissueAction(REACH), TAKE, ctxOf(TAKE).ctx))).toBe(
      'act.take-reissue.why.not-a-reissue'
    );
    t.offer = offerFor();
    /* RED WHEN: a re-issue is kept with nobody signed in to hold it to. */
    expect(await refusedWith(run(takeReissueAction(REACH), TAKE, ctxOf(TAKE, null).ctx))).toBe(
      'act.take-reissue.why.no-person'
    );
    expect(t.calls).not.toContain('take');
  });
});

describe('A SIGNER IS ADDED FROM THEIR CODE, AND A PERSON WAITING IS PROPOSED, FROM THE WALLET', () => {
  const CODE = intent('add-signer-by-code', { ...BASE, code: '  mnjoin1.abc  ', personName: 'Gil', role: 'admin' });

  it("files the request from the code with this wallet's seat, and shows the fingerprint to compare in its window only", async () => {
    let with_: unknown[] = [];
    t.addByCode = async (...a) => {
      with_ = a;
      return { id: 'sgn_gil', fingerprint: 'FP-1234' };
    };
    const { ctx, told, shown } = ctxOf(CODE);
    await run(addSignerByCodeAction({ ...REACH, leafOf: async () => 'CC'.repeat(32) }), CODE, ctx);
    expect(with_[1]).toBe(SEAT);
    expect(with_.slice(2, 4)).toEqual(['mnjoin1.abc', { name: 'Gil', role: 'admin' }]);
    /* RED WHEN: the leaf a code's opening makes is not read through this wallet's own reader of the account. */
    const leavesOf = with_[5];
    if (typeof leavesOf !== 'function') throw new Error('the add was handed no reader of leaves');
    expect(await leavesOf([{}])).toEqual(['cc'.repeat(32)]);
    /* RED WHEN: the fingerprint to compare is told to the page instead of shown in the wallet's own window. */
    expect(told).toEqual([{ state: ADD_BY_CODE_STATE.filed, signer: 'sgn_gil' }]);
    expect(shown).toEqual([
      { key: 'act.add-signer-by-code.over.fingerprint', values: { name: 'Gil', fingerprint: 'FP-1234' } }
    ]);
  });

  it('a code the shared code refuses, or a role no signer holds, adds nobody, each said in its words', async () => {
    t.addByCode = async () => {
      throw new CodeNotTaken('This code does not carry an address its wallet signed for the seat.');
    };
    expect(await refusedWith(run(addSignerByCodeAction(REACH), CODE, ctxOf(CODE).ctx))).toBe(
      'act.add-signer-by-code.why.not-taken'
    );
    expect(
      await addSignerByCodeAction(REACH).check(
        intent('add-signer-by-code', { ...BASE, code: 'mnjoin1.abc', personName: 'Gil', role: 'owner' }),
        HELD
      )
    ).toEqual({ key: 'act.add-signer-by-code.why.no-role' });
  });

  const RAISE = intent('raise-waiting-signer', { ...BASE, signer: 'sgn_wes', personName: 'Wes', readOut: ' FP-1234 ' });

  it("raises the seat at the rights the person's own seat was made with, naming this wallet's seat as who invited them", async () => {
    pending.push(waitingFor({ scope: SCOPE.toUpperCase() }));
    let input: unknown = null;
    t.raise = async (_doors, i) => {
      input = i;
      return { state: 'waiting-for-approvals', round: null };
    };
    const { ctx, told } = ctxOf(RAISE);
    await run(raiseWaitingSignerAction(REACH), RAISE, ctx);
    /* RED WHEN: the seat is raised at rights the page chose, rather than the ones the person's own seat was made with. */
    expect(fieldIn(input, 'invite')).toEqual({ scope: SCOPE });
    /* RED WHEN: the proposal names no inviter, so a person added from a code has nobody their wallet can keep the account on. */
    expect(fieldIn(input, 'inviter')).toEqual({
      committeeKey: SEAT.committeeKey,
      statement: SEAT.statement,
      opening: SEAT.opening
    });
    expect([fieldIn(input, 'signerId'), fieldIn(input, 'readOut'), fieldIn(input, 'companyKeys')]).toEqual([
      'sgn_wes',
      'FP-1234',
      COMPANY_KEYS
    ]);
    expect(told).toEqual([{ state: 'waiting-for-approvals' }]);
  });

  it('a request no longer waiting, or one carrying no address its wallet signed, raises nothing, with words to withdraw it', async () => {
    t.raise = async () => {
      throw new InvitationNotBound("This person's seat request does not carry an address their own wallet signed.");
    };
    /* RED WHEN: a person no longer waiting is raised anyway. */
    expect(await refusedWith(run(raiseWaitingSignerAction(REACH), RAISE, ctxOf(RAISE).ctx))).toBe(
      'act.raise-waiting-signer.why.not-waiting'
    );
    pending.push(waitingFor({ scope: SCOPE }));
    expect(await refusedWith(run(raiseWaitingSignerAction(REACH), RAISE, ctxOf(RAISE).ctx))).toBe(
      'act.raise-waiting-signer.why.not-raised'
    );
    expect(WORDS['act.raise-waiting-signer.why.not-raised']).toMatch(/withdraw it/u);
  });
});

describe("EVERY WORD THESE ACTIONS SAY IS IN THE WALLET'S OWN WORDS", () => {
  it('names every headline, line, check, step and refusal each action can give', () => {
    const files = [
      'withdraw-waiting-signer',
      'reissue-invitation',
      'take-reissue',
      'add-signer-by-code',
      'raise-waiting-signer'
    ];
    const seatWords = [
      'not-a-company',
      'no-saved-keys',
      'no-seat',
      'seat-not-held',
      'not-on-chain',
      'roster-not-opened'
    ];
    for (const f of files) {
      const code = readFileSync(new URL(`./${f}.ts`, import.meta.url), 'utf8');
      const keys = [...code.matchAll(/'(act\.[a-z-]+\.[a-z-]+\.[a-z-]+|act\.[a-z-]+\.headline)'/gu)].map((m) => m[1]!);
      const whys = [...code.matchAll(/why\('([a-z-]+)'/gu)].map((m) => `act.${f}.why.${m[1]}`);
      /* RED WHEN: an action can stop or show a line the wallet has no words for. */
      for (const k of [...keys, ...whys, ...seatWords.map((w) => `act.${f}.why.${w}`)])
        expect(WORDS[k], k).toBeTypeOf('string');
    }
  });
});
