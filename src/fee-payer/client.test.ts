/**
 * The web process's fee payer is a client, wired from two settings or not at all: what it decides before a request
 * leaves, and how it reads a failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { productFiles, productRoots } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

import { FEE_PAYER_SECRET_SETTING, FEE_PAYER_URL_SETTING } from '../settings.js';
import { feePayerAddress, feePayerFrom, RemoteFeeSponsor } from './client.js';
import type { TransactionCodec } from './service.js';

const SECRET = 'not-a-secret: a test literal of enough length';
const codec: TransactionCodec = {
  read: (b) => JSON.parse(Buffer.from(b).toString()),
  write: (tx) => new Uint8Array(Buffer.from(JSON.stringify(tx)))
};
const unreachable = async (): Promise<Response> => {
  throw new TypeError('fetch failed');
};

describe('where the fee payer comes from', () => {
  /* RED WHEN: an unconfigured deployment gets a fee payer, or a refusal. */
  it('neither setting: no fee payer, and no complaint', () => {
    expect(() => feePayerFrom({}, codec)).not.toThrow();
    expect(feePayerFrom({}, codec)).toBeNull();
    expect(feePayerFrom({ [FEE_PAYER_URL_SETTING]: '  ' }, codec)).toBeNull();
  });

  /* RED WHEN: a half-configured deployment starts quietly without its fee payer. */
  it('one setting without the other is refused, naming both', () => {
    expect(() => feePayerFrom({ [FEE_PAYER_URL_SETTING]: 'https://fees.example/' }, codec)).toThrow(
      new RegExp(`${FEE_PAYER_URL_SETTING} is set and ${FEE_PAYER_SECRET_SETTING} is not`)
    );
    expect(() => feePayerFrom({ [FEE_PAYER_SECRET_SETTING]: SECRET }, codec)).toThrow(
      new RegExp(`${FEE_PAYER_SECRET_SETTING} is set and ${FEE_PAYER_URL_SETTING} is not`)
    );
  });

  /* RED WHEN: the transport rule is loosened, so the secret can cross a network in the clear. */
  it('the secret never crosses a network in the clear', () => {
    expect(String(feePayerAddress('http://fees.example/'))).toMatch(/not https/);
    expect(String(feePayerAddress('http://10.0.0.5:6310/'))).toMatch(/not https/);
    expect(String(feePayerAddress('ftp://127.0.0.1/'))).toMatch(/not https/);
    expect(feePayerAddress('http://127.0.0.1:6310')).toBeInstanceOf(URL);
    expect(feePayerAddress('http://localhost:6310/')).toBeInstanceOf(URL);
    expect(feePayerAddress('http://[::1]:6310/')).toBeInstanceOf(URL);
    expect(feePayerAddress('https://fees.example')).toBeInstanceOf(URL);
  });

  /* RED WHEN: credentials or a query in the address are accepted. */
  it('the address carries no credentials', () => {
    expect(String(feePayerAddress('https://user:pw@fees.example/'))).toMatch(/carries credentials/);
    expect(String(feePayerAddress('https://:pw@fees.example/'))).toMatch(/carries credentials/);
    expect(String(feePayerAddress('https://fees.example/?secret=x'))).toMatch(/carries credentials/);
    expect(String(feePayerAddress('https://fees.example/#x'))).toMatch(/carries credentials/);
    expect(String(feePayerAddress('not an address'))).toMatch(/is not an address/);
  });

  /* RED WHEN: the trailing slash is not added, so the calls resolve beside the last segment. */
  it('calls are made under the address, not beside it', () => {
    const u = feePayerAddress('https://fees.example/payer');
    if (!(u instanceof URL)) throw new Error(u);
    expect(new URL('fee', u).toString()).toBe('https://fees.example/payer/fee');
  });

  /* RED WHEN: a fully configured deployment does not get a client. */
  it('both settings: a client', () => {
    expect(
      feePayerFrom(
        {
          [FEE_PAYER_URL_SETTING]: 'http://127.0.0.1:6310',
          [FEE_PAYER_SECRET_SETTING]: SECRET
        },
        codec
      )
    ).toBeInstanceOf(RemoteFeeSponsor);
  });
});

describe('what the client decides before a request leaves', () => {
  const client = (fetchImpl: ConstructorParameters<typeof RemoteFeeSponsor>[3]) =>
    new RemoteFeeSponsor(new URL('http://127.0.0.1:1/'), SECRET, codec, fetchImpl);
  /* What a call was refused with: anything but an Error thrown is a failure of the case. */
  const refusalOf = async (call: Promise<unknown>): Promise<Error> => {
    const thrown = await call.then(
      () => null,
      (e: unknown) => e
    );
    if (!(thrown instanceof Error)) throw new Error('the call was not refused with an error');
    return thrown;
  };

  /* RED WHEN: the client asks for a fee without a company to record it against. */
  it('refuses to ask for a fee without a company', async () => {
    let asked = false;
    const c = client(async () => {
      asked = true;
      return new Response('{}');
    });
    const refused = await refusalOf(c.addFeeToHandBack({ n: 1 }, new Date()));
    expect(refused.message).toMatch(/which company/);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(asked).toBe(false);
  });

  /* RED WHEN: an unreachable fee payer at the fee step is reported as an unknown outcome. */
  it('a fee request that never arrived sent nothing', async () => {
    const c = client(unreachable);
    c.payingFor('acc');
    const failed = await refusalOf(c.addFeeToHandBack({ n: 1 }, new Date()));
    /* RED WHEN: a person is shown the network library's own words, or the operator loses them. */
    expect(failed.message).toBe('the fee payer could not be reached, so it added no fee. Nothing was sent.');
    expect(failed.cause).toMatchObject({ message: 'fetch failed' });
    expect(saysNothingWasSent(failed)).toBe(true);
  });

  /* RED WHEN: a refusing answer is read as a booking because it happens to carry the fields. */
  it('a refusing answer is a refusal, whatever else it carries', async () => {
    const c = client(
      async () =>
        new Response(JSON.stringify({ tx: Buffer.from('{"paid":1}').toString('base64') }), {
          status: 500
        })
    );
    c.payingFor('acc');
    const refused = await refusalOf(c.addFeeToHandBack({ n: 1 }, new Date()));
    expect(refused, 'an error answer was taken as a fee added').toBeInstanceOf(Error);
    expect(saysNothingWasSent(refused)).toBe(true);
  });

  /* RED WHEN: the secret is not sent, or is sent somewhere other than the authorization header. */
  it('presents the secret in the authorization header only', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const c = client(async (url: string, init?: RequestInit) => {
      seen.push({ url, init: init ?? {} });
      return new Response(JSON.stringify({ tx: Buffer.from('{"paid":1}').toString('base64') }));
    });
    c.payingFor('acc');
    expect(await c.addFeeToHandBack({ n: 1 }, new Date())).toEqual({ finalised: { paid: 1 } });
    expect(seen).toHaveLength(1);
    expect(new Headers(seen[0]!.init.headers).get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(seen[0]!.url).not.toContain(SECRET);
  });
});

describe('the web process can reach a fee payer only through this client', () => {
  const ROOT = join(import.meta.dirname, '..', '..');
  const code = (text: string): string =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n');
  /* RED WHEN: a shipped module other than the class's own file builds a fee payer over a wallet. */
  it('no shipped module builds a fee payer over a wallet', () => {
    /* The scripts hold the wallets a launcher funds: they are what builds one and hands it in. */
    const shipped = productRoots(ROOT).filter((at) => at !== 'scripts');
    const building = productFiles(ROOT, shipped)
      .filter((f) => !/\.test(-support)?\.tsx?$/.test(f))
      .filter((f) =>
        /new\s+WalletFeeSponsor\b|sponsorWalletOver|feePayerOver|bringUpWallet/.test(
          code(readFileSync(join(ROOT, f), 'utf8'))
        )
      );
    expect(building).toEqual([]);
  });
});
