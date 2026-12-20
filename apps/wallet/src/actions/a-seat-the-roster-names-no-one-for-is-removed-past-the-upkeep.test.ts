import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { describe, expect, it, vi } from 'vitest';

import type * as SignerRemoved from '../../../../packages/web-shared/src/signer-removed-on-device.js';
import type * as SpendingPolicy from '../../../../packages/web-shared/src/spending-policy-read-here.js';
import type { KeysHeld } from '../../../../src/core/company-key.js';
import { EVERY_RIGHT } from '../../../../src/core/vault-approvers.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import {
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectorySeat,
  aDirectoryWith,
  aSignerAt,
  aStepContext,
  judgesServing,
  rosterReadsServing
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import type { RemoveSignerReach } from './remove-signer.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';

/* A removal of a seat the roster names no one for runs its real first step, upkeep and raise while every roster read
 * stops; only the shared code's send is stood in, by the device's own count before it (`removalApproversHere`). */

type RemovalAsked = Parameters<typeof SignerRemoved.removeSignerOnDevice>;
/* The company's keys inside a door the shared code is handed, found by what they are (they answer `keyAt`) rather than by the field's name. */
const keysIn = vi.hoisted(
  () =>
    (door: object): KeysHeld | undefined =>
      Object.values(door).find((v): v is KeysHeld => typeof v === 'object' && v !== null && 'keyAt' in v)
);
const t = vi.hoisted(() => ({
  handed: [] as { leaf: string; name: string; approvers: string[]; directoryRead: boolean }[],
  keysCounted: [] as unknown[]
}));
vi.mock('../../../../packages/web-shared/src/spending-policy-read-here.js', async (real) => ({
  ...(await real<typeof SpendingPolicy>()),
  bandsInForceHere: async (here: object) => {
    t.keysCounted.push(keysIn(here));
    return [];
  }
}));
vi.mock('../../../../packages/web-shared/src/signer-removed-on-device.js', async (real) => {
  const actual = await real<typeof SignerRemoved>();
  const { removalApproversHere } = await import('../../../../packages/web-shared/src/removal-approvers-here.js');
  return {
    ...actual,
    removeSignerOnDevice: async (...[doors, input]: RemovalAsked) => {
      const here = await doors.records?.directory({ records: [] });
      /* The count is made with the company's keys the wallet hands the shared code in the input, as the device's own check makes it. */
      const keys = keysIn(input);
      if (keys === undefined) throw new Error('the wallet handed the shared code no company keys');
      const approvers = await removalApproversHere(doors, keys);
      t.handed.push({
        leaf: input.leaf,
        name: input.name,
        approvers: [...approvers.seats.keys()],
        directoryRead: here !== undefined
      });
      return { state: 'waiting-for-approvals', round: { id: 'prp_1', chainId: 'dd'.repeat(32), status: 'open' } };
    }
  };
});

/* The change to the company is loaded first, so every reader it brings in through its own imports takes the stand-ins above. */
await import('../../../../packages/web-shared/src/company-change-on-device.js');
const { removeSignerAction } = await import('./remove-signer.js');
const { RosterNotBelieved } = await import('../../../../packages/web-shared/src/roster-here.js');
const { seatingRefusedHolding } = await import('../../../../packages/web-shared/src/roster-seating-refused.js');
const { UNREAD_SEAT_NAME } = await import('./roster-for-a-removal.js');

const LABEL = drawCompanyLabel();
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const SEATS = ['a1', 'a2', 'a3', 'a4'].map((x) => x.repeat(32));
const UNREAD = SEATS[3]!;
const KEYS = aCompanyKeyHere();

/* Every read of the company's roster stops here, keeping Ada, Bo and Cy believed on their own directory entries. */
const seatingStop = (): Error =>
  seatingRefusedHolding(
    new RosterNotBelieved('The network shows a seat taken on an invitation this device cannot tie to it.', null, null, {
      check: 'seating-refused'
    }),
    {
      opened: acmeAccountOf(
        'acc_1',
        SEATS.slice(0, 3).map((leaf, i) =>
          aSignerAt(`s${i + 1}`, leaf, {
            name: ['Ada', 'Bo', 'Cy'][i]!,
            signingPublicKey: `0${i}`.repeat(32),
            userId: `usr_${i}`
          })
        ),
        ACCOUNT,
        LABEL
      ),
      witnesses: {
        accountId: 'acc_1',
        label: LABEL,
        account: ACCOUNT,
        seatsOnTheChain: SEATS,
        own: null,
        directory: SEATS.slice(0, 3).map((seat, i) => ({
          seat,
          signingKey: `0${i}`.repeat(32),
          committeeKey: { tag: 't', value: 'v' },
          retired: false,
          role: null,
          person: `usr_${i}`
        }))
      },
      waited: new Set<string>()
    },
    [UNREAD]
  );
const stops = async (): Promise<never> => {
  throw seatingStop();
};

/* The company as this wallet reaches it: the chain's reads answer, and every read of the roster, direct or through a judge, stops. */
const reachOf = (): CompanyReach =>
  aCompanyReachServing({
    accountId: 'acc_1',
    label: LABEL,
    account: ACCOUNT,
    seat: {
      signerId: 's1',
      signingSecret: '01'.repeat(32),
      wrappingSecret: '02'.repeat(32),
      blinding: '03'.repeat(32),
      scope: 'cc'.repeat(32)
    },
    leaf: SEATS[0]!,
    companyKey: '11'.repeat(32),
    companyKeys: KEYS,
    holders: async () => ({ ...holdersAdopting([]), seats: SEATS, account: ACCOUNT }),
    roster: stops,
    judges: judgesServing({
      /* The directory as the wallet believes it: every seat with every right. */
      directoryHereFor: (_c, _l, _a, _k, roster) => async () => {
        await roster();
        return aDirectoryWith(
          'acc_1',
          SEATS.map((seat) => aDirectorySeat(seat, { rights: EVERY_RIGHT }))
        );
      },
      leavesFor: () => async () => [],
      /* The roster's own reads, each of which stops when it is made. */
      rosterReadsFor: () => rosterReadsServing({ filings: stops, holders: stops }),
      companyKeysFor: stops
    }),
    builder: aWorkerAnswering({
      companyWide: async () => 'cc'.repeat(32),
      runsOutrun: async () => ({}),
      roundsOnChain: async () => ({})
    }),
    chain: aChainServing({ callState: async () => null })
  });

const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const confirmed: unknown[] = [];
  const ctx = aStepContext({
    intent: i,
    steps: 5,
    keys: pinnedIn({ accounts: {} }, LABEL, ACCOUNT),
    relay: async () => {
      throw new Error('a removal is sent through its calls, never a bare relay');
    },
    call: stops,
    tell: (x) => {
      told.push(x);
    },
    confirm: async (lines) => {
      confirmed.push(lines);
    }
  });
  return { ctx, told, confirmed };
};
const reach: RemoveSignerReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: async () => undefined,
  reachFor: async () => reachOf(),
  afterCarried: async () => ({
    vaultsRotated: 0,
    vaultsAwaiting: 0,
    vaultsOwed: 0,
    vaultsWaiting: 0,
    vaultsNotChanged: 0
  }),
  beforeCarried: async () => undefined
};

describe('A SEAT THE ROSTER NAMES NO ONE FOR IS REMOVED PAST THE REAL UPKEEP', () => {
  it('the first step, the upkeep and the raise all go ahead while every roster read stops, and the device counts the believed signers', async () => {
    const i: ActIntent = {
      name: 'remove-signer',
      fields: { record: 'acc_1', company: LABEL, account: ACCOUNT, leaf: UNREAD }
    };
    const { ctx, told, confirmed } = ctxOf(i);
    const steps = removeSignerAction(reach).steps(i);
    /* The seat check, the upkeep's first step and the raise; the carrying out and the upkeep's last step are not this test's. */
    for (const step of steps.slice(0, 3)) await step.run(ctx);
    /* RED WHEN: the upkeep's first step stops on the roster's stop, so the removal that clears it is never raised. */
    expect(told).toContainEqual({ upkeep: 'partial' });
    expect(confirmed).toHaveLength(1);
    /* RED WHEN: the device's count before the send, or its read of the company's records, reads the roster that stops. */
    expect(t.handed).toEqual([{ leaf: UNREAD, name: UNREAD_SEAT_NAME, approvers: SEATS, directoryRead: true }]);
    expect(told).toContainEqual({ state: 'waiting-for-approvals' });
    /* RED WHEN: the wallet hands the shared code company keys other than this reach's own (`companyKeys`), or none, to count the approvers with. */
    expect(t.keysCounted.length).toBeGreaterThan(0);
    for (const keys of t.keysCounted) expect(keys).toBe(KEYS);
  });
});
