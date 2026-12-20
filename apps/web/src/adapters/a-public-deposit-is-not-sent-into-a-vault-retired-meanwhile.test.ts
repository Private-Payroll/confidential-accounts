// @vitest-environment jsdom
import type { AccountHolders } from 'midnight-identity/profile/records-key';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import type { PublicDepositDoors } from 'vaults-web-shared/vault-public-deposit.js';
import type * as walletAsksModule from 'vaults-web-shared/wallet-asks.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aVaultServiceServing } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { Asset, AssetRegistry } from '../../../../src/core/assets.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { accountAddressFrom, companyLabelFrom } from '../../../../src/testing/branded-ids.js';
import type { DepositNow } from './deposit.js';

// A public deposit from the page is sent through its own view of the company, so a vault retired while the person
// approved it takes nothing; the wallet, the service and the worker are stood in for.
const VAULT = 'ab'.repeat(32);
const LABEL = `co_${'c1'.repeat(32)}`;
const ACCOUNT = 'c0'.repeat(32);
const PUB = 'cd'.repeat(32);
const COMMITTEE = [
  { tag: 'schnorr', value: '21'.repeat(32) },
  { tag: 'schnorr', value: '22'.repeat(32) }
];
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
};
const holders = (adopted: string[]): AccountHolders => ({
  ...holdersAdopting(adopted),
  committee: COMMITTEE,
  threshold: 2
});
const st = vi.hoisted(() => ({
  /* Whether the vault's retirement lands while the person reads the approval in their wallet. */
  retiredMeanwhile: false,
  adopted: [] as string[],
  asked: [] as string[],
  paid: 0
}));
vi.mock('./keyring-person.js', () => ({ keyringFor: async () => true }));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof walletAsksModule>()),
  holdersFromTheWallet: async () => ({ holders: holders(st.adopted), indexer: INDEXER }),
  payIntoAVaultFromTheWallet: async (_origin: string, ask: { transaction: string }) => {
    st.paid += 1;
    if (st.retiredMeanwhile) st.adopted = [];
    return {
      transaction: `${ask.transaction}+public-coins`,
      leaves: [{ token: PUB, amount: '40', kind: 'unshielded' }]
    };
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async (path: string) => {
      st.asked.push(path);
      if (path === '/api/accounts/c1') return { id: 'c1', companyLabel: LABEL, contractAddress: ACCOUNT };
      if (path.endsWith('/public-deposit')) return { txRef: 'r1', transactionHash: null };
      throw new Error(`no answer for ${path}`);
    }
  })
);
/* The vault worker: the vault as it reads it at the wallet's indexer, held by the account's committee and started; the deposit built, read and seen landed. */
const asBuilt = {
  identifiers: ['00aa'],
  timeToLive: Date.now() + 3_600_000,
  calls: [{ address: VAULT, entryPoint: 'depositUnshielded', segments: [0] }],
  claims: [[{ address: VAULT, circuit: 'depositUnshielded', named: `${VAULT}/depositUnshielded`, claims: [] }]],
  coinsForContracts: [],
  publicTakes: [{ address: VAULT, entryPoint: 'depositUnshielded', colour: PUB, amount: '40' }],
  publicDeposits: [{ vault: VAULT, colour: PUB, amount: '40' }]
};
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => ({
    vaultOnChain: async () => ({
      onChain: true,
      state: 'AAAA',
      notes: [],
      notesFromThisBuild: true,
      retired: false,
      everCreated: [],
      authority: { committee: COMMITTEE, threshold: 2 },
      account: ACCOUNT,
      started: true,
      circuits: null,
      accountCircuits: null
    }),
    chainAtOneBlock: async () => ({
      blockHash: 'B1',
      vaultState: 'V',
      zswapState: 'Z',
      parameters: btoa('midnight:ledger-parameters[v8]:stand-in'),
      accountState: 'A'
    }),
    publicDeposit: async () => ({ tx: 'PROVEN' }),
    readTransaction: async () => asBuilt,
    vaultCallOnChain: async () => ({ of: 'landed', transactionHash: 'c4'.repeat(32) })
  })
}));

const REG: AssetRegistry = (() => {
  const list: Asset[] = [
    {
      code: PUB,
      symbol: 'PUB',
      name: 'PUB',
      decimals: 0,
      ledger: { shielded: null, unshielded: PUB },
      enabled: true,
      sortOrder: 1
    }
  ];
  return {
    all: () => list,
    enabled: () => list,
    find: (c) => list.find((a) => a.code === c) ?? null,
    require: (c) => list.find((a) => a.code === c)!
  };
})();

const putIn = async (): Promise<DepositNow> => {
  const m = await import('./deposit.js');
  const { aViewOf } = await import('./page-view.test-support.js');
  m.putAwayEndedDeposit(VAULT);
  const started = m.putMoneyIn('u1', aViewOf('c1'), VAULT, { code: PUB, kind: m.DEPOSIT_KIND.public }, '40', 100n, REG);
  if (started.of !== m.PUT_IN.started) throw new Error('the deposit did not start');
  return started.ended;
};
const sends = () => st.asked.filter((p) => p.endsWith('/public-deposit'));

beforeEach(() => {
  st.retiredMeanwhile = false;
  st.adopted = [VAULT];
  st.asked = [];
  st.paid = 0;
});

describe('a public deposit from the page reads who holds the company again before it sends', () => {
  /* RED WHEN: the deposit is sent through anything but its view, so nothing reads the company between the approval and the send. */
  it('sends the deposit the person approved into a vault the company still adopts', async () => {
    expect(await putIn()).toMatchObject({ of: 'done', kind: 'public' });
    expect(sends()).toEqual([`/api/accounts/c1/vaults/${VAULT}/public-deposit`]);
  });

  /*
   * RED WHEN: a retirement landing while the person reads the approval is not seen before the send, so public money goes
   * into a vault the company no longer adopts; or the person is told the deposit may have been sent, or not told why.
   */
  it('sends nothing into a vault retired while the person read the approval, and says so plainly', async () => {
    st.retiredMeanwhile = true;
    const ended = await putIn();
    expect(st.paid).toBe(1);
    expect(sends()).toEqual([]);
    expect(ended).toMatchObject({ of: 'failed', kind: 'public', signedNotSent: true });
    if (ended.of !== 'failed') throw new Error('the deposit did not fail');
    expect(ended.reasons[0]).toMatch(
      /^this page did not send the public deposit, because the company changed while you approved it in your wallet[^]*No money moved/
    );
  });

  /* RED WHEN: the view's own refusal of a vault the company no longer adopts is said as anything but that, or as a deposit that may have been sent. */
  it('says a vault the check found no longer adopted is retired, and that no money moved', async () => {
    const { depositPubliclyIntoCompanyVault, PublicDepositStoppedByAChange } =
      await import('vaults-web-shared/vault-public-deposit.js');
    const { marked } = await import('vaults-web-shared/vault-service-doors.js');
    const { VaultNotAdopted } = await import('vaults-web-shared/company-view-probe.js');
    const refusedByTheView = () =>
      marked(async () => {
        throw Object.assign(new VaultNotAdopted(VAULT), { nothingWasSent: true, thisSendNotSent: true });
      });
    const doors: PublicDepositDoors = {
      sleep: async () => undefined,
      builder: await (await import('./vault-builder.js')).theVaultBuilder(),
      company: companyLabelFrom(LABEL),
      account: accountAddressFrom(ACCOUNT),
      onChain: async () => ({ holders: holders([VAULT]) }),
      indexer: async () => INDEXER,
      pay: async (ask) => ({
        transaction: ask.transaction,
        leaves: [{ token: PUB, amount: '40', kind: 'unshielded' }]
      }),
      service: aVaultServiceServing({ depositPublicly: refusedByTheView })
    };
    const e = await depositPubliclyIntoCompanyVault(doors, VAULT, {
      token: PUB,
      value: 40n
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PublicDepositStoppedByAChange);
    /* RED WHEN: the person is told the signed deposit would land in the retired vault, which the vault itself refuses. */
    expect(e instanceof Error ? e.message : e).toMatch(
      /^this page did not send the public deposit, because the company no longer adopts this vault[^]*No money moved[^]*the vault refuses it, because it is retired, and no money moves/
    );
  });
});
