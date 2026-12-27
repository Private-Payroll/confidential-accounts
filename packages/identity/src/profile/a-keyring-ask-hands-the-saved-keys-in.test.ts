import { describe, expect, it, vi } from 'vitest';

vi.mock('./act-intents.js', () => ({
  ACT_INTENTS: Object.freeze({ 'move-between-vaults': { fields: { vault: 'vault' } } })
}));

import { readActEnded } from './act-channel.js';
import { SEALED_SECRET_BYTES } from './ask-handed-in.js';
import { ACT_ENDED_SCHEMA } from './channel.js';
import { companyLabelOf, readAccountAddress } from './company-label.js';
import { type ActRequest, type KeyringRequest, parseAsk, RequestError } from './request.js';
import { KEYRING_RELEASE_SCHEMA, readKeyringRelease, readKeysRead } from './unlock.js';

/* A keyring ask hands the saved keys in sealed for the wallet to read; an action's end answer never carries a copy. */

const NOW = 1_755_000_000_000;
const PAGE = 'https://app.payroll.example';
const SEALED = { iv: '00'.repeat(12), tag: '', body: 'ab'.repeat(40) };
const SERVED = {
  accountId: 'acc_aaaaaaaaaaaa',
  inboxPublicKey: 'c1'.repeat(32),
  wrappedKeys: [
    {
      signerId: 'sgn_aaaaaaaaaa',
      iv: '01'.repeat(12),
      tag: '02'.repeat(16),
      body: '03'.repeat(64),
      ephemeral: '04'.repeat(32)
    }
  ]
};

const keyringAsk = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'keyring',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'To read your companies.',
  nonce: 'n1',
  expiresAt: NOW + 600_000,
  person: 'usr_a',
  keyring: { sealed: SEALED, version: 3 },
  served: [SERVED],
  tidy: [{ record: 'acc_bbbbbbbbbbbb', what: 'aside' }],
  ...over
});
const keyringAskRead = (raw: unknown): KeyringRequest => {
  const ask = parseAsk(raw, PAGE, NOW);
  if (ask.kind !== 'keyring') throw new Error('this ask was read as another kind than a keyring ask');
  return ask;
};
const actAskRead = (raw: unknown): ActRequest => {
  const ask = parseAsk(raw, PAGE, NOW);
  if (ask.kind !== 'act') throw new Error('this ask was read as another kind than an act ask');
  return ask;
};
const refusal = (raw: unknown): string => {
  try {
    parseAsk(raw, PAGE, NOW);
  } catch (e) {
    if (e instanceof RequestError) return e.code;
    throw e;
  }
  return 'accepted';
};

describe('A KEYRING ASK HANDS THE SAVED KEYS IN, FOR THE WALLET TO READ', () => {
  it('carries the saved keys, the served keys and the asked changes for a company that exists, as given', () => {
    const k = keyringAskRead(keyringAsk());
    /* RED WHEN: an ask that is not starting a company is refused for handing the saved keys in, so the page must open them. */
    expect(k.keyring).toEqual({ sealed: SEALED, version: 3 });
    expect(k.served).toEqual([SERVED]);
    expect(k.tidy).toEqual([{ record: 'acc_bbbbbbbbbbbb', what: 'aside' }]);
  });

  it('refuses served keys or changes with no saved keys, and anything outside their shapes', () => {
    const { keyring: _gone, ...noKeys } = keyringAsk();
    /* RED WHEN: served keys are read with no saved keys to read a seat from. */
    expect(refusal(noKeys)).toBe('malformed-field');
    /* RED WHEN: a served key carrying a field its shape does not name, a seat's secret say, is read. */
    expect(refusal(keyringAsk({ served: [{ ...SERVED, wrappingSecret: '05'.repeat(32) }] }))).toBe('malformed-field');
    expect(refusal(keyringAsk({ served: [{ ...SERVED, inboxPublicKey: 'not hex' }] }))).toBe('malformed-field');
    /* RED WHEN: a change the wallet does not make is read. */
    expect(refusal(keyringAsk({ tidy: [{ record: 'acc_bbbbbbbbbbbb', what: 'drop-the-seat' }] }))).toBe(
      'malformed-field'
    );
    expect(refusal(keyringAsk({ served: Array.from({ length: 65 }, () => SERVED) }))).toBe('malformed-field');
  });
});

describe("AN ACTION'S END ANSWER SAYS WHAT THE SAVED KEYS HOLD THAT IS NOT SECRET", () => {
  const ended = (keys: unknown) => ({
    schema: ACT_ENDED_SCHEMA,
    nonce: 'n1',
    intent: 'move-between-vaults',
    ended: 'done',
    step: 1,
    steps: 1,
    unconfirmed: 0,
    ...(keys === undefined ? {} : { keys })
  });
  const KEYS = {
    seats: {},
    viewing: {},
    metadata: { counter: 2 },
    holder: 'a5'.repeat(32),
    resealed: null,
    unread: [],
    readOnly: false
  };

  it('carries the seats and metadata, one viewing key at most, and never a copy', () => {
    expect(readActEnded(ended(KEYS), { nonce: 'n1', intent: 'move-between-vaults' })?.keys).toEqual(KEYS);
    const SEAT_SHOWN = {
      signerId: 'sgn_aaaaaaaaaa',
      signingPublicKey: 'a1'.repeat(32),
      wrappingPublicKey: 'a2'.repeat(32),
      scope: 'a3'.repeat(32)
    };
    const one = { ...KEYS, seats: { acc_aaaaaaaaaaaa: SEAT_SHOWN }, viewing: { acc_aaaaaaaaaaaa: 'a4'.repeat(32) } };
    /* RED WHEN: the action's own company's key is not read, so a page that acted with its keys closed asks again. */
    expect(readActEnded(ended(one), { nonce: 'n1', intent: 'move-between-vaults' })?.keys).toEqual(one);
    /* RED WHEN: an end answer hands the page more than its own company's key. */
    const two = {
      ...one,
      seats: { ...one.seats, acc_bbbbbbbbbbbb: SEAT_SHOWN },
      viewing: { ...one.viewing, acc_bbbbbbbbbbbb: 'a6'.repeat(32) }
    };
    expect(readActEnded(ended(two), { nonce: 'n1', intent: 'move-between-vaults' })).toBeNull();
    expect(
      readActEnded(ended({ ...one, resealed: { sealed: SEALED, ifVersion: 3 } }), {
        nonce: 'n1',
        intent: 'move-between-vaults'
      })
    ).toBeNull();
    /* RED WHEN: an end answer carries a seat's secret in a field the shape does not name. */
    expect(
      readActEnded(ended({ ...KEYS, signingSecret: '11'.repeat(32) }), { nonce: 'n1', intent: 'move-between-vaults' })
    ).toBeNull();
  });
});

describe("AN ACTION ASK HANDS IN ITS OWN COMPANY'S SERVED KEYS, AND NO MORE", () => {
  const actAsk = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'act',
    requester: { name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'To make a vault.',
    nonce: 'n1',
    expiresAt: NOW + 600_000,
    intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) },
    person: 'usr_a',
    keyring: { sealed: SEALED, version: 3 },
    served: [SERVED],
    ...over
  });

  it("reads one company's served keys with the saved keys, as a keyring ask reads them", () => {
    /* RED WHEN: the act ask cannot carry its own company's served keys, so its end answer can give no viewing key. */
    expect(actAskRead(actAsk()).served).toEqual([SERVED]);
  });

  it("refuses more than one company's, any with no saved keys, and any outside the shape", () => {
    /* RED WHEN: an action ask can have the wallet open a company the action is not about. */
    expect(refusal(actAsk({ served: [SERVED, { ...SERVED, accountId: 'acc_bbbbbbbbbbbb' }] }))).toBe('not-an-act');
    const { person: _p, keyring: _k, ...bare } = actAsk();
    expect(refusal(bare)).toBe('not-an-act');
    expect(refusal(actAsk({ served: [{ ...SERVED, wrappingSecret: '05'.repeat(32) }] }))).toBe('not-an-act');
  });
});

describe('A COMPANY NAMED BESIDE OPENING THE SAVED KEYS', () => {
  const LABEL = companyLabelOf(new Uint8Array(32).fill(0x3d));
  const ACCOUNT = readAccountAddress('c0'.repeat(32));
  if (ACCOUNT === null) throw new Error('the account of this test is not an account address');

  it('is read only with the company, its account and the saved keys, and only as yes', () => {
    const k = keyringAskRead(keyringAsk({ company: LABEL, account: ACCOUNT, companyIfOnChain: true }));
    /* RED WHEN: the wallet does not read that the company was named beside opening the saved keys, so a failed check blocks them. */
    expect([k.company, k.account, k.companyIfOnChain]).toEqual([LABEL, ACCOUNT, true]);
    const {
      keyring: _gone,
      served: _s,
      tidy: _t,
      ...noKeys
    } = keyringAsk({ company: LABEL, account: ACCOUNT, companyIfOnChain: true });
    /* RED WHEN: a company is named beside opening the saved keys with no company, no account, no saved keys, or as anything but yes. */
    expect([
      refusal(keyringAsk({ companyIfOnChain: true })),
      refusal(keyringAsk({ company: LABEL, companyIfOnChain: true })),
      refusal(noKeys),
      refusal(keyringAsk({ company: LABEL, account: ACCOUNT, companyIfOnChain: 'yes' })),
      refusal(keyringAsk({ company: LABEL, account: ACCOUNT, companyIfOnChain: false }))
    ]).toEqual(['malformed-field', 'malformed-field', 'malformed-field', 'malformed-field', 'malformed-field']);
  });

  it('takes an answer for no company as the saved keys opened alone, and still refuses one for another company', () => {
    const answer = (company: string | null, account: string | null) =>
      readKeyringRelease(
        {
          schema: KEYRING_RELEASE_SCHEMA,
          origin: PAGE,
          person: 'usr_a',
          signedInAs: null,
          company,
          account,
          nonce: 'n1',
          at: NOW,
          companyKey: null,
          committeeKey: null
        },
        {
          atOrigin: PAGE,
          expectingNonce: 'n1',
          person: 'usr_a',
          signedInAs: null,
          forCompany: LABEL,
          forAccount: ACCOUNT,
          companyIfOnChain: true
        }
      );
    /* RED WHEN: a wallet whose chain check did not confirm the company cannot answer without blocking the saved keys. */
    expect(answer(null, null)).toMatchObject({ ok: true, company: null, companyKey: null });
    /* RED WHEN: an answer naming a company other than the one opened is taken. */
    expect(answer(`co_${'4d'.repeat(32)}`, ACCOUNT)).toMatchObject({ ok: false, code: 'company-mismatch' });
    /* RED WHEN: an ask that did not name the company beside opening the saved keys takes an answer for none. */
    expect(
      readKeyringRelease(
        {
          schema: KEYRING_RELEASE_SCHEMA,
          origin: PAGE,
          person: 'usr_a',
          signedInAs: null,
          company: null,
          account: null,
          nonce: 'n1',
          at: NOW,
          companyKey: null,
          committeeKey: null
        },
        {
          atOrigin: PAGE,
          expectingNonce: 'n1',
          person: 'usr_a',
          signedInAs: null,
          forCompany: LABEL,
          forAccount: ACCOUNT
        }
      )
    ).toMatchObject({ ok: false, code: 'company-mismatch' });
  });
});

describe("A KEYRING ASK HANDS IN ITS SEAT'S SEALED COPIES, AND THE READ CARRIES ONLY THEIR SECRETS", () => {
  const LABEL = companyLabelOf(new Uint8Array(32).fill(0x3e));
  const VAULT = 'ab'.repeat(32);
  const CELLS = ['01'.padEnd(64, '7'), ...Array.from({ length: 36 }, () => '00'.repeat(32))];
  const COPY = { vault: VAULT, reader: 'c1'.repeat(32), parts: CELLS };

  it("reads a named company's copies whole, and refuses one of another length or format tag before any opening", () => {
    /* RED WHEN: the wallet does not read the copies the page handed in, so it has nothing to open. */
    expect(keyringAskRead(keyringAsk({ company: LABEL, copies: [COPY] })).copies).toEqual([COPY]);
    /* RED WHEN: a copy of the wrong length, another format tag, a second copy of one vault, or a stray field is read. */
    expect([
      refusal(keyringAsk({ company: LABEL, copies: [{ ...COPY, parts: CELLS.slice(0, 36) }] })),
      refusal(keyringAsk({ company: LABEL, copies: [{ ...COPY, parts: ['02'.padEnd(64, '7'), ...CELLS.slice(1)] }] })),
      refusal(keyringAsk({ company: LABEL, copies: [COPY, COPY] })),
      refusal(keyringAsk({ company: LABEL, copies: [{ ...COPY, sealingSecret: '05'.repeat(32) }] }))
    ]).toEqual(['malformed-field', 'malformed-field', 'malformed-field', 'malformed-field']);
    /* RED WHEN: copies are read with no company to pick the seat, or with no saved keys. */
    const { keyring: _gone, served: _s, tidy: _t, ...noKeys } = keyringAsk({ company: LABEL, copies: [COPY] });
    expect([refusal(keyringAsk({ copies: [COPY] })), refusal(noKeys)]).toEqual(['malformed-field', 'malformed-field']);
  });

  it("reads a release's opened copies as vault to secret, and nothing of another shape", () => {
    const read = (copies: unknown) =>
      readKeysRead({
        seats: {},
        viewing: {},
        metadata: {},
        holder: 'aa'.repeat(32),
        resealed: null,
        unread: [],
        readOnly: false,
        copies
      });
    /* RED WHEN: the page's read drops the secrets the wallet opened. */
    expect(read({ [VAULT]: '5e'.repeat(32) })?.copies).toEqual({ [VAULT]: '5e'.repeat(32) });
    /* RED WHEN: a secret of the wrong length, or one not under a vault's address, is taken in. */
    expect([read({ [VAULT]: '5e'.repeat(31) }), read({ acc_a: '5e'.repeat(32) })]).toEqual([null, null]);
  });
});

describe("A KEYRING ASK HANDS IN ITS SEAT'S SEALED_PAY_KEY PAY-KEY COPIES, AND THE READ CARRIES ONLY THEIR KEYS", () => {
  const LABEL = companyLabelOf(new Uint8Array(32).fill(0x3f));
  const ACCOUNT = readAccountAddress('c2'.repeat(32));
  if (ACCOUNT === null) throw new Error('the account of this test is not an account address');
  const SEALED_PAY_KEY = '01'.padEnd(2 * SEALED_SECRET_BYTES, '7');
  const COPY = { seat: 'c1'.repeat(32), sealed: SEALED_PAY_KEY };

  it("reads a company's pay-key copies whole, and refuses one of another length or format tag before any opening", () => {
    /* RED WHEN: the wallet does not read the pay-key copies the page handed in, so it has nothing to open. */
    expect(keyringAskRead(keyringAsk({ company: LABEL, account: ACCOUNT, payKeyCopies: [COPY] })).payKeyCopies).toEqual(
      [COPY]
    );
    const asked = (copy: unknown) => refusal(keyringAsk({ company: LABEL, account: ACCOUNT, payKeyCopies: [copy] }));
    /* RED WHEN: a copy of the wrong length, another format tag, the same copy twice, or a stray field is read. */
    expect([
      asked({ ...COPY, sealed: SEALED_PAY_KEY.slice(2) }),
      asked({ ...COPY, sealed: `02${SEALED_PAY_KEY.slice(2)}` }),
      refusal(keyringAsk({ company: LABEL, account: ACCOUNT, payKeyCopies: [COPY, COPY] })),
      asked({ ...COPY, vault: 'ab'.repeat(32) })
    ]).toEqual(['malformed-field', 'malformed-field', 'malformed-field', 'malformed-field']);
    /* RED WHEN: pay-key copies are read with no account to open them at, or with no saved keys. */
    const { keyring: _gone, ...noKeys } = keyringAsk({ company: LABEL, account: ACCOUNT, payKeyCopies: [COPY] });
    expect([refusal(keyringAsk({ company: LABEL, payKeyCopies: [COPY] })), refusal(noKeys)]).toEqual([
      'malformed-field',
      'malformed-field'
    ]);
  });

  it("reads a release's opened pay keys as copy to key, and nothing of another shape", () => {
    const read = (payKeys: unknown) =>
      readKeysRead({
        seats: {},
        viewing: {},
        metadata: {},
        holder: 'aa'.repeat(32),
        resealed: null,
        unread: [],
        readOnly: false,
        payKeys
      });
    /* RED WHEN: the page's read drops the pay keys the wallet opened. */
    expect(read({ [SEALED_PAY_KEY]: '5e'.repeat(32) })?.payKeys).toEqual({ [SEALED_PAY_KEY]: '5e'.repeat(32) });
    /* RED WHEN: a key of the wrong length, or one not under a sealed copy, is taken in. */
    expect([read({ [SEALED_PAY_KEY]: '5e'.repeat(31) }), read({ ['ab'.repeat(32)]: '5e'.repeat(32) })]).toEqual([
      null,
      null
    ]);
  });
});

describe('A WALLET THAT OPENS THE SAVED KEYS SAYS WHERE IT READS THE CHAIN', () => {
  const INDEXER = { indexerUri: 'https://indexer.example/graphql', indexerWsUri: 'wss://indexer.example/graphql/ws' };
  const read = (over: Record<string, unknown>) =>
    readKeysRead({
      seats: {},
      viewing: {},
      metadata: {},
      holder: 'aa'.repeat(32),
      resealed: null,
      unread: [],
      readOnly: false,
      ...over
    });

  it('reads both addresses, nothing where the wallet did not say, and no answer that names one it cannot use', () => {
    /* RED WHEN: the page is left without the indexer the wallet named, so it has nowhere to read a creation from. */
    expect(read({ indexer: INDEXER })?.indexer).toEqual(INDEXER);
    expect(read({})).not.toBeNull();
    expect(read({})?.indexer).toBeUndefined();
    /* RED WHEN: half an indexer is taken in. */
    expect(read({ indexer: { indexerUri: INDEXER.indexerUri } })).toBeNull();
  });
});
