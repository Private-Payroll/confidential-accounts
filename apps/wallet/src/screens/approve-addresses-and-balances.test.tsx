// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { readAddressesAndBalancesAnswer } from 'midnight-identity/profile/addresses-and-balances';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { emptyProfile } from 'midnight-identity/profile/model';
import { parseAsk } from 'midnight-identity/profile/request';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { type BalanceEngines, BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine, BalanceState } from '../chain/balance-state.js';
import { GIVE_UP_AFTER_MS, NIGHT_RAW } from '../chain/balance-state.js';
import { NIGHT_UNSHIELDED_RAW } from '../chain/balance-state.js';
import WORDS from '../locales/en.json';
import { messageFrom } from '../testing/a-message.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { recordingChannel } from '../testing/recording-channel.js';
import { act, cleanup, fireEvent, render } from '../testing/render.js';
import { watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';
import { ApproveAddressesAndBalances } from './approve-addresses-and-balances.js';
import type { Giving } from './approve-written-first.js';

/* Where a wallet receives privately and what it holds, each amount marked private or public, handed over with one
 * press and never with the public address. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const ORIGIN = 'https://payroll-a.example';
vi.stubEnv('VITE_APP_ORIGIN', ORIGIN);
const OTHER = 'ab'.repeat(32);
const wire = {
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'addresses-and-balances',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'To show your deposit options.',
  nonce: 'ab1',
  expiresAt: NOW + 600_000
};
const ask = parseAsk(wire, ORIGIN, NOW);
if (ask.kind !== 'addresses-and-balances') throw new Error('that asks for no addresses and balances');
const owned = ownedAddressFor(identity, 0, {}, NETWORK);

/** An engine a test speaks for: it records each start, each stop, and hands the test the way to report a state. */
const engineWeSpeakFor = () => {
  const said: ((s: BalanceState) => void)[] = [];
  const log = { started: 0, stopped: 0 };
  const engine: BalanceEngine = (_identity, _account, onState) => {
    log.started += 1;
    said.push(onState);
    return () => {
      log.stopped += 1;
    };
  };
  return {
    engine,
    log,
    say: (s: BalanceState) => {
      for (const f of said) f(s);
    }
  };
};
/** Keeps every line at once, for the screen drawn by itself. */
const giving: Giving = {
  keepProfile: async (change) => ({ profile: change(emptyProfile(NOW)), failed: null }),
  setProblem: () => undefined,
  setSentAt: () => undefined,
  setChannelState: () => undefined,
  answerOnce: (answer) => void answer()
};
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};
const pressButton = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-show-addresses]')!;

const draw = (consent: { ok: true } | { ok: false; says: string } = { ok: true }) => {
  const shielded = engineWeSpeakFor();
  const unshielded = engineWeSpeakFor();
  const engines: BalanceEngines = {
    shielded: shielded.engine,
    unshielded: unshielded.engine,
    dust: engineWeSpeakFor().engine
  };
  const answers: unknown[] = [];
  const declined: string[] = [];
  const view = render(
    <BalanceEnginesContext.Provider value={engines}>
      <ApproveAddressesAndBalances
        request={ask}
        identity={identity}
        owned={owned}
        channel={recordingChannel(answers)}
        consent={consent}
        whoIsAsking={<p>asker</p>}
        whichWallet={<p>picker</p>}
        giving={giving}
        onDecline={() => declined.push('declined')}
        now={() => NOW}
      />
    </BalanceEnginesContext.Provider>
  );
  return { ...view, shielded, unshielded, answers, declined };
};

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

describe('A PAGE ASKING WHERE A WALLET RECEIVES AND WHAT IT HOLDS', () => {
  it('NOTHING CAN BE PRESSED UNTIL BOTH SIDES ARE READ AFTER THE SCREEN OPENED, AND NOTHING IS SENT BEFORE THE PRESS', async () => {
    const s = draw();
    await settle();
    /* RED WHEN: either side is read by anything but the wallet's own engines, or is not read at all. */
    expect([s.shielded.log.started, s.unshielded.log.started]).toEqual([1, 1]);
    expect(pressButton(s.container).disabled).toBe(true);
    /* A figure the engine replays from its saved state, true of an earlier moment. */
    await act(async () => {
      s.shielded.say({ name: 'synced', night: 9n, asOf: NOW - 60_000, others: {} });
    });
    await act(async () => {
      s.unshielded.say({ name: 'synced', night: 3n, asOf: NOW, others: {} });
    });
    /* RED WHEN: a figure from before the screen opened is taken as the reading the page is shown. */
    expect(pressButton(s.container).disabled).toBe(true);
    expect(s.container.querySelector('[data-side="private"] [data-side-reading]')).not.toBeNull();
    /* RED WHEN: anything crosses to the page before the person presses. */
    expect(s.answers).toEqual([]);
  });

  it('THE PRESS HANDS OVER EXACTLY WHAT WAS LISTED: THE PRIVATE ADDRESS, EVERY TOKEN, EACH MARKED PRIVATE OR PUBLIC', async () => {
    const s = draw();
    await settle();
    await act(async () => {
      s.shielded.say({ name: 'synced', night: 5_000_000n, asOf: NOW + 1, others: { [OTHER]: 7n } });
    });
    await act(async () => {
      s.unshielded.say({ name: 'synced', night: 12n, asOf: NOW + 2, others: {} });
    });
    /* RED WHEN: an engine keeps reading after its side is settled. */
    expect([s.shielded.log.stopped, s.unshielded.log.stopped]).toEqual([1, 1]);
    const listed = (side: string) =>
      [...s.container.querySelectorAll(`[data-side="${side}"] [data-token]`)].map((li) =>
        li.getAttribute('data-token')
      );
    expect(listed('private')).toEqual([NIGHT_RAW, OTHER]);
    expect(listed('public')).toEqual([NIGHT_UNSHIELDED_RAW]);
    expect(s.container.querySelector('[data-side="private"] [data-side-address]')?.textContent).toBe(
      owned.address.bech32
    );
    /* RED WHEN: the screen lists the public address among what the page will see. */
    expect(s.container.querySelector('[data-side="public"] [data-side-address]')).toBeNull();
    expect(s.container.textContent).not.toContain(owned.unshieldedBech32);
    /* RED WHEN: the screen says the page is never given the public address, which the sign-in already does, instead of saying this answer does not hand it over. */
    expect(s.container.querySelector('[data-nothing-signed]')?.textContent).toContain(
      'This answer does not hand the page your public address'
    );
    expect(s.container.querySelector('[data-nothing-signed]')?.textContent).not.toContain('is not shown to the page');
    await act(async () => {
      fireEvent.click(pressButton(s.container));
    });
    expect(s.answers).toHaveLength(1);
    /* RED WHEN: the account's public address crosses to the page, in any field. */
    expect(JSON.stringify(s.answers[0])).not.toContain(owned.unshieldedBech32);
    const read = readAddressesAndBalancesAnswer(s.answers[0], { atOrigin: ORIGIN, expectingNonce: 'ab1' });
    /* RED WHEN: what crosses is not the wallet's own private address, or an amount, a token, a side or a moment differs from the screen. */
    expect(read).toEqual({
      ok: true,
      at: NOW,
      shown: {
        addresses: { private: owned.address.bech32 },
        balances: [
          { token: NIGHT_RAW, amount: '5000000', visibility: 'private' },
          { token: OTHER, amount: '7', visibility: 'private' },
          { token: NIGHT_UNSHIELDED_RAW, amount: '12', visibility: 'public' }
        ],
        read: { private: NOW + 1, public: NOW + 2 }
      }
    });
    expect(s.container.querySelector('[data-shown-heading]')).not.toBeNull();
  });

  /* RED WHEN: the public side of the row is drawn without saying that every payment to the public receiving address, and its amount, is on a record anyone can read, or the private side says it. */
  it('THE PUBLIC SIDE SAYS EVERY PAYMENT TO THE PUBLIC ADDRESS AND ITS AMOUNT IS ON A RECORD ANYONE CAN READ, AND THE PRIVATE SIDE DOES NOT', async () => {
    const s = draw();
    await settle();
    const sentence = WORDS['ask.addresses.public-record'];
    expect(sentence).toMatch(/payment to your public address and its amount .* on a record anyone can read/u);
    expect(s.container.querySelector('[data-side="public"] [data-public-record]')?.textContent).toBe(sentence);
    expect(s.container.querySelector('[data-side="private"] [data-public-record]')).toBeNull();
  });

  it('A SIDE THE WALLET COULD NOT READ IS SAID AS NOT KNOWN, AND HANDED OVER AS NOT KNOWN, NEVER AS ZERO', async () => {
    const s = draw();
    await settle();
    await act(async () => {
      s.shielded.say({ name: 'failed', message: 'the indexer did not answer' });
    });
    await act(async () => {
      s.unshielded.say({ name: 'synced', night: 0n, asOf: NOW + 2, others: {} });
    });
    /* RED WHEN: a failed read is shown as a figure, or the press stays shut for ever. */
    expect(s.container.querySelector('[data-side="private"] [data-side-not-read]')?.textContent).toMatch(
      /told it is not known rather than shown a figure/u
    );
    expect(s.container.querySelector('[data-side="private"] [data-token]')).toBeNull();
    await act(async () => {
      fireEvent.click(pressButton(s.container));
    });
    const read = readAddressesAndBalancesAnswer(s.answers[0], { atOrigin: ORIGIN, expectingNonce: 'ab1' });
    /* RED WHEN: the page is handed a private figure the wallet never read. */
    expect(read.ok && read.shown.read.private).toBeNull();
    expect(read.ok && read.shown.balances.filter((b) => b.visibility === 'private')).toEqual([]);
  });

  it('A SIDE THAT IS NOT READ AFRESH IN TIME IS NOT KNOWN, EVEN AFTER ITS ENGINE REPLAYED A SAVED FIGURE AND WENT QUIET', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const s = draw();
      await act(async () => {
        s.shielded.say({ name: 'synced', night: 9n, asOf: NOW - 60_000, others: {} });
      });
      await act(async () => {
        s.unshielded.say({ name: 'synced', night: 3n, asOf: NOW + 1, others: {} });
      });
      expect(pressButton(s.container).disabled).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(GIVE_UP_AFTER_MS);
      });
      /* RED WHEN: a side whose engine stopped reporting after a saved figure leaves the screen reading for ever, with the press held. */
      expect(s.container.querySelector('[data-side="private"] [data-side-not-read]')).not.toBeNull();
      expect(pressButton(s.container).disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('WHAT THE SCREEN SAYS WENT IS WHAT WENT, AND FOCUS MOVES TO IT', async () => {
    const s = draw();
    await settle();
    await act(async () => {
      s.shielded.say({ name: 'synced', night: 5n, asOf: NOW + 1, others: {} });
    });
    await act(async () => {
      s.unshielded.say({ name: 'synced', night: 12n, asOf: NOW + 2, others: {} });
    });
    await act(async () => {
      fireEvent.click(pressButton(s.container));
    });
    /* RED WHEN: focus is left on a button that is no longer there. */
    expect(document.activeElement).toBe(s.container.querySelector('[data-shown-heading]'));
    /* The screen is drawn again with a new clock, and the engines start reading afresh. */
    s.rerender(
      <BalanceEnginesContext.Provider
        value={{ shielded: s.shielded.engine, unshielded: s.unshielded.engine, dust: engineWeSpeakFor().engine }}
      >
        <ApproveAddressesAndBalances
          request={ask}
          identity={identity}
          owned={owned}
          channel={recordingChannel([])}
          consent={{ ok: true }}
          whoIsAsking={<p>asker</p>}
          whichWallet={<p>picker</p>}
          giving={giving}
          onDecline={() => undefined}
          now={() => NOW + 5}
        />
      </BalanceEnginesContext.Provider>
    );
    await settle();
    /* RED WHEN: the screen that says what was shown lists a later reading the page never received. */
    expect([...s.container.querySelectorAll('[data-token]')].map((li) => li.textContent)).toEqual([
      '0.000005 tNIGHT',
      '0.000012 tNIGHT'
    ]);
  });

  it('DO NOT SHOW THEM ANSWERS NOTHING BUT NO; WITHOUT CONSENT FROM THE FRAME THE PRESS DOES NOTHING; LEAVING STOPS THE READS', async () => {
    const no = draw();
    await act(async () => {
      fireEvent.click(no.container.querySelector('[data-decline]')!);
    });
    /* RED WHEN: declining hands anything over, or does not reach the page. */
    expect(no.declined).toEqual(['declined']);
    expect(no.answers).toEqual([]);
    no.unmount();
    /* RED WHEN: an engine still reading goes on after the screen has gone. */
    expect([no.shielded.log.stopped, no.unshielded.log.stopped]).toEqual([1, 1]);
    const shut = draw({ ok: false, says: 'this window is too small' });
    await act(async () => {
      shut.shielded.say({ name: 'synced', night: 1n, asOf: NOW + 1, others: {} });
    });
    await act(async () => {
      shut.unshielded.say({ name: 'synced', night: 1n, asOf: NOW + 1, others: {} });
    });
    /* RED WHEN: a press the frame's guard refuses still hands the page anything. */
    expect(pressButton(shut.container).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(pressButton(shut.container));
    });
    expect(shut.answers).toEqual([]);
  });

  it("THE WALLET ROUTES THIS ASK TO ITS OWN SCREEN, WITH THE CHOSEN WALLET'S OWN PRIVATE ADDRESS", async () => {
    const opener = watchedOpener();
    const handlers: ((event: MessageEvent) => void)[] = [];
    const view: ChannelWindow = {
      opener: opener as ChannelWindow['opener'],
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => undefined
    };
    const shielded = engineWeSpeakFor();
    const unshielded = engineWeSpeakFor();
    const { container } = render(
      <BalanceEnginesContext.Provider
        value={{ shielded: shielded.engine, unshielded: unshielded.engine, dust: engineWeSpeakFor().engine }}
      >
        <Approve identity={identity} secret={SECRET} view={view} now={() => NOW} embedder={ORIGIN} />
      </BalanceEnginesContext.Provider>
    );
    await act(async () => {
      for (const h of handlers) h(messageFrom(opener, ORIGIN, wire));
    });
    await settle();
    /* RED WHEN: the approval screen does not route this kind here, or shows another wallet's address than the one in its picker. */
    expect(container.querySelector('[data-headline]')?.textContent).toBe(
      `Show ${ORIGIN} your wallet’s private address and balances`
    );
    const picked = Number(container.querySelector<HTMLSelectElement>('#approve-subwallet')!.value);
    expect(container.querySelector('[data-side="private"] [data-side-address]')?.textContent).toBe(
      ownedAddressFor(identity, picked, {}, NETWORK).address.bech32
    );
    /* RED WHEN: the screen or its picker says the page sees more than the private address and the balances. */
    expect(container.textContent).not.toMatch(/addresses and balances/u);
    const before = opener.sent.length;
    /* RED WHEN: anything reaches the page before the press. */
    expect(
      opener.sent.filter(({ message }) =>
        JSON.stringify(message).includes('midnight-identity/addresses-and-balances/v1')
      )
    ).toEqual([]);
    fireEvent.click(container.querySelector('[data-decline]')!);
    await settle();
    expect(opener.sent.length).toBe(before + 1);
  });
});

describe('addresses and balances approved before the passkey', () => {
  it('are handed over with no press once both sides are read, and not before', async () => {
    const shielded = engineWeSpeakFor();
    const unshielded = engineWeSpeakFor();
    const engines: BalanceEngines = {
      shielded: shielded.engine,
      unshielded: unshielded.engine,
      dust: engineWeSpeakFor().engine
    };
    const answers: unknown[] = [];
    render(
      <BalanceEnginesContext.Provider value={engines}>
        <ApproveAddressesAndBalances
          request={ask}
          identity={identity}
          owned={owned}
          channel={recordingChannel(answers)}
          consent={{ ok: true }}
          whoIsAsking={<p>asker</p>}
          whichWallet={<p>picker</p>}
          giving={giving}
          onDecline={() => undefined}
          now={() => NOW}
          answerAtOnce
        />
      </BalanceEnginesContext.Provider>
    );
    await settle();
    await act(async () => {
      shielded.say({ name: 'synced', night: 5_000_000n, asOf: NOW + 1, others: {} });
    });
    /* RED WHEN: what is handed over without a press is not what this wallet read after the screen opened. */
    expect(answers).toEqual([]);
    await act(async () => {
      unshielded.say({ name: 'synced', night: 12n, asOf: NOW + 2, others: {} });
    });
    /* RED WHEN: an ask approved before the passkey waits for the screen's own press once both sides are read. */
    expect(answers).toHaveLength(1);
    expect(readAddressesAndBalancesAnswer(answers[0], { atOrigin: ORIGIN, expectingNonce: 'ab1' })).toBeTruthy();
  });
});
