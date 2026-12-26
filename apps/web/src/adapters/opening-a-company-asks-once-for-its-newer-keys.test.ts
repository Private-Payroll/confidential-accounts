// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://payroll.example" }
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { READY_PING } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { COPY_CELLS, type KeyringRequest, parseAsk } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { companyKeyOfPayKey, keyCheckOf } from 'vaults-core/core/company-key.js';
import {
  type Hex,
  newWrappingKeypair,
  randomBytes,
  signingPublicKeyOf,
  toHex,
  wrapKey
} from 'vaults-core/core/crypto.js';
import { inboxPublicKey } from 'vaults-core/core/sealed-records.js';
import { newNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { aSeat } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { keyringAsTheWalletAnswers, savedKeysSealKey } from 'vaults-wallet/testing/a-wallet-founds-a-company';
import { sealKeyring } from 'vaults-web-shared/keyring-blob.js';
import type * as WalletFrame from 'vaults-web-shared/wallet-frame.js';
import type { Openable, WalletWindow } from 'vaults-web-shared/wallet-sign-in.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The press that opens a company, through the page's own function and keyring, with a wallet that answers only what it was
 * asked as the person's wallet answers it. The service is stood in for; the company's key was changed twice.
 */
const t = vi.hoisted(() => ({ wallet: null as unknown }));
vi.mock('vaults-web-shared/wallet-frame.js', async (real) => ({
  ...(await real<typeof WalletFrame>()),
  walletInThisPage: () => t.wallet
}));

const WALLET = 'http://wallet.localhost:5180';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const ANN = { id: 'usr_ann', email: null, name: 'Ann' };
const CO = 'acc_Company01';
const LABEL = drawCompanyLabel();
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const identity = identityFromSecret(new Uint8Array(32).fill(9));
const words = seatKeysFor(identity, LABEL, 0);
const LEAF = 'a1'.repeat(32) as Hex;
const BOB = aSeat(7);
const VIEWING = toHex(randomBytes(32));
const WRAPPING = newWrappingKeypair();
const SEAT = {
  signerId: 'sig_ann',
  signingSecret: toHex(words.signingSecret),
  wrappingSecret: WRAPPING.secret,
  blinding: toHex(randomBytes(32)),
  scope: '44'.repeat(32)
};
const [FIRST, SECOND] = [newNonceSecret(), newNonceSecret()];
const annsCopy = (key: Hex) => ({
  seat: LEAF,
  sealed: toHex(
    sealPayKeyTo({
      account: ACCOUNT.toLowerCase() as Hex,
      seat: LEAF,
      key,
      sealingKey: sealingKeyPairOf(words.sealingSeed).publicKey
    })
  )
});
const bobsCopy = (key: Hex) => ({
  seat: BOB.seat,
  sealed: toHex(
    sealPayKeyTo({ account: ACCOUNT.toLowerCase() as Hex, seat: BOB.seat as Hex, key, sealingKey: BOB.sealingKey })
  )
});
const CHANGES = [FIRST, SECOND].map((key, i) => ({
  epoch: i + 1,
  keyCheck: keyCheckOf(CO, i + 1, companyKeyOfPayKey(key)),
  wraps: [bobsCopy(key), annsCopy(key)]
}));
const FILINGS = [
  {
    company: CO,
    version: 1,
    change: { kind: 'claim', entry: { statement: { seat: LEAF, signingKey: signingPublicKeyOf(SEAT.signingSecret) } } }
  },
  ...CHANGES.map((c, i) => ({ company: CO, version: 2 + i, change: { kind: 'rotate', ...c } }))
];

/** The person's wallet, answering each keyring ask with what it reads for that very ask, and keeping what it was asked. */
class Wallet implements Openable {
  readonly asks: KeyringRequest[] = [];
  private handler: ((event: MessageEvent) => void) | null = null;
  private readonly tab = {
    postMessage: (m: unknown) => {
      this.onAsk(m);
    },
    messageSource: new MessageChannel().port1
  };
  open(): WalletWindow | null {
    return this.tab;
  }
  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
    queueMicrotask(() => {
      this.deliver({ schema: READY_PING });
    });
  }
  removeEventListener(): void {
    this.handler = null;
  }
  setTimeout(): number {
    return 0;
  }
  clearTimeout(): void {
    /* nothing to clear */
  }
  private deliver(data: unknown): void {
    this.handler?.(new MessageEvent('message', { origin: WALLET, source: this.tab.messageSource, data }));
  }
  private onAsk(message: unknown): void {
    const ask = parseAsk(message, window.location.origin, Date.now());
    if (ask.kind !== 'keyring') throw new Error('opening a company asks the wallet for the saved keys');
    this.asks.push(ask);
    const answer = keyringAsTheWalletAnswers(identity, ask, (a) => a === ADDRESS);
    queueMicrotask(() => {
      this.deliver(answer);
    });
  }
}

const load = async () => {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', WALLET);
  const page = await import('./company-records.js');
  const keyring = await import('vaults-web-shared/keyring.js');
  keyring.signedInByAnotherScreen({ user: ANN, address: ADDRESS, created: true, session: {} });
  return { page, keyring };
};
let filingsServed: boolean;
/** The key the service serves this seat's copy of: the company's first, or the one in force as the seat was given it. */
let served: Hex;
beforeEach(() => {
  filingsServed = true;
  served = VIEWING;
  const requester = { origin: window.location.origin, name: 'x', rdns: 'x' };
  const saved = sealKeyring({ accounts: { [CO]: SEAT } }, savedKeysSealKey(identity, { requester, person: ANN.id }));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const route = `${String(init?.method ?? 'GET')} ${url}`;
    if (route === 'GET /api/me/keys') return Response.json({ keyBundle: saved.sealed, version: 1 });
    if (route === 'GET /api/accounts')
      return Response.json([
        {
          id: CO,
          inboxPublicKey: inboxPublicKey(VIEWING, CO),
          wrappedKeys: [
            {
              signerId: SEAT.signerId,
              ...wrapKey(served, WRAPPING.publicKey)
            }
          ]
        }
      ]);
    if (route === `POST /api/accounts/${CO}/unlock`) return Response.json({ company: LABEL, account: ACCOUNT });
    if (filingsServed && route === `GET /api/accounts/${CO}/directory`) return Response.json({ filings: FILINGS });
    return Response.json({ error: `no route for ${route}` }, { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the press that opens a company whose key was changed', () => {
  it("opens this seat's copy of every newer key, on a browser new to the company, with one question", async () => {
    const wallet = new Wallet();
    t.wallet = wallet;
    const { page, keyring } = await load();
    expect(await page.openWithYourAccount(ANN.id, CO)).toEqual({ of: 'done' });
    const open = keyring.ownPayKeyReleasedFor(CO);
    /* RED WHEN: the press asks for the saved keys alone, so the page goes on saying the company is not opened. */
    const opened = [];
    for (const c of CHANGES) opened.push(await open?.(c.wraps[1]!.sealed));
    expect(opened).toEqual([FIRST, SECOND]);
    /* RED WHEN: a second window opens for what one question answers. */
    expect(wallet.asks).toHaveLength(1);
    /* RED WHEN: a copy the wallet did not open is not known to have been asked, so the same press is offered for ever. */
    expect(CHANGES.map((c) => keyring.payKeyAskedOf(CO, c.wraps[0]!.sealed))).toEqual([true, true]);
    expect(await open?.(CHANGES[1]!.wraps[0]!.sealed)).toBeNull();
  });

  it("hands in this seat's own copies alone once the page knows its seat, and keeps them when the wallet is asked for something else", async () => {
    const wallet = new Wallet();
    t.wallet = wallet;
    const { page, keyring } = await load();
    await page.openWithYourAccount(ANN.id, CO);
    await page.openWithYourAccount(ANN.id, CO);
    /* RED WHEN: every seat's copy goes on being handed in by a page that knows which is its own. */
    expect(wallet.asks[1]!.payKeyCopies?.map((c) => c.seat)).toEqual([LEAF, LEAF]);
    await keyring.companyKeysForVaults(CO, WALLET, undefined, undefined, [
      {
        vault: 'd1'.repeat(32),
        reader: LEAF,
        parts: Array.from({ length: COPY_CELLS }, (_, i) => (i === 0 ? '01' : '00') + '00'.repeat(31))
      }
    ]);
    /* RED WHEN: a question about a vault forgets the keys opened before it, so the page asks for them again. */
    expect(await keyring.ownPayKeyReleasedFor(CO)?.(CHANGES[1]!.wraps[1]!.sealed)).toBe(SECOND);
  });

  it('opens the company for a signer seated after the change, whose served copy is of the newer key', async () => {
    served = companyKeyOfPayKey(SECOND);
    t.wallet = new Wallet();
    const { page, keyring } = await load();
    await page.openWithYourAccount(ANN.id, CO);
    /* RED WHEN: the wallet holds back a copy of a newer key the company published, and the page says it is not set up. */
    expect(keyring.viewingKeyFor({ id: CO, wrappedKeys: [] })).toBe(served);
    keyring.forgetLocally();
    served = toHex(randomBytes(32));
    keyring.signedInByAnotherScreen({ user: ANN, address: ADDRESS, created: true, session: {} });
    await page.openWithYourAccount(ANN.id, CO);
    /* RED WHEN: a page has the wallet open anything wrapped to the seat that the company never published. */
    expect(() => keyring.viewingKeyFor({ id: CO, wrappedKeys: [] })).toThrow(/not been granted access/u);
  });

  it('still opens the saved keys where the changes of the key are not served', async () => {
    filingsServed = false;
    const wallet = new Wallet();
    t.wallet = wallet;
    const { page, keyring } = await load();
    /* RED WHEN: a directory the service does not serve keeps the saved keys closed. */
    expect(await page.openWithYourAccount(ANN.id, CO)).toEqual({ of: 'done' });
    expect(keyring.canOpenCompanies(CO)).toBe(true);
    expect(wallet.asks[0]!.payKeyCopies).toBeUndefined();
  });
});
