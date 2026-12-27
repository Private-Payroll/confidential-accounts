import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import type * as SignerByLinkModule from 'vaults-web-shared/signer-by-link.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectoryWith,
  anApprovalReach,
  aStepContext,
  HELD,
  intent as asked,
  judgesServing,
  refusedAs,
  rosterReadsServing,
  WORDS
} from './a-company-reach.test-support.js';
import type { StepContext, Words } from './definition.js';
import { throughTheGate, viewOverItsApi } from './step-views.test-support.js';
import type * as UpkeepModule from './upkeep.js';

/**
 * A signer who joined by a link is approved on the fingerprint the person confirmed, before anything is sent; the
 * shared code that reads and approves the seat is stood in here, and what the act asks of it is pinned.
 */

type SeatRead = typeof SignerByLinkModule.seatByLeafToConfirmHere;
type SeatApproved = typeof SignerByLinkModule.approveSeatByLeafOnDevice;
type SeatToConfirm = Awaited<ReturnType<SeatRead>>;
const t = vi.hoisted(() => ({
  calls: [] as string[],
  read: null as null | SeatRead,
  asked: null as null | Parameters<SeatApproved>[1]
}));
vi.mock('vaults-web-shared/signer-by-link.js', async (real) => ({
  ...(await real<typeof SignerByLinkModule>()),
  seatByLeafToConfirmHere: async (...a: Parameters<SeatRead>) => {
    t.calls.push('read');
    return t.read!(...a);
  },
  approveSeatByLeafOnDevice: async (...[, input]: Parameters<SeatApproved>) => {
    t.calls.push('approve');
    t.asked = input;
    return { state: 'waiting-for-the-invitee', round: null };
  }
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof UpkeepModule>();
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

const { approveProposalAction } = await import('./approve-proposal.js');
const { InvitationNotBound } = await import('vaults-web-shared/company-change-on-device.js');

const LABEL = drawCompanyLabel();
const LEAF = 'ee'.repeat(32);
const CHAIN_ID = 'dd'.repeat(32);
const FINGERPRINT = 'k7q2-m9x4-p3w8';
/** The rights the filed invitation names: not every vault, so the window must show them as named. */
const ONE_VAULT = '09'.repeat(32);
const BY_LEAF = {
  record: 'acc_1',
  company: LABEL,
  account: ACCOUNT,
  proposal: 'prp_abcdefghijkl',
  kind: 'add-signer',
  personName: 'Dee',
  role: 'approver',
  leaf: LEAF
};
const intent = (fields: Readonly<Record<string, string>>): ActIntent => asked('approve-proposal', fields);
const KEYS = aCompanyKeyHere();
type Terms = SeatToConfirm['proposal']['invited']['terms'];
/** What the shared code reads of the proposal named: by default the one the window shows, for Dee's leaf, as an approver. */
const filedAs =
  (terms: Partial<Terms> = {}): SeatRead =>
  async () =>
    standIn<SeatToConfirm>({
      proposal: {
        chainId: CHAIN_ID,
        signerId: 'sgn_dee',
        proposalSalt: '0a'.repeat(32),
        invited: {
          terms: {
            name: 'Dee',
            role: 'approver',
            leaf: LEAF,
            invite: { address: 'ad'.repeat(32), salt: '5a'.repeat(32), scope: ONE_VAULT },
            ...terms
          }
        }
      },
      fingerprint: FINGERPRINT
    });
const reachOf = (ctx: StepContext) =>
  viewOverItsApi({
    ...aCompanyReachServing({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: {
        signerId: 's1',
        signingSecret: '01'.repeat(32),
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: '33'.repeat(32)
      },
      leaf: 'aa'.repeat(32),
      companyKey: '11'.repeat(32),
      companyKeys: KEYS,
      holders: async () => ({
        ...holdersAdopting([]),
        seats: ['aa'.repeat(32)],
        approvals: 1,
        seatBar: 2,
        policyBar: null,
        account: ACCOUNT
      }),
      judges: judgesServing({
        directoryHereFor: () => async () => aDirectoryWith('acc_1', []),
        leavesFor: () => async () => [],
        rosterReadsFor: () => rosterReadsServing({})
      }),
      roster: async () => ({ ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL), notBelieved: [], refused: [] }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) =>
          Object.fromEntries(
            chainIds.map((id) => [
              id,
              { held: 'open', approvals: t.calls.includes('approve') ? 2 : 1, needed: 2, raisedAt: 1 }
            ])
          ),
        companyWide: async () => 'cc'.repeat(32),
        runsOutrun: async () => ({})
      }),
      chain: aChainServing({
        callState: async () => ({ blockHash: 'b'.repeat(64), accountState: 'AS', parameters: 'PP' })
      }),
      handOver: throughTheGate(ctx)
    }),
    api: async () => []
  });
const reach = () =>
  anApprovalReach({
    pause: async () => undefined,
    commitments: async () => MidnightCommitments,
    reachFor: async (ctx) => reachOf(ctx)
  });
const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const confirmed: (readonly Words[])[] = [];
  const ctx = aStepContext({
    intent: i,
    step: 1,
    steps: 4,
    keys: { accounts: {} },
    call: async () => ({ status: 404, body: {} }),
    tell: (x) => {
      told.push(x);
    },
    confirm: async (lines) => {
      t.calls.push('confirm');
      confirmed.push(lines);
    }
  });
  return { ctx, told, confirmed };
};
const run = async (i: ActIntent, ctx: StepContext): Promise<void> => {
  for (const step of approveProposalAction(reach()).steps(i)) await step.run(ctx);
};
const refusedWith = async (p: Promise<unknown>): Promise<string> => (await refusedAs(p)).words.key;

beforeEach(() => {
  t.calls.length = 0;
  t.asked = null;
  t.read = filedAs();
});

describe('A SIGNER WHO JOINED BY A LINK IS APPROVED IN THE WALLET, ON THE FINGERPRINT THE PERSON CONFIRMED', () => {
  it('the fingerprint of the keys the proposal seats is confirmed before anything is sent, and the approval is held to it', async () => {
    const { ctx, confirmed, told } = ctxOf(intent(BY_LEAF));
    await run(intent(BY_LEAF), ctx);
    /* RED WHEN: anything is sent before the person has confirmed the fingerprint of the keys the proposal seats. */
    expect(t.calls).toEqual(['read', 'confirm', 'upkeep-first', 'approve', 'upkeep-last']);
    /* RED WHEN: the window does not ask the person to compare the fingerprint of the keys it seats, for the person named. */
    expect(confirmed).toEqual([
      [
        /* RED WHEN: the person approves a seat without seeing the rights it carries, as the proposal itself names them. */
        { key: 'act.approve-proposal.shown.scope', values: { scope: ONE_VAULT } },
        { key: 'act.approve-proposal.confirm.fingerprint', values: { name: 'Dee', fingerprint: FINGERPRINT } }
      ]
    ]);
    /* RED WHEN: the approval is held to another fingerprint than the one confirmed, another proposal, or keys other than the wallet's own. */
    expect(t.asked).toMatchObject({ proposal: BY_LEAF.proposal, readOut: FINGERPRINT });
    /* RED WHEN: the approval is not handed the account's own function to work the signed address out again from its coin key. */
    expect(t.asked?.inviteAddressOf('aa'.repeat(32), 'bb'.repeat(32))).toBe(
      MidnightCommitments.inviteAddressOf('aa'.repeat(32), 'bb'.repeat(32))
    );
    expect(Object.values(t.asked ?? {})).toContain(KEYS);
    expect(told).toContainEqual({ state: 'waiting-for-the-invitee', approvals: 2, needed: 2 });
  });

  it.each<[string, Partial<Terms>]>([
    ['another person', { name: 'Mallory' }],
    ['another role', { role: 'admin' }],
    ['another leaf', { leaf: 'ab'.repeat(32) }]
  ])(
    'a proposal that seats %s than the window shows is refused before the person is asked to confirm it',
    async (_what, terms) => {
      t.read = filedAs(terms);
      const { ctx, confirmed } = ctxOf(intent(BY_LEAF));
      /* RED WHEN: the person confirms a fingerprint for a proposal that seats somebody, or at a role, other than the window showed. */
      expect(await refusedWith(run(intent(BY_LEAF), ctx))).toBe('act.approve-proposal.why.not-approved');
      expect(confirmed).toEqual([]);
      expect(t.calls).not.toContain('approve');
    }
  );

  it('a proposal the shared code will not open as one to seat a leaf is refused with its words, and nothing is approved', async () => {
    t.read = async () => {
      throw new InvitationNotBound(
        'The company holds no proposal to seat a person who joined by a link or a code under that name.'
      );
    };
    const { ctx } = ctxOf(intent(BY_LEAF));
    const e = await refusedAs(run(intent(BY_LEAF), ctx));
    /* RED WHEN: a proposal that does not open as one to seat a leaf stops the window without words that say why. */
    expect(e.words).toMatchObject({
      key: 'act.approve-proposal.why.not-approved',
      values: { says: expect.stringMatching(/no proposal to seat a person/u) }
    });
    expect(t.calls).toEqual(['read']);
  });

  it("a proposal naming an address the person's own wallet did not sign is refused with the shared code's words, before the person confirms", async () => {
    t.read = async () => {
      throw new InvitationNotBound(
        'The address this proposal would seat is not the one the person waiting signed with their own wallet.'
      );
    };
    const { ctx, confirmed } = ctxOf(intent(BY_LEAF));
    const e = await refusedAs(run(intent(BY_LEAF), ctx));
    /* RED WHEN: a proposal that would seat whoever holds another address reaches the person's Confirm, or stops without saying why. */
    expect(e.words).toMatchObject({
      key: 'act.approve-proposal.why.not-approved',
      values: { says: expect.stringMatching(/signed with their own wallet/u) }
    });
    expect(confirmed).toEqual([]);
    expect(t.calls).toEqual(['read']);
  });

  it('a seat whose proposal names every vault is confirmed as one on every vault, whatever the page says', async () => {
    t.read = filedAs({
      invite: { address: 'ad'.repeat(32), salt: '5a'.repeat(32), scope: MidnightCommitments.allVaults() }
    });
    const { ctx, confirmed } = ctxOf(intent({ ...BY_LEAF, scope: ONE_VAULT }));
    await run(intent({ ...BY_LEAF, scope: ONE_VAULT }), ctx);
    /* RED WHEN: the rights the person confirms are read from the page and not from the proposal's own invitation. */
    expect(confirmed[0]![0]).toEqual({ key: 'act.approve-proposal.shown.every-vault' });
  });

  it('a seat named by its leaf needs no address, and a seat added by address still needs its address, rights and coin key', async () => {
    const a = approveProposalAction(reach());
    /* RED WHEN: the page cannot ask for a seat named by its leaf, or can ask for a seat by address without what it commits to. */
    expect(await a.check(intent(BY_LEAF), HELD)).toBeNull();
    const { leaf: _leaf, ...noLeaf } = BY_LEAF;
    expect((await a.check(intent({ ...noLeaf, address: 'aa'.repeat(32), scope: '33'.repeat(32) }), HELD))?.key).toBe(
      'act.approve-proposal.why.not-a-proposal'
    );
  });

  it('the window shows who and the role, and says nothing of an address, a coin key or checks a seat named by its leaf does not make; every line has words', async () => {
    const a = approveProposalAction(reach());
    const keys = (await a.shown(intent(BY_LEAF))).map((l) => l.key);
    /* RED WHEN: the window for a seat named by its leaf shows lines about an address or a coin key it never checks. */
    expect(keys.filter((k) => /address|coin-key|shown\.checks|scope|threshold/u.test(k))).toEqual([]);
    expect(keys).toEqual(
      expect.arrayContaining([
        'act.approve-proposal.shown.name',
        'act.approve-proposal.shown.role.approver',
        'act.approve-proposal.shown.approve'
      ])
    );
    /* RED WHEN: a line or the fingerprint the person confirms has no words, and the person is shown a key. */
    expect(
      [...keys, 'act.approve-proposal.confirm.fingerprint', 'act.approve-proposal.step.seat-and-confirm'].filter(
        (k) => WORDS[k] === undefined
      )
    ).toEqual([]);
    expect(a.steps(intent(BY_LEAF))[0]!.title.key).toBe('act.approve-proposal.step.seat-and-confirm');
  });
});
