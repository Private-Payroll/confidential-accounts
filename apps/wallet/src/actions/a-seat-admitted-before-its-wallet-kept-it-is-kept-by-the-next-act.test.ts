import { x25519 } from '@noble/curves/ed25519.js';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { type Hex, signingPublicKeyOf, toHex, wrapKey } from 'vaults-core/core/crypto.js';
import type { SignerOffer } from 'vaults-core/core/invitation.js';
import { aServedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import type * as companyJudgesModule from 'vaults-web-shared/company-judges.js';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';
import type { PendingSeat } from 'vaults-web-shared/keyring-entry-readers.js';
import { RecordsNotReadYet } from 'vaults-web-shared/records-as-anchored.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { describe, expect, it, vi } from 'vitest';

import { aChainServing, aKeyringReading, aStepContext, intent } from './a-company-reach.test-support.js';
import { firstReadsAnswered } from './step-views.test-support.js';

// A seat taken by address and admitted before its own wallet kept it is kept by the next act on the company, under
// the id of the wrap its seat opens. The judges are stood in: what they believe of the roster is each case's.

const t = vi.hoisted(() => ({ roster: null as unknown, keys: async (): Promise<unknown> => ({}) }));
vi.mock(
  'vaults-web-shared/the-wallets-store.js',
  () => import('vaults-web-shared/testing/a-browser-for-each-wallet.js')
);
vi.mock('vaults-web-shared/company-judges.js', async (real) => ({
  ...(await real<typeof companyJudgesModule>()),
  companyJudges: () => ({ companyKeysFor: () => t.keys(), openedHere: async () => t.roster })
}));

const { companyReachFor } = await import('./company-reach.js');

const secret = newSecret();
const identity = identityFromSecret(secret);
const LABEL = drawCompanyLabel();
const ACCOUNT = 'c0'.repeat(32);
const LEAF = 'aa'.repeat(32);
const WRAPPING = toHex(x25519.utils.randomSecretKey()) as Hex;
const OTHERS = toHex(x25519.utils.randomSecretKey()) as Hex;
/* The seat this wallet's words make for the company: the one it took by address. */
const SIGNING = toHex(seatKeysFor(identity, LABEL, 0).signingSecret) as Hex;
/* The seat offered by the link the person took: what the reach never reads. */
const OFFER: SignerOffer = {
  kind: 'signer',
  name: 'Dee',
  role: 'approver',
  seat: { nonce: '0a'.repeat(32), secret: '0b'.repeat(32) },
  invited: {
    terms: { company: 'acc_1', invitation: 'inv', person: 'dee', name: 'Dee', role: 'approver' },
    signedBy: '0c'.repeat(32),
    signature: '0d'.repeat(64)
  }
};
const WAITING = {
  accountId: 'acc_1',
  signingPublicKey: signingPublicKeyOf(SIGNING).toLowerCase(),
  signingSecret: SIGNING,
  wrappingSecret: WRAPPING,
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32),
  seat: 0,
  opening: {
    publicKey: '05'.repeat(32),
    scope: '04'.repeat(32),
    blinding: '03'.repeat(32),
    salt: '06'.repeat(32),
    walletKey: { tag: 'schnorr', value: '07'.repeat(32) }
  },
  joining: {
    invitation: 'inv',
    acceptance: '08'.repeat(32),
    inbox: '09'.repeat(32),
    label: LABEL,
    account: ACCOUNT,
    offer: OFFER,
    confirmed: true as const
  }
} satisfies PendingSeat;
const wrapTo = (secretKey: Hex, signerId: string) => ({
  signerId,
  ...wrapKey('11'.repeat(32), toHex(x25519.getPublicKey(Buffer.from(secretKey, 'hex'))) as Hex)
});
const SEALED = (wrapped: ReturnType<typeof wrapTo>[]) =>
  aServedAccount('acc_1', [], { companyLabel: LABEL, contractAddress: ACCOUNT, wrappedKeys: wrapped });
const why = (key: string) => ({ key });
const activeAt = (id: string, leaf: string, status = 'active') => ({
  id: 'acc_1',
  signers: [
    { id: 'sgn_ada', status: 'active', leafCommitment: 'bb'.repeat(32) },
    { id, status, leafCommitment: leaf }
  ]
});

const world = (
  o: { seats?: string[]; account?: { status: number; body: unknown }; roster?: unknown; waiting?: PendingSeat } = {}
) => {
  const waiting = o.waiting ?? WAITING;
  let keys: Keyring = { accounts: {}, pendingSeats: { [WAITING.signingPublicKey]: waiting } };
  const order: string[] = [];
  const roster = o.roster ?? activeAt('sgn_dee', LEAF);
  const chain = aChainServing({
    indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' },
    holders: async () => ({
      ...holdersAdopting([]),
      seats: o.seats ?? [LEAF, 'bb'.repeat(32)],
      account: accountAddressFrom(ACCOUNT),
      founding: 'bb'.repeat(32)
    }),
    callState: async () => null
  });
  const builder = aWorkerAnswering({
    ownSeat: async (s) => (s.signingSecret === SIGNING ? LEAF : 'cc'.repeat(32))
  });
  const answer = o.account ?? { status: 200, body: SEALED([wrapTo(OTHERS, 'sgn_ada'), wrapTo(WRAPPING, 'sgn_dee')]) };
  const ctx = aStepContext({
    intent: intent('give-vault-keys', { record: 'acc_1', company: LABEL, account: ACCOUNT }),
    person: 'dee',
    held: { identity, secret },
    step: 1,
    steps: 3,
    call: firstReadsAnswered(async () => answer),
    tell: () => undefined,
    keys,
    keyring: aKeyringReading(
      () => structuredClone(keys),
      async (change) => {
        order.push('kept');
        keys = change(structuredClone(keys));
      }
    )
  });
  const reached = () => {
    t.roster = roster;
    return companyReachFor(ctx, chain, builder, why);
  };
  return { ctx, chain, builder, keysNow: () => keys, order, reached };
};

describe('a seat taken by address and admitted before its own wallet kept it is kept by the next act on the company', () => {
  it("keeps the waiting seat as the company's seat, under the id of the wrap its seat opens, when the roster names it there", async () => {
    const w = world();
    const r = await w.reached();
    /* RED WHEN: the seat stays only in the waiting seats, or is kept under another wrap's id. */
    expect(w.keysNow().accounts['acc_1']).toEqual({
      signerId: 'sgn_dee',
      signingSecret: SIGNING,
      wrappingSecret: WRAPPING,
      blinding: WAITING.blinding,
      scope: WAITING.scope,
      seat: 0,
      opening: WAITING.opening
    });
    expect(r.seat.signerId).toBe('sgn_dee');
    expect(r.leaf).toBe(LEAF);
    /* The waiting seat stays as it was: a seat held is never dropped. */
    expect(w.keysNow().pendingSeats).toEqual({ [WAITING.signingPublicKey]: WAITING });
    /* RED WHEN: a seat the person confirmed and the chain seats is used without its company pinned to the confirmed account. */
    expect(w.keysNow().pins?.[LABEL]).toMatchObject({ account: ACCOUNT, from: 'invited' });
    expect(w.order).toEqual(['kept', 'kept']);
  });

  it('never pins a waiting seat the person did not confirm, or one confirmed for another account, and refuses the reach', async () => {
    const { confirmed: _no, ...unconfirmed } = WAITING.joining;
    for (const waiting of [
      { ...WAITING, joining: unconfirmed },
      { ...WAITING, joining: { ...WAITING.joining, account: 'c1'.repeat(32) } }
    ]) {
      const w = world({ waiting });
      /* RED WHEN: a waiting seat is pinned, or reached, though the person never confirmed this company's fingerprint for it. */
      await expect(w.reached()).rejects.toMatchObject({ words: { key: 'no-pin' } });
      expect([w.order, w.keysNow().accounts, w.keysNow().pins]).toEqual([[], {}, undefined]);
    }
  });

  it('RED WHEN: a waiting seat is kept that the roster does not name active at the leaf the chain holds, or the chain does not hold, or the service will not show', async () => {
    const cases = [
      world({ roster: activeAt('sgn_dee', 'dd'.repeat(32)) }),
      world({ roster: activeAt('sgn_dee', LEAF, 'leaver') }),
      world({ roster: activeAt('sgn_bo', LEAF) }),
      world({ account: { status: 403, body: { error: 'not a member' } } }),
      world({ account: { status: 200, body: SEALED([wrapTo(OTHERS, 'sgn_dee')]) } })
    ];
    for (const w of cases) {
      await expect(w.reached()).rejects.toMatchObject({ words: { key: 'no-seat' } });
      /* The company is pinned once the chain seats the confirmed seat's leaf; the seat itself is not kept. */
      expect(w.keysNow().accounts).toEqual({});
    }
    /* A waiting seat whose leaf the chain does not hold pins nothing. */
    const unseated = world({ seats: ['bb'.repeat(32)] });
    await expect(unseated.reached()).rejects.toMatchObject({ words: { key: 'no-pin' } });
    expect([unseated.order, unseated.keysNow().pins]).toEqual([[], undefined]);
  });

  it('a wallet that holds no key the records need yet is told to wait to be admitted, in words of its own', async () => {
    const w = world();
    const before = t.keys;
    t.keys = () => Promise.reject(new RecordsNotReadYet({ stop: 'unreadable', seq: 24, anchoredBy: null }));
    try {
      /* RED WHEN: an act pressed while waiting for a seat ends with no word in the window. */
      await expect(w.reached()).rejects.toMatchObject({ words: { key: 'act.reach.why.records-not-read-yet' } });
    } finally {
      t.keys = before;
    }
  });
});
