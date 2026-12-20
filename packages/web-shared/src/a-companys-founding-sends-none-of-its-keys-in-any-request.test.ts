import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import { parseAsk } from 'midnight-identity/profile/request';
import { afterEach, describe, expect, it } from 'vitest';

import { payoutSeedOfPayKey } from '../../../src/core/company-key.js';
import { parseCanonical, type Sealed, toHex, unseal, unwrapKey } from '../../../src/core/crypto.js';
import { purposeKey, PURPOSES } from '../../../src/core/sealed-records.js';
import {
  foundedAsTheWalletAnswers,
  keyringAsTheWalletAnswers,
  savedKeysSealKey
} from '../../../src/testing/a-wallet-founds-a-company.js';
import { bodyField, bodyList, bodyString } from '../../../src/testing/answer-body.js';
import * as creation from './company-creation.js';
import * as keyring from './keyring.js';
import { openKeyring } from './keyring-blob.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/*
 * The founding goes through the page's own transport with fetch replaced by a recorder, and every address, header and
 * body that left is read for the plaintext of each secret, so a key sent under any other name is found too.
 */

const US = 'https://payroll.example';
const WALLET = 'https://wallet.example';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const A = { id: 'usr_a', email: null, name: 'Priya' };
const identity = identityFromWords(TEST_MNEMONIC);
const ACCOUNT = 'c0'.repeat(32);
const A_COMPANY = { name: 'Acme Ltd', signers: [{ name: 'Priya', role: 'admin' as const }], threshold: 1 };

/** The wallet, answering the keyring ask with its own code, and founding a company as it does. */
class Wallet implements Openable {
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
    queueMicrotask(() => this.deliver({ schema: READY_PING }));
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
    let answer: unknown;
    try {
      const ask = parseAsk(message, US, Date.now());
      if (ask.kind !== 'keyring') answer = { schema: 'nothing-given' };
      else {
        const holds = (a: string) => a === ADDRESS;
        answer = ask.drawLabel
          ? foundedAsTheWalletAnswers(identity, ask, holds)
          : keyringAsTheWalletAnswers(identity, ask, holds);
      }
    } catch {
      answer = { schema: 'nothing-given' };
    }
    queueMicrotask(() => this.deliver(answer));
  }
}

/** Everything the page sent: the address, every header and the body of each request, in order. */
interface Sent {
  readonly route: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
});

const recordingService = (): Sent[] => {
  const sent: Sent[] = [];
  let saved: { bundle: unknown; version: number } = { bundle: null, version: 0 };
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body === undefined ? '' : String(init.body);
    const asked: unknown = body === '' ? undefined : JSON.parse(body);
    sent.push({
      route: `${String(init?.method ?? 'GET')} ${url}`,
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body
    });
    const json = (status: number, b: unknown): Response =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const route = `${String(init?.method ?? 'GET')} ${url}`.replace(/acc_[A-Za-z0-9_-]{12}/u, 'acc_X');
    switch (route) {
      case 'GET /api/me/keys':
        return json(200, { keyBundle: saved.bundle, version: saved.version });
      case 'PUT /api/me/keys':
        saved = { bundle: bodyField(asked, 'keyBundle'), version: saved.version + 1 };
        return json(200, { version: saved.version });
      case 'POST /api/accounts':
        return json(201, {
          account: { id: bodyString(bodyField(bodyField(asked, 'founding'), 'account'), 'id') },
          state: 'made'
        });
      case 'POST /api/accounts/acc_X/creation':
        return json(201, { account: ACCOUNT, state: 'deploy-sent', txRef: 'tx' });
      case 'GET /api/accounts/acc_X/call-state':
        return json(200, {
          account: ACCOUNT,
          blockHash: '00'.repeat(32),
          accountState: 'U1RBVEU=',
          parameters: 'UEFSQU1T'
        });
      default:
        return json(404, { error: `no route for ${route}` });
    }
  };
  return sent;
};

/** A sealed value as a request body carries it. */
const sealedOf = (v: unknown): Sealed => ({
  iv: bodyString(v, 'iv'),
  tag: bodyString(v, 'tag'),
  body: bodyString(v, 'body')
});

/** Each secret, by what it is, in the forms it could travel in: lowercase hex, and base64 of its bytes. */
const formsOf = (hex: string): string[] => {
  const h = hex.toLowerCase().replace(/^0x/u, '');
  return [h, Buffer.from(h, 'hex').toString('base64')];
};

/** The names of the secrets found in `texts`. */
const foundIn = (texts: readonly string[], secrets: ReadonlyMap<string, string>): string[] =>
  [...secrets]
    .filter(
      ([, value]) =>
        value.length >= 32 && formsOf(value).some((f) => texts.some((t) => t.toLowerCase().includes(f.toLowerCase())))
    )
    .map(([name]) => name);

describe("A COMPANY'S FOUNDING SENDS THE SERVICE NONE OF ITS KEYS", () => {
  it("NO ADDRESS, HEADER OR BODY OF THE FOUNDING CARRIES THE COMPANY'S KEY, A KEY MADE FROM IT, THE SEAT'S SECRETS OR THE FIRST STATE'S SECRETS", async () => {
    const sent = recordingService();
    keyring.signedInByAnotherScreen({ user: A, address: ADDRESS, created: true, session: {} });
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US);
    const founding = bodyField(JSON.parse(sent.find((s) => s.route === 'POST /api/accounts')!.body), 'founding');
    const id = bodyString(bodyField(founding, 'account'), 'id');
    /* The seat as the saved keys the wallet sealed hold it, opened here with the wallet's key: this page never holds it. */
    const put = JSON.parse(sent.find((s) => s.route === 'PUT /api/me/keys')!.body);
    const mine = openKeyring(
      sealedOf(bodyField(put, 'keyBundle')),
      savedKeysSealKey(identity, { requester: { origin: US, name: 'x', rdns: 'x' }, person: A.id })
    ).keyring.accounts[id]!;
    const wrapped = bodyList(bodyField(founding, 'account'), 'wrappedKeys')[0];
    const viewingKey = unwrapKey(
      { ...sealedOf(wrapped), ephemeral: bodyString(wrapped, 'ephemeral') },
      mine.wrappingSecret
    );
    const state = parseCanonical<{
      blinding: { assetBlinding: string; payRecordKey: string };
    }>(unseal(sealedOf(bodyField(bodyField(founding, 'state'), 'sealed')), viewingKey));

    const secrets = new Map<string, string>([
      ['the company key', viewingKey],
      ...PURPOSES.map((p) => [`the ${p} key`, purposeKey(viewingKey, id, p)] as [string, string]),
      ["the seat's signing secret", mine.signingSecret],
      ["the seat's wrapping secret", mine.wrappingSecret],
      ["the seat's blinding", mine.blinding],
      ["the seat's opening salt", mine.opening?.salt ?? ''],
      ['the asset blinding', state.blinding.assetBlinding],
      ['the pay record key', state.blinding.payRecordKey],
      ['the first payout seed', payoutSeedOfPayKey(state.blinding.payRecordKey)]
    ]);
    for (const [name, value] of secrets) expect(value, name).toMatch(/^[0-9a-f]{32,}$/iu);

    expect(sent.length).toBeGreaterThan(2);
    const texts = sent.flatMap((s) => [s.url, s.body, JSON.stringify(s.headers)]);
    /* RED WHEN: any request of the founding carries the plaintext of the company's key, a key made from it, a secret of the founding seat or a secret of the first state, in its address, a header or its body. */
    expect(foundIn(texts, secrets)).toEqual([]);

    /* RED WHEN: the page's own transport adds a header beyond the content type and the signed-in person's id. */
    for (const s of sent)
      expect(
        Object.keys(s.headers)
          .sort()
          .filter((h) => h !== 'content-type' && h !== 'x-signed-in-as'),
        s.route
      ).toEqual([]);
  });

  it('THE SCAN FINDS A KEY IN AN ADDRESS, A HEADER AND A BODY, IN HEX AND IN BASE64', () => {
    const key = toHex(new Uint8Array(32).fill(7));
    const secrets = new Map([['k', key]]);
    /* RED WHEN: the scan stops reading hex, base64, addresses, headers or bodies, so a founding that sent a key would pass. */
    expect(foundIn([`/api/x?k=${key}`], secrets)).toEqual(['k']);
    expect(foundIn([JSON.stringify({ 'x-k': key.toUpperCase() })], secrets)).toEqual(['k']);
    expect(foundIn([JSON.stringify({ a: { b: Buffer.from(key, 'hex').toString('base64') } })], secrets)).toEqual(['k']);
    expect(foundIn(['/api/x?k=nothing'], secrets)).toEqual([]);
  });
});
