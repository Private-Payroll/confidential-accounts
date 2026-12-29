import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { aServedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { bodyList } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import type * as companyJudgesModule from 'vaults-web-shared/company-judges.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { describe, expect, it, vi } from 'vitest';

import { aChainServing, aStepContext, intent } from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';

// A company is read once for each step, through that step's own view, and never kept into the next; every call
// reaches the page with the step's own number. The judges are stood in to make one read through the view.

vi.mock(
  'vaults-web-shared/the-wallets-store.js',
  () => import('vaults-web-shared/testing/a-browser-for-each-wallet.js')
);
vi.mock('vaults-web-shared/company-judges.js', async (real) => ({
  ...(await real<typeof companyJudgesModule>()),
  companyJudges: (d: { view: (id: string) => { list: (kind: 'proposals') => Promise<unknown> } }) => ({
    companyKeysFor: async () => ({}),
    probe: () => d.view('acc_1').list('proposals')
  })
}));

const { vaultKeysSteps } = await import('./give-vault-keys.js');
const { keptReach, companyReachFor } = await import('./company-reach.js');

const secret = newSecret();
const identity = identityFromSecret(secret);
const LABEL = drawCompanyLabel();
const ACCOUNT = 'c0'.repeat(32);
const LEAF = 'aa'.repeat(32);
/* The founding seat this wallet's words make for the company, with the company pinned to its account. */
const SEAT = {
  signerId: 's1',
  signingSecret: Buffer.from(seatKeysFor(identity, LABEL, 0).signingSecret).toString('hex'),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
const SEALED = aServedAccount('acc_1', [], { companyLabel: LABEL, contractAddress: ACCOUNT });
const why = (key: string) => ({ key });

const world = () => {
  const seen: [number, string][] = [];
  let reads = 0;
  const chain = aChainServing({
    indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' },
    holders: async () => {
      reads += 1;
      return { ...holdersAdopting([]), seats: [LEAF], account: accountAddressFrom(ACCOUNT), founding: LEAF };
    },
    callState: async () => null
  });
  const builder = aWorkerAnswering({ ownSeat: async () => LEAF });
  const at = (step: number): StepContext => {
    const call = async (method: string, path: string, body?: string) => {
      seen.push([step, `${method} ${path}`]);
      /* The service as a view reads it first: no directory filed yet, and no record entered. */
      if (path.endsWith('/directory')) return { status: 200, body: { filings: [] } };
      if (path.endsWith('/manifest/newest'))
        return { status: 200, body: { versions: bodyList(JSON.parse(body ?? '{}'), 'records').map(() => 0) } };
      return { status: 200, body: SEALED };
    };
    return aStepContext({
      intent: intent('give-vault-keys', { record: 'acc_1', company: LABEL, account: ACCOUNT }),
      held: { identity, secret },
      step,
      steps: 5,
      call,
      tell: () => undefined,
      keys: pinnedIn({ accounts: { acc_1: SEAT } }, LABEL, ACCOUNT)
    });
  };
  return { seen, reads: () => reads, chain, builder, at };
};

/* The judges as this file stands them in: one read through the view. */
const probes = (judges: unknown): judges is { probe: () => Promise<unknown> } =>
  typeof judges === 'object' && judges !== null && 'probe' in judges && typeof judges.probe === 'function';

const throughEveryDoor = async (r: CompanyReach) => {
  await r.stepView.current().list('people');
  if (!probes(r.judges)) throw new Error('the judges are not the stand-in this file makes');
  await r.judges.probe();
};
const LATER = (step: number) => [
  [step, 'GET /api/accounts/acc_1/people'],
  [step, 'GET /api/accounts/acc_1/proposals']
];

describe("a company is read once for each step, through the step's own view", () => {
  it("giving vault keys reads the company again in a later step, and hands the page each call with that step's number", async () => {
    const w = world();
    const keys = vaultKeysSteps(
      { chain: () => w.chain, builder: () => w.builder, now: () => 1 },
      why,
      'act.give-vault-keys'
    );
    const first = await keys.company(w.at(1));
    const readsAtFirst = w.reads();
    w.seen.length = 0;
    const later = await keys.company(w.at(4));
    /* RED WHEN: a later step relies on what an earlier step read of the company instead of reading it through its own view. */
    expect(later).not.toBe(first);
    expect(w.reads()).toBeGreaterThan(readsAtFirst);
    w.seen.length = 0;
    await throughEveryDoor(later);
    /* RED WHEN: a read through the step's view or a judge's own read a later step makes reaches the page tagged with another step. */
    expect(w.seen).toEqual(LATER(4));
  });

  it("every ask of one step is answered by the step's one read, and the read is let go when the step reads again", async () => {
    const w = world();
    const kept = keptReach((ctx) => companyReachFor(ctx, w.chain, w.builder, why));
    const step = w.at(3);
    const first = await kept.at(step);
    const readsAtFirst = w.reads();
    /* RED WHEN: a second ask of the same step reads the company again. */
    expect(await kept.at(step)).toBe(first);
    expect(w.reads()).toBe(readsAtFirst);
    /* RED WHEN: the next step is handed the company the step before read. */
    expect(await kept.at(w.at(4))).not.toBe(first);
    const again = w.at(5);
    const before = await kept.at(again);
    kept.renew();
    /* RED WHEN: a read let go inside a step (after the company's key changed) is still used, or its view still answers. */
    const after = await kept.at(again);
    expect(after).not.toBe(before);
    expect(before.stepView.current().ended).not.toBeNull();
  });
});
