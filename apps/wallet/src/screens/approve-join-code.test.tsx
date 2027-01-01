// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords } from 'midnight-identity/keys/derivation';
import { secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import type { Channel } from 'midnight-identity/profile/channel';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { payeeCodeFingerprint, readerCodeFingerprint } from 'midnight-identity/profile/fingerprint';
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import { type JoinCode, joinCodeSignedBy, type PayeeParts } from 'midnight-identity/profile/join-code';
import { emptyProfile, type Profile } from 'midnight-identity/profile/model';
import type { UnlockRequest } from 'midnight-identity/profile/request';
import { type JoinCodeRequest, parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { payslipKeypairFrom } from 'vaults-core/core/payslip-key-derive.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { receivingAddressesOf } from '../accounts/derived.js';
import type { Consent } from '../framing.js';
import { messageFrom } from '../testing/a-message.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { act, cleanup, fireEvent, render } from '../testing/render.js';
import { watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';
import { ApproveJoinCode } from './approve-join-code.js';
import type { Giving } from './approve-written-first.js';
import type { LabelReader } from './company-on-chain.js';
import { payslipKeyOfThisWallet } from './join-code-payslip-key.js';
import { readerKeyOfThisWallet } from './join-code-reader-key.js';

/* A page asks this wallet for a code to join a company with: the company, the sign-in, one press, and a signed code. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const ORIGIN = 'https://payroll-a.example';
vi.stubEnv('VITE_APP_ORIGIN', ORIGIN);
const CO = companyLabelFrom(`co_${'d5'.repeat(32)}`);
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
/* The chain, as this wallet reads it: the account carries the company's label. */
const carries: LabelReader = async (account) =>
  account === ACCOUNT ? { of: 'carries', label: CO } : { of: 'no-account' };
const SIGNER = {
  kind: 'signer',
  signingPublicKey: '11'.repeat(32),
  wrappingPublicKey: '22'.repeat(32),
  leafCommitment: '33'.repeat(32)
} as const;
const ADDRESS = `mn_shield-addr_test1${'r'.repeat(60)}`;
const ask = (parts: unknown = SIGNER): JoinCodeRequest => {
  const asked = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'join-code',
      requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
      purpose: 'To join.',
      nonce: 'j1',
      expiresAt: NOW + 600_000,
      company: CO,
      account: ACCOUNT,
      person: 'usr_cleo',
      parts
    },
    ORIGIN,
    NOW
  );
  if (asked.kind !== 'join-code') throw new Error('that asks for no join code');
  return asked;
};
const channelFor = (answers: unknown[]): Channel =>
  standIn<Channel>({
    answer: (a) => answers.push(a) > 0,
    refuse: (r) => answers.push({ refused: r }) > 0,
    over: () => false,
    stop: () => undefined
  });
const isCode = (answer: unknown): answer is JoinCode =>
  typeof answer === 'object' && answer !== null && 'parts' in answer;
const codeIn = (answers: readonly unknown[]): JoinCode => {
  const [first] = answers;
  if (!isCode(first)) throw new Error('the first answer is no join code');
  return first;
};
/** The payslip key this wallet gives for the company, by the one derivation the wallet hands in. */
const OWN_PAYSLIP_KEY = payslipKeyOfThisWallet(identity, ask());
/** Keeps what an answer gives, and how many answers had gone by then. */
const givingTo = (kept: { readonly profile: Profile; readonly gone: number }[], answers: unknown[] = []): Giving => ({
  keepProfile: async (change) => {
    const profile = change(emptyProfile(NOW));
    kept.push({ profile, gone: answers.length });
    return { profile, failed: null };
  },
  setProblem: () => undefined,
  setSentAt: () => undefined,
  setChannelState: () => undefined,
  answerOnce: (answer) => void answer()
});
const at = (addresses: readonly string[]) => addresses.map((address, account) => ({ account, address }));
const draw = (
  answers: unknown[],
  request: JoinCodeRequest,
  receives: string[] = [],
  consent: Consent = { ok: true },
  ownPayslipKey: string | null = OWN_PAYSLIP_KEY,
  readLabel: LabelReader = carries,
  giving: Giving = givingTo([])
) =>
  render(
    <ApproveJoinCode
      request={request}
      identity={identity}
      channel={channelFor(answers)}
      consent={consent}
      whoIsAsking={<p>asker</p>}
      onDecline={() => answers.push('declined')}
      receives={at(receives)}
      giving={giving}
      ownReaderKey={null}
      ownPayslipKey={ownPayslipKey}
      fingerprintClass="text-xl"
      now={() => NOW}
      readLabel={readLabel}
    />
  );
const payeeParts = (payslipKey = OWN_PAYSLIP_KEY, address = ADDRESS): PayeeParts => ({
  kind: 'payee',
  address,
  payslipKey
});
const payeeFingerprint = (parts: PayeeParts) =>
  payeeCodeFingerprint({ committeeKey: committeeKeyFor(identity, CO), parts });
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};
const button = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-make-join-code]')!;

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

describe('THE PAYSLIP KEY THIS WALLET GIVES FOR A COMPANY', () => {
  /* RED WHEN: the key the wallet checks a payee's code against is not the payslip key its released company key gives, or does not follow the company. */
  it("is the payslip key of the key this wallet releases for the company, and another company's is another", () => {
    const released = unlockKeyFor(identity, standIn<UnlockRequest>({ ...ask(), kind: 'unlock' }));
    expect(OWN_PAYSLIP_KEY).toBe(payslipKeypairFrom(released).publicKey.toLowerCase());
    const other = { ...ask(), company: companyLabelFrom(`co_${'d6'.repeat(32)}`) };
    expect(payslipKeyOfThisWallet(identity, other)).not.toBe(OWN_PAYSLIP_KEY);
  });
});

describe('THE SCREEN FOR MAKING A JOIN CODE', () => {
  it('SHOWS THE COMPANY, THE SIGN-IN AND THE FINGERPRINT, AND ANSWERS ONLY AFTER THE PRESS WITH A CODE IT SIGNED', async () => {
    const answers: unknown[] = [];
    const { container } = draw(answers, ask(payeeParts()), [ADDRESS]);
    /* The account the page names is read off the chain before anything can be signed. */
    await settle();
    expect(container.querySelector('[data-join-code-company]')?.textContent).toBe(CO);
    expect(container.querySelector('[data-join-code-person]')?.textContent).toBe('usr_cleo');
    /* RED WHEN: the fingerprint shown is not the one of the keys the code carries. */
    expect(container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(payeeFingerprint(payeeParts()));
    /* RED WHEN: the wallet answers before the person presses. */
    expect(answers).toEqual([]);
    await act(async () => {
      fireEvent.click(button(container));
    });
    expect(answers).toHaveLength(1);
    const code = codeIn(answers);
    expect(joinCodeSignedBy(code)).toBe(true);
    expect(code).toMatchObject({ company: CO, person: 'usr_cleo', parts: payeeParts() });
    /* RED WHEN: the fingerprint is not shown on its own after the press, to be read out and copied. */
    expect(container.querySelector('[data-signed]')).not.toBeNull();
    expect(container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(payeeFingerprint(payeeParts()));
  });

  it('makes no code for a seat, says why and what seats the person instead, and answers nothing at the press', async () => {
    const answers: unknown[] = [];
    const { container } = draw(answers, ask(), [ADDRESS]);
    await settle();
    /* RED WHEN: the wallet signs a seat's keys a page handed it, in a code no company can add anybody from. */
    expect(container.querySelector('[data-join-code-not-yours]')?.textContent).toMatch(
      /does not make a code for a seat yet.*private address/u
    );
    expect(button(container).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(button(container));
    });
    expect(answers).toEqual([]);
  });

  it("says a seat's code also carries what the seat's entry on the network is made from, and never that it holds only public halves", async () => {
    const { container } = draw([], ask());
    await settle();
    const said = container.querySelector('[data-join-code-signs]')?.textContent ?? '';
    /* RED WHEN: the screen promises the code holds only the keys' public halves, while the page adds the seat's salt and blinding to it. */
    expect(said).not.toMatch(/only their public halves/iu);
    expect(said).toMatch(/salt and blinding/u);
    expect(said).toMatch(/whoever holds the code can see that seat is this wallet's/u);
  });

  it("WILL NOT SIGN AN ADDRESS THIS WALLET DOES NOT RECEIVE AT, OR A PAYSLIP KEY IT DOES NOT GIVE, AS THE PERSON'S", async () => {
    const answers: unknown[] = [];
    for (const [what, request, receives] of [
      ["somebody else's address", ask(payeeParts()), []],
      ["somebody else's payslip key", ask(payeeParts('aa'.repeat(32))), [ADDRESS]]
    ] as const) {
      const { container } = draw(answers, request, [...receives]);
      /* RED WHEN: a page can have this wallet sign somebody else's address, or seal their payslips to somebody else's key. */
      expect(container.querySelector('[data-join-code-not-yours]'), what).not.toBeNull();
      expect(button(container).disabled, what).toBe(true);
      await act(async () => {
        fireEvent.click(button(container));
      });
      expect(answers, what).toEqual([]);
      cleanup();
    }
    const mine = draw(answers, ask(payeeParts()), [ADDRESS]);
    await settle();
    /* RED WHEN: a payee's fingerprint is not the one over the wallet, the address and the payslip key the code carries. */
    expect(mine.container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(
      payeeFingerprint(payeeParts())
    );
    await act(async () => {
      fireEvent.click(button(mine.container));
    });
    expect(codeIn(answers).parts).toEqual(payeeParts());
  });

  it('A REFUSAL AT THE PRESS IS SAID, AND DECLINING ANSWERS ONLY THAT IT WAS DECLINED', async () => {
    const answers: unknown[] = [];
    /* An ask whose asker this wallet cannot tell is refused at the press, where the button does not stand in front of it. */
    const refusing = {
      ...ask(payeeParts()),
      requester: { ...ask().requester, origin: 'not an origin' }
    } as JoinCodeRequest;
    const again = draw(answers, refusing, [ADDRESS]);
    await settle();
    await act(async () => {
      fireEvent.click(button(again.container));
    });
    /* RED WHEN: a press the wallet refuses answers anyway, or says nothing. */
    expect(answers).toEqual([]);
    expect(again.container.querySelector('[data-join-code-refused]')?.textContent).toMatch(/could not tell who asked/);
    cleanup();
    const declining = draw(answers, ask());
    fireEvent.click(declining.container.querySelector('[data-decline]')!);
    expect(answers).toEqual(['declined']);
  });

  it('THE WALLET ROUTES A JOIN-CODE ASK TO THIS SCREEN, WITH ITS OWN ADDRESSES AND ITS OWN PAYSLIP KEY', async () => {
    /* RED WHEN: the approval screen hands this screen no addresses, or no payslip key, or a decline that answers nothing. */
    const opener = watchedOpener();
    const handlers: ((event: MessageEvent) => void)[] = [];
    const view: ChannelWindow = {
      opener: opener as ChannelWindow['opener'],
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => undefined
    };
    const { container } = render(
      <Approve identity={identity} secret={SECRET} view={view} now={() => NOW} readLabel={carries} embedder={ORIGIN} />
    );
    const parts = payeeParts(OWN_PAYSLIP_KEY, receivingAddressesOf(identity, NETWORK)[0]!);
    const wire = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'join-code',
      requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
      purpose: 'To join.',
      nonce: 'j1',
      expiresAt: NOW + 600_000,
      company: CO,
      account: ACCOUNT,
      person: 'usr_cleo',
      parts
    };
    await act(async () => {
      for (const h of handlers) h(messageFrom(opener, ORIGIN, wire));
    });
    await settle();
    expect(container.querySelector('[data-join-code-not-yours]')).toBeNull();
    expect(button(container).disabled).toBe(false);
    expect(container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(payeeFingerprint(parts));
    const before = opener.sent.length;
    fireEvent.click(container.querySelector('[data-decline]')!);
    await settle();
    expect(opener.sent.length).toBe(before + 1);
  });

  it("MAKES A READER'S CODE OVER THIS WALLET'S OWN READER KEY FOR THE COMPANY, WHICH THE PAGE NEVER NAMES", async () => {
    const opener = watchedOpener();
    const handlers: ((event: MessageEvent) => void)[] = [];
    const view: ChannelWindow = {
      opener: opener as ChannelWindow['opener'],
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => undefined
    };
    const { container } = render(
      <Approve identity={identity} secret={SECRET} view={view} now={() => NOW} readLabel={carries} embedder={ORIGIN} />
    );
    const wire = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'join-code',
      requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
      purpose: 'To read.',
      nonce: 'j3',
      expiresAt: NOW + 600_000,
      company: CO,
      account: ACCOUNT,
      person: 'usr_cleo',
      parts: { kind: 'reader' }
    };
    await act(async () => {
      for (const h of handlers) h(messageFrom(opener, ORIGIN, wire));
    });
    await settle();
    const own = readerKeyOfThisWallet(identity, CO);
    /* RED WHEN: the reader reads out a fingerprint that is not the one over this wallet, their sign-in and their own reader key. */
    expect(container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(
      readerCodeFingerprint({
        committeeKey: committeeKeyFor(identity, CO),
        person: 'usr_cleo',
        parts: { readerKey: own }
      })
    );
    expect(container.querySelector('[data-join-code-signs]')?.textContent).toMatch(
      /never kept and never leaves this wallet/u
    );
    expect(container.querySelector('[data-join-code-not-yours]')).toBeNull();
    const before = opener.sent.length;
    await act(async () => {
      fireEvent.click(button(container));
    });
    await settle();
    /* RED WHEN: the code the wallet hands the page carries any key but this wallet's own reader key for the company. */
    const made = opener.sent
      .slice(before)
      .map((m) => JSON.stringify(m))
      .join('');
    expect(made).toContain(own);
  });

  it("SHOWS THE COMPANY'S FINGERPRINT FROM THE ACCOUNT AS READ OFF THE CHAIN, AND SIGNS NOTHING UNTIL THE ACCOUNT CARRIES THE LABEL", async () => {
    const answers: unknown[] = [];
    const { container } = draw(answers, ask(payeeParts()), [ADDRESS]);
    await settle();
    /* RED WHEN: the code screen shows no company fingerprint, or one not worked out from the account the page names. */
    expect(container.textContent).toContain(companyFingerprint(CO, ACCOUNT));
    expect(button(container).disabled).toBe(false);
    cleanup();
    const elsewhere: unknown[] = [];
    const other = draw(elsewhere, ask(payeeParts()), [ADDRESS], { ok: true }, OWN_PAYSLIP_KEY, async () => ({
      of: 'carries',
      label: companyLabelFrom(`co_${'d6'.repeat(32)}`)
    }));
    await settle();
    /* RED WHEN: a code is signed while the account the page names carries another company's label. */
    expect(button(other.container).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(button(other.container));
    });
    expect(elsewhere).toEqual([]);
  });

  it('WITHOUT CONSENT FROM THE FRAME, NOTHING IS SIGNED', async () => {
    const answers: unknown[] = [];
    const { container } = draw(answers, ask(), [], { ok: false, says: 'not read yet' });
    expect(button(container).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(button(container));
    });
    expect(answers).toEqual([]);
  });
});

describe('the address a payee puts in a code', () => {
  const press = async (parts: unknown, giving: Giving, answers: unknown[] = []) => {
    const drawn = draw(answers, ask(parts), ['mn_elsewhere', ADDRESS], { ok: true }, OWN_PAYSLIP_KEY, carries, giving);
    await settle();
    await act(async () => {
      fireEvent.click(button(drawn.container));
    });
    await settle();
    return drawn;
  };

  it('is written down as that site has it, under its own account, before the page has the code', async () => {
    const kept: { readonly profile: Profile; readonly gone: number }[] = [];
    const answers: unknown[] = [];
    await press(payeeParts(), givingTo(kept, answers), answers);
    /* RED WHEN: the code goes with no line of it kept, or before the line is. */
    expect(answers).toHaveLength(1);
    expect(kept.map(({ gone }) => gone)).toEqual([0]);
    expect(kept[0]?.profile.grants.map((g) => [g.recipient.origin, g.subwallet, g.shown])).toEqual([
      [ORIGIN, 1, [{ address: ADDRESS, first: NOW, last: NOW }]]
    ]);
  });

  it('goes all the same when it could not be written down, and the person is told', async () => {
    const answers: unknown[] = [];
    const failing: Giving = { ...givingTo([]), keepProfile: async () => Promise.reject(new Error('full')) };
    const { container } = await press(payeeParts(), failing, answers);
    /* RED WHEN: a full disk stops the person joining, or nobody says the line is missing. */
    expect(answers).toHaveLength(1);
    expect(container.querySelector('[data-not-written-down]')).not.toBeNull();
  });
});

describe('a join code approved before the passkey', () => {
  const drawAtOnce = (answers: unknown[], request: JoinCodeRequest, receives: string[] = [], giving = givingTo([])) =>
    render(
      <ApproveJoinCode
        request={request}
        identity={identity}
        channel={channelFor(answers)}
        consent={{ ok: true }}
        whoIsAsking={<p>asker</p>}
        onDecline={() => answers.push('declined')}
        receives={at(receives)}
        giving={giving}
        ownReaderKey={null}
        ownPayslipKey={OWN_PAYSLIP_KEY}
        fingerprintClass="text-xl"
        now={() => NOW}
        readLabel={carries}
        answerAtOnce
      />
    );

  it('is made with no press once the account is read and carries the label', async () => {
    const answers: unknown[] = [];
    const { container } = drawAtOnce(answers, ask(payeeParts()), [ADDRESS]);
    await settle();
    /* RED WHEN: a join code approved before the passkey waits for the screen's own press once the wallet is open. */
    expect(answers).toHaveLength(1);
    expect(joinCodeSignedBy(codeIn(answers))).toBe(true);
    expect(container.querySelector('[data-join-code-fingerprint]')?.textContent).toBe(payeeFingerprint(payeeParts()));
  });

  it('is not made for an address this wallet does not receive at', async () => {
    const answers: unknown[] = [];
    const { container } = drawAtOnce(answers, ask(payeeParts()), []);
    await settle();
    /* RED WHEN: the wallet's own refusal is passed over because the person approved before the passkey. */
    expect(container.querySelector('[data-join-code-not-yours]')).not.toBeNull();
    expect(answers).toEqual([]);
  });
});
