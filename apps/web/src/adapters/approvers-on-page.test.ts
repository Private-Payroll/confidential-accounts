// @vitest-environment jsdom
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { describe, expect, it, vi } from 'vitest';

import { invitedSeatRightsOf, scopeOfRole } from '../../../../src/core/seat-rights.js';
import type * as VaultApprovers from '../../../../src/core/vault-approvers.js';
import { EVERY_RIGHT, type SeatRights } from '../../../../src/core/vault-approvers.js';
import type * as FilingJudge from './filing-judge.js';
import { aViewOf } from './page-view.test-support.js';

const LABEL = `co_${'c1'.repeat(32)}`;
/*
 * THE PAGE REFUSES THE INVITATION THE WALLET REFUSES: the same check over the same count, from what the page reads with its
 * own read key and its own wallet. Each read is stood in for here; the check and the count are the real ones.
 */
const PAYROLL = 'aa'.repeat(32);
const TREASURY = 'bb'.repeat(32);
const WIDE = 'cc'.repeat(32);
const SEATS = ['e1', 'e2'];
const read = vi.hoisted(() => ({
  keys: { signingPublicKey: 'ab'.repeat(32) } as { signingPublicKey: string } | null,
  notBelieved: [] as string[],
  seats: ['e1', 'e2'],
  approvals: 1,
  rights: [] as { seat: string; retired: null; rights?: unknown }[],
  adopted: [] as string[],
  holdersFail: false,
  checkFault: false
}));
vi.mock('../../../../src/core/vault-approvers.js', async (real) => {
  const actual = await real<typeof VaultApprovers>();
  return {
    ...actual,
    seatThresholdRefusal: (...args: Parameters<typeof actual.seatThresholdRefusal>) => {
      if (read.checkFault) throw new Error('a fault in the check');
      return actual.seatThresholdRefusal(...args);
    }
  };
});
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof ServiceTransport>()),
    api: async (path: string) =>
      path.endsWith('/directory') ? { filings: [] } : { companyLabel: LABEL, contractAddress: 'c0'.repeat(32) }
  })
);
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsks>()),
  holdersFromTheWallet: async () => {
    if (read.holdersFail) throw new Error('the wallet did not answer');
    return {
      holders: {
        seats: read.seats,
        approvals: read.approvals,
        vaultThresholds: [],
        adoptedVaults: read.adopted,
        threshold: 1,
        committee: [],
        policyBar: null
      },
      indexer: null
    };
  }
}));
vi.mock('./keyring-person.js', () => ({ keysOnTheWayIn: async () => read.keys }));
vi.mock('./vault-builder.js', () => ({ theVaultBuilder: async () => ({ companyWide: async () => WIDE }) }));
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudge>()),
  openedQuietly: async () => ({
    id: 'acc_1',
    name: 'Acme',
    notBelieved: read.notBelieved,
    signers: SEATS.map((leaf, i) => ({ id: `s${i}`, status: 'active', leafCommitment: leaf }))
  }),
  companyKeysQuietlyFor: async () => ({}),
  directoryHereFor: () => async () => ({ dir: { seats: read.rights } })
}));

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
  return import('./approvers-on-page.js');
}
const believe = (...rights: (SeatRights | undefined)[]): void => {
  read.rights = rights.flatMap((r, i) =>
    r === undefined ? [] : [{ seat: SEATS[i]!, retired: null as null, rights: r }]
  );
};
type WalletCheck = (r: unknown, rights: SeatRights, threshold: number) => Promise<void>;
const isWalletCheck = (f: unknown): f is WalletCheck => typeof f === 'function';
const reset = (): void => {
  Object.assign(read, {
    keys: { signingPublicKey: 'ab'.repeat(32) },
    notBelieved: [],
    seats: ['e1', 'e2'],
    approvals: 1,
    adopted: [PAYROLL, TREASURY],
    holdersFail: false,
    checkFault: false
  });
  believe(EVERY_RIGHT, EVERY_RIGHT);
};

describe("an invitation's threshold is checked on the page as the wallet checks it", () => {
  /* RED WHEN: the page lets through an invitation whose new threshold leaves a vault with fewer approvers than its runs need, which the wallet refuses. */
  it('refuses a threshold an initiator cannot meet, naming each vault it leaves short', async () => {
    reset();
    const m = await load();
    const said = await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 });
    expect(said).toMatch(/^This change would leave vaults unable to pay: /u);
    for (const vault of [PAYROLL, TREASURY, WIDE]) expect(said).toContain(vault);
    expect(said).toMatch(/\(its runs need 3 approvals and 2 signers could give them\)/u);
  });

  /* RED WHEN: the new seat is counted as approving where its role gives it no right, so an invitation the wallet refuses is let through on the page. */
  it('counts the new seat on the vaults its role reaches: an approver meets the threshold an initiator cannot', async () => {
    reset();
    const m = await load();
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'approver', threshold: 3 })).toBeNull();
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 2 })).toBeNull();
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 })).not.toBeNull();
  });

  /* RED WHEN: each seat's rights are not read from the directory the page believes, so a seat scoped to one vault is counted on all. */
  it('counts a seat scoped to one vault on that vault only', async () => {
    reset();
    believe(
      EVERY_RIGHT,
      invitedSeatRightsOf({ role: 'approver', vaults: [PAYROLL] }, scopeOfRole('approver', [PAYROLL]))
    );
    const m = await load();
    const said = (await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 }))!;
    expect(said).toContain(`${PAYROLL} (its runs need 3 approvals and 2 signers could give them)`);
    expect(said).toContain(`${TREASURY} (its runs need 3 approvals and 1 signer could give them)`);
  });

  /* RED WHEN: a seat whose directory entry the page does not believe is counted as approving everywhere. */
  it('counts a seat with no believed entry on no vault', async () => {
    reset();
    believe(EVERY_RIGHT, undefined);
    const m = await load();
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'approver', threshold: 3 })).toMatch(
      /\(its runs need 3 approvals and 2 signers could give them\)/u
    );
  });

  /* RED WHEN: a seat the chain holds that the roster does not name stops the page's check, or is counted as approving. */
  it('counts a seat the roster does not name on no vault, and still checks the invitation', async () => {
    reset();
    read.notBelieved = ['e3'];
    read.seats = ['e1', 'e2', 'e3'];
    const m = await load();
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 })).toMatch(
      /\(its runs need 3 approvals and 2 signers could give them\)/u
    );
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'approver', threshold: 3 })).toBeNull();
  });

  /* RED WHEN: a page that cannot read what the count needs refuses the invitation on a guess, or stops with an error instead of leaving it to the wallet. */
  it('refuses nothing when it cannot read the keys, the roster or the chain, and leaves it to the wallet', async () => {
    const m = await load();
    reset();
    read.keys = null;
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 })).toBeNull();
    reset();
    read.holdersFail = true;
    expect(await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 })).toBeNull();
  });

  /* RED WHEN: a fault in the page's own check is passed over as a read it could not make, so the page silently refuses nothing. */
  it('lets a fault in the check itself surface: only the reads are passed over', async () => {
    reset();
    read.checkFault = true;
    const m = await load();
    await expect(
      m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 })
    ).rejects.toThrow(/a fault in the check/u);
  });

  /* RED WHEN: the page and the wallet, given the same roster, directory and chain, refuse an invitation in different sentences. */
  it('refuses in the sentence the wallet refuses in, from the same roster, directory and chain', async () => {
    reset();
    believe(
      EVERY_RIGHT,
      invitedSeatRightsOf({ role: 'approver', vaults: [PAYROLL] }, scopeOfRole('approver', [PAYROLL]))
    );
    const m = await load();
    const page = await m.seatThresholdRefusedOnThePage(aViewOf('acc_1'), { role: 'initiator', threshold: 3 });
    /* The wallet's own check, from the wallet's source: named by a path the page's typecheck does not follow, since it builds the page alone. */
    const walletCheck = '../../../wallet/src/actions/invite.js';
    const loaded: Record<string, unknown> = await import(/* @vite-ignore */ walletCheck);
    const refuseASeatThresholdInTheWallet = loaded['refuseASeatThresholdInTheWallet'];
    if (!isWalletCheck(refuseASeatThresholdInTheWallet)) throw new Error('the wallet exports no threshold check');
    const reach = {
      accountId: 'acc_1',
      label: LABEL,
      account: 'c0'.repeat(32),
      companyKeys: {},
      chain: { indexer: null },
      roster: async () => ({
        id: 'acc_1',
        name: 'Acme',
        notBelieved: [],
        signers: SEATS.map((leaf, i) => ({ id: `s${i}`, status: 'active', leafCommitment: leaf }))
      }),
      holders: async () => ({
        seats: read.seats,
        approvals: read.approvals,
        vaultThresholds: [],
        adoptedVaults: read.adopted
      }),
      builder: { companyWide: async () => WIDE, runsOutrun: async () => ({}) },
      judges: { directoryHereFor: () => async () => ({ dir: { seats: read.rights } }) }
    };
    const rights = invitedSeatRightsOf({ role: 'initiator' }, scopeOfRole('initiator'));
    const wallet = await refuseASeatThresholdInTheWallet(reach, rights, 3).then(
      () => null,
      (e: { words?: { values?: { says?: unknown } } }) => e.words?.values?.says
    );
    expect(page).not.toBeNull();
    expect(wallet).toBe(page);
  });
});
