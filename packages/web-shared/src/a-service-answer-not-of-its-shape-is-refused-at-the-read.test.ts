import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const said = vi.hoisted(() => ({
  companies: null as unknown,
  savedKeys: null as unknown,
  me: null as unknown,
  named: null as unknown
}));

vi.mock('./person-on-page.js', () => ({
  personOnPage: {
    companies: async () => said.companies,
    savedKeys: async () => said.savedKeys,
    me: async () => said.me,
    companyNamed: async () => said.named
  }
}));

const { companyNamedFor, savedKeysForTheWallet, servedForTheWallet } = await import('./saved-keys-served.js');
const { ServiceAnswerUnread } = await import('./service-answer-unread.js');
const { resumeSession } = await import('./keyring.js');

const HEX = (n: number) => 'ab'.repeat(n);
const WRAP = { signerId: 'sig_1', iv: HEX(12), tag: HEX(16), body: HEX(40), ephemeral: HEX(32) };
const ROW = { id: 'acc_A', inboxPublicKey: HEX(32), wrappedKeys: [WRAP] };

/** What a call threw, so a test can name both its class and its words. */
const thrown = async (f: () => Promise<unknown>): Promise<Error | null> => {
  try {
    await f();
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  return null;
};

beforeEach(() => {
  said.companies = null;
  said.savedKeys = null;
  said.me = null;
  said.named = null;
});

describe('a service answer not of its shape is refused at the read', () => {
  it("hands on each company's keys as served, and refuses the whole list when one wrap for a seat does not read", async () => {
    said.companies = [ROW];
    expect(await servedForTheWallet()).toEqual([{ accountId: 'acc_A', inboxPublicKey: HEX(32), wrappedKeys: [WRAP] }]);
    said.companies = [{ ...ROW, wrappedKeys: [WRAP, { ...WRAP, signerId: 'sig_2', iv: 7 }] }];
    const e = await thrown(servedForTheWallet);
    /* RED WHEN: a wrap that does not read is left out, so a service could thin the list unseen, or is refused with no class or cause of its own. */
    expect(e).toBeInstanceOf(ServiceAnswerUnread);
    expect(e?.cause).toBeInstanceOf(ZodError);
    expect(e?.message).toMatch(/form your wallet does not read/u);
  });

  it('refuses saved keys that are not sealed by name, with no reader error reaching the caller', async () => {
    said.savedKeys = { keyBundle: { iv: 1 }, version: 3 };
    const e = await thrown(savedKeysForTheWallet);
    /* RED WHEN: the bundle is handed on, or is refused as the reader's own error or with no class or cause of its own. */
    expect(e).toBeInstanceOf(ServiceAnswerUnread);
    expect(e?.cause).toBeInstanceOf(ZodError);
    expect(e?.message).toMatch(/not sealed saved keys/u);
  });

  it('refuses a company named in a form the wallet cannot check, and only that', async () => {
    said.named = { company: 'not a label', account: null };
    const e = await thrown(() => companyNamedFor('acc_A'));
    /* RED WHEN: a company the wallet cannot check is named to it, or is refused with no class of its own. */
    expect(e).toBeInstanceOf(ServiceAnswerUnread);
    expect(e?.message).toMatch(/did not name this company in a way your wallet can check/u);
    said.named = 7;
    /* RED WHEN: an answer that is not even a record is refused without the reader's own error as its cause. */
    expect((await thrown(() => companyNamedFor('acc_A')))?.cause).toBeInstanceOf(ZodError);
  });

  it('refuses an answer about who is signed in that names no person, with no reader error reaching the caller', async () => {
    said.me = { user: { name: 'Priya' } };
    const e = await thrown(() => resumeSession());
    /* RED WHEN: the person is taken unchecked, or is refused as the reader's own error or with no class or cause of its own. */
    expect(e).toBeInstanceOf(ServiceAnswerUnread);
    expect(e?.cause).toBeInstanceOf(ZodError);
    expect(e?.message).toMatch(/names no person signed in/u);
  });
});
