import { afterEach, expect, it, vi } from 'vitest';

import { contractKeys, contractKeySources } from './contract-keys.js';
import { walletKeyMaterial } from './key-material.js';
import { keysOfPayments } from './proof-server.js';
import { provingKeysMissing } from './proving-keys-served.js';

afterEach(() => vi.unstubAllGlobals());

const answering = (answer: (file: string) => Response) => {
  vi.stubGlobal('location', new URL('http://wallet.test/any/page'));
  const asked: [string, string | undefined, string | undefined][] = [];
  vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
    asked.push([u, init?.method, init?.cache]);
    return answer(u);
  });
  return asked;
};
const COINS = ['zswap/10/spend.prover', 'zswap/10/output.prover'];
const PAYOUT = ['vault/keys/payout.prover', 'account/keys/recordPaymentFromVault.prover', ...COINS];

it("asks for each step's proving key, the account's it calls and the coins' own, once each, and downloads none", async () => {
  const asked = answering(() => new Response(null));
  expect(await provingKeysMissing(['payout', 'payout', 'mergeNotes'])).toEqual([]);
  // RED WHEN: a key is downloaded to see that it is there, or a kept answer is believed
  expect(asked).toEqual(
    [...PAYOUT.slice(0, 2), 'vault/keys/mergeNotes.prover', ...COINS].map((f) => [
      `http://wallet.test/keys/${f}`,
      'HEAD',
      'no-store'
    ])
  );
});

it('names a key that is not there, whether the host says so, sends a page in its place or gives no answer', async () => {
  const page = () => new Response(null, { headers: { 'content-type': 'text/html' } });
  const silent = () => {
    throw new TypeError('no answer');
  };
  for (const answer of [() => new Response(null, { status: 404 }), page, silent]) {
    answering(answer);
    expect(await provingKeysMissing(['payout'])).toEqual(PAYOUT);
  }
});

it.each([400, 403, 405, 501, 503])('a host that answers %i to this kind of ask stops no payment', async (status) => {
  /* Its refusal is commonly a page too. */
  answering(() => new Response(null, { status, headers: { 'content-type': 'text/html' } }));
  // RED WHEN: a host that has every key, and refuses only to be asked this way, can never pay a run
  expect(await provingKeysMissing(['payout'])).toEqual([]);
});

it('looks for no coin key where public money is paid, which spends none of the vault', async () => {
  const asked = answering(() => new Response(null));
  expect(await provingKeysMissing(['payoutUnshielded'])).toEqual([]);
  // RED WHEN: a public run is held up for a key it never uses
  expect(asked.map(([file]) => file.replace('http://wallet.test/keys/', ''))).toEqual([
    'vault/keys/payoutUnshielded.prover',
    'account/keys/recordPaymentFromVault.prover'
  ]);
});

it('looks for the very files a proof reads: every key a payment is proved with, here or at a server', async () => {
  const read: string[] = [];
  vi.stubGlobal('fetch', async (u: string | URL) => {
    read.push(String(u).replace('http://wallet.test/keys/', ''));
    return new Response(null, { status: 404 });
  });
  const network = walletKeyMaterial('http://wallet.test/keys');
  const own = keysOfPayments(contractKeys(contractKeySources('http://wallet.test/keys')));
  const named = (circuit: string) => `contract:${'c1'.repeat(32)}/${circuit}?vk=${'ab'.repeat(32)}`;
  await Promise.allSettled([
    network.lookupKey('midnight/zswap/spend'),
    network.lookupKey('midnight/zswap/output'),
    own.resolveKeyLocation(named('payout')),
    own.resolveKeyLocation(named('recordPaymentFromVault'))
  ]);
  const looked: string[] = [];
  vi.stubGlobal('location', new URL('http://wallet.test/any/page'));
  vi.stubGlobal('fetch', async (u: string) => {
    looked.push(u.replace('http://wallet.test/keys/', ''));
    return new Response(null);
  });
  await provingKeysMissing(['payout']);
  // RED WHEN: the wallet SDK reads a coin's key from another place, so the look passes a run that then stops for it
  for (const file of COINS) expect(read).toContain(file);
  // RED WHEN: a payment proved at a server is said to need no key from here
  expect(read.some((file) => file.startsWith('vault/'))).toBe(true);
  expect(looked).toEqual(PAYOUT);
});
