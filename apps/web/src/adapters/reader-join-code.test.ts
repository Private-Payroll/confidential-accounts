// @vitest-environment jsdom
import type * as JoinCode from 'midnight-identity/profile/join-code';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import type * as WalletFrame from 'vaults-web-shared/wallet-frame.js';
import type * as WalletJoinCode from 'vaults-web-shared/wallet-join-code.js';
import type * as WalletSignIn from 'vaults-web-shared/wallet-sign-in.js';
import { describe, expect, it, vi } from 'vitest';

import { ACT_REFUSAL } from './refusals.js';

/* What is asked of the wallet for a reader's code, that the window it opened is always given up, and what the page is handed. */
const st = vi.hoisted(() => ({ user: true, asked: [] as unknown[], gave: 0, throws: null as unknown }));
vi.mock('./keyring-person.js', () => ({ keyringFor: async () => st.user }));
vi.mock('vaults-web-shared/wallet-frame.js', async (real) => ({
  ...(await real<typeof WalletFrame>()),
  walletInThisPage: () => ({})
}));
vi.mock('vaults-web-shared/wallet-sign-in.js', async (real) => ({
  ...(await real<typeof WalletSignIn>()),
  openWalletDialog: () => ({
    giveUp: () => {
      st.gave += 1;
    }
  })
}));
vi.mock('vaults-web-shared/wallet-join-code.js', async (real) => ({
  ...(await real<typeof WalletJoinCode>()),
  askWalletForAJoinCode: async (_v: unknown, _o: unknown, ask: unknown) => {
    st.asked.push(ask);
    if (st.throws !== null) throw st.throws;
    return { code: 'made' };
  }
}));
vi.mock('midnight-identity/profile/join-code', async (real) => ({
  ...(await real<typeof JoinCode>()),
  writeJoinCode: (c: { code: string }) => `text:${c.code}`
}));

async function load(origin = 'http://wallet.localhost:5180') {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', origin);
  return import('./reader-join-code.js');
}
const COMPANY = { label: companyLabelFrom(`co_${'c1'.repeat(32)}`), account: accountAddressFrom('c0'.repeat(32)) };

describe("the reader's code", () => {
  /* RED WHEN: the wallet is asked for another kind of code, another company, or another person than the one signed in. */
  it('asks for a reader code of the company the link names, and returns its text', async () => {
    const m = await load();
    st.asked = [];
    st.gave = 0;
    expect(await m.readerCodeFromTheWallet('u1', COMPANY, 'Vaults')).toEqual({ of: 'done', text: 'text:made' });
    expect(st.asked).toEqual([
      {
        company: (COMPANY as { label: string }).label,
        account: 'c0'.repeat(32),
        person: 'u1',
        parts: { kind: 'reader' },
        name: 'Vaults',
        rdns: US_TO_A_WALLET.rdns
      }
    ]);
    expect(st.gave).toBe(1);
  });

  /* RED WHEN: a wallet that stopped leaves its dialog open, or its stop is lost. */
  it('gives the dialog up and says why when the wallet stops', async () => {
    const m = await load();
    st.gave = 0;
    st.throws = new Error('closed');
    expect((await m.readerCodeFromTheWallet('u1', COMPANY, 'Vaults')).of).toBe('refused');
    expect(st.gave).toBe(1);
    st.throws = null;
  });

  /* RED WHEN: a person not signed in, or an app with no wallet set, reaches the wallet. */
  it('does not reach the wallet when nobody is signed in or no wallet is set', async () => {
    const m = await load();
    st.asked = [];
    st.user = false;
    expect(await m.readerCodeFromTheWallet('u1', COMPANY, 'Vaults')).toEqual({
      of: 'refused',
      why: ACT_REFUSAL.notSignedIn
    });
    st.user = true;
    const none = await load('');
    expect(await none.readerCodeFromTheWallet('u1', COMPANY, 'Vaults')).toEqual({
      of: 'refused',
      why: ACT_REFUSAL.notSetUp
    });
    expect(st.asked).toEqual([]);
  });
});
