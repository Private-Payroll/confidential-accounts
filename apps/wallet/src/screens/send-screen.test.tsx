// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity, Secret } from 'midnight-identity';
import { addressFor, identityFromWords, newSecret, secretFromWords } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openAccount } from '../accounts/wallet-names.js';
import { dustAddressFor } from '../chain/dust.js';
import type { SendFacts, SendPlan, SendState } from '../chain/send.js';
import type { SendWiring } from '../chain/send-context.js';
import { SendContext } from '../chain/send-context.js';
import type { SendWay } from '../chain/send-from-the-screen.js';
import type { SendRefusal } from '../chain/send-record.js';
import { loadTermsSeen, recordTermsSeen } from '../chain/terms.js';
import { unshieldedKeystoreFor } from '../chain/unshielded.js';
import { NETWORK } from '../config.js';
import type { Session } from '../session.js';
import { useSession } from '../session.js';
import type { AskWhy } from '../session/proved.js';
import { asksWith, InASession, usedPasskey } from '../testing/in-a-session.js';
import { anOpenSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, render, screen } from '../testing/render.js';
import { aFreshBrowser } from '../testing/wallets-here.js';
import { Send } from './send.js';

/*
 * The send screen's sentences, confirmation and states, pinned at the interface with a fake engine; the real engine has
 * its own suite (`send.test.ts`).
 */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);
const shieldedRecipient = addressFor(ours.moneyAt(2).zswap, NETWORK).bech32;
const unshieldedRecipient = unshieldedKeystoreFor(ours, 2).getBech32Address().asString();

const scenarioPicker = (): HTMLFieldSetElement => {
  const found = document.querySelector<HTMLFieldSetElement>('fieldset[data-scenarios]');
  if (found === null) throw new Error('the screen shows no scenario picker');
  return found;
};

interface FakeWiring {
  readonly wiring: SendWiring;
  readonly plans: SendPlan[];
  readonly stops: number[];
  /** The passkey each yes came with. */
  readonly confirms: unknown[];
  readonly cancels: number[];
  readonly detaches: number[];
  readonly termsFetches: number[];
  emit(state: SendState): void;
  /** The payment has ended, or is told as not known yet. */
  over(): void;
}

/**
 * The fake wiring has no live half by default, so the screen opens in rehearsal mode; `live: true` gives the live
 * surface, with its own terms door when asked.
 */
function fakeWiring(
  options: {
    live?: boolean;
    fetchTerms?: () => Promise<{ hash: string; url: string }>;
  } = {}
): FakeWiring {
  const plans: SendPlan[] = [];
  const stops: number[] = [];
  const confirms: unknown[] = [];
  const cancels: number[] = [];
  const detaches: number[] = [];
  const termsFetches: number[] = [];
  let onState: ((s: SendState) => void) | null = null;
  let over = (): void => undefined;
  const ended = new Promise<void>((resolve) => {
    over = resolve;
  });
  const doorsFor = (_: unknown, account: number): SendWay => ({
    account,
    walletId: 'the wallet that pays',
    worker: () => {
      throw new Error('the fake engine asks no worker');
    },
    stop: async () => {
      stops.push(stops.length + 1);
    }
  });
  return {
    plans,
    stops,
    confirms,
    cancels,
    detaches,
    termsFetches,
    over: () => over(),
    emit: (state) => {
      act(() => {
        onState?.(state);
      });
    },
    wiring: {
      live: options.live
        ? {
            doorsFor,
            fetchTerms: () => {
              termsFetches.push(termsFetches.length + 1);
              return options.fetchTerms
                ? options.fetchTerms()
                : new Promise(() => {
                    /* never answers unless a test says so */
                  });
            }
          }
        : null,
      rehearsalDoorsFor: doorsFor,
      start: (_doors, plan, tell) => {
        plans.push(plan);
        onState = tell;
        return {
          confirm: (proved) => void confirms.push(proved),
          cancel: () => cancels.push(cancels.length + 1),
          detach: () => detaches.push(detaches.length + 1),
          ended
        };
      }
    }
  };
}

const sendScreen = (wiring: SendWiring, secret: Secret = newSecret()): ReactNode => (
  <SendContext.Provider value={wiring}>
    <Send identity={identityFromWords(TEST_MNEMONIC)} secret={secret} />
  </SendContext.Provider>
);
const renderSend = (wiring: SendWiring, secret?: Secret): ReturnType<typeof render> =>
  render(sendScreen(wiring, secret));

const typeRecipient = (value: string): void => {
  fireEvent.change(screen.getByLabelText(/The recipient/u), { target: { value } });
};
const typeAmount = (value: string): void => {
  fireEvent.change(screen.getByLabelText(/The amount/u), { target: { value } });
};
const checkButton = (): HTMLButtonElement => screen.getByText('Check this payment') as HTMLButtonElement;

const facts: SendFacts = {
  kind: 'unshielded',
  recipientBech32: unshieldedRecipient,
  stars: 250_000_000n,
  readBack: 'transaction',
  feeSpecks: 1_092_548_630_122_142n,
  nightBefore: 5_000_000_000n,
  nightAfter: 4_750_000_000n,
  dustBefore: 400_000_000_000_000_000n,
  dustAfter: 398_907_451_369_877_858n
};

beforeEach(async () => {
  await aFreshBrowser();
  cleanup();
  localStorage.clear();
});

describe('the form says the KIND back in words, and refuses by name', () => {
  it('an unshielded address is named unshielded; a shielded one, shielded', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    expect(screen.getByText(/an UNSHIELDED address/u)).toBeTruthy();
    typeRecipient(shieldedRecipient);
    expect(screen.getByText(/a SHIELDED address/u)).toBeTruthy();
  });

  it('a DUST address is refused on the form, with the reason', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(dustAddressFor(ours, 2));
    expect(screen.getByRole('alert').textContent).toMatch(/DUST.*cannot be paid/su);
    typeAmount('1');
    expect(checkButton().disabled).toBe(true);
  });

  it('the exact STARs ride beside the typed amount BEFORE anything is agreed', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeAmount('5');
    expect(screen.getByText(/Exactly 5,000,000 STARs/u)).toBeTruthy();
    typeAmount('0.000001');
    expect(screen.getByText(/Exactly 1 STARs/u)).toBeTruthy();
  });

  it('a seventh decimal is refused on the form, never rounded', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeAmount('1.0000001');
    expect(screen.getByRole('alert').textContent).toMatch(/Nothing was rounded/u);
  });

  it('1,5 is refused on the form in words that say what to type, and nothing can start', () => {
    renderSend(fakeWiring().wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('1,5');
    // RED WHEN: the comma is dropped, so fifteen are sent for one and a half, or the words would have a person type 15.
    expect(screen.getByRole('alert').textContent).toMatch(/two ways.*Type 1\.5 for one and a half/u);
    expect(checkButton().disabled).toBe(true);
  });

  it('12.500 is refused with what to type for each meaning', () => {
    renderSend(fakeWiring().wiring);
    typeAmount('12.500');
    expect(screen.getByRole('alert').textContent).toMatch(/two ways.*Type 12\.5 or 12500\./u);
  });

  it('nothing starts until both the recipient and the amount stand', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    expect(checkButton().disabled).toBe(true);
    typeRecipient(unshieldedRecipient);
    expect(checkButton().disabled).toBe(true);
    typeAmount('250');
    expect(checkButton().disabled).toBe(false);
    expect(fake.plans).toHaveLength(0);
  });

  it('the engine receives STARs, not NIGHT — the millionfold pin at the screen', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('5');
    fireEvent.click(checkButton());
    expect(fake.plans).toHaveLength(1);
    expect(fake.plans[0]?.stars).toBe(5_000_000n);
    expect(fake.plans[0]?.recipient.kind).toBe('unshielded');
  });
});

describe('the screen is never still while working', () => {
  it('each stage names itself, shows the clock, and the clock moves', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    expect(screen.getByText('Proving…')).toBeTruthy();
    expect(screen.getByText(/can take minutes/u)).toBeTruthy();
    expect(screen.getByText('0s')).toBeTruthy();
    fake.emit({ name: 'working', stage: 'proving', forMs: 65_000 });
    expect(screen.getByText('1m 05s')).toBeTruthy();
    fake.emit({ name: 'working', stage: 'submitting', forMs: 2_000 });
    expect(screen.getByText('Submitting…')).toBeTruthy();
  });
});

describe('the confirmation shows what WILL happen, read back', () => {
  const toConfirm = (): FakeWiring => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'confirm', facts });
    return fake;
  };

  it('recipient with both ends, amount with exact STARs, fee in DUST, balances after', () => {
    toConfirm();
    /* Both ends of the address — the standing habit. */
    const shortForm = screen.getByText(
      (text) =>
        text.includes('…') && text.startsWith(unshieldedRecipient.slice(0, unshieldedRecipient.lastIndexOf('1') + 1))
    );
    expect(shortForm.textContent?.endsWith(unshieldedRecipient.slice(-8))).toBe(true);
    /* The amount, exact, and WHERE it was read from. */
    expect(screen.getByText(/^250/u)).toBeTruthy();
    expect(screen.getByText(/Exactly 250,000,000 STARs/u)).toBeTruthy();
    expect(screen.getByText(/Read back out of the built transaction/u)).toBeTruthy();
    /* The fee, in DUST's own unit with the exact SPECKs beside it. */
    expect(screen.getByText((text) => text.includes('1.092548630122142 tDUST'))).toBeTruthy();
    expect(screen.getByText(/exactly 1,092,548,630,122,142 SPECKs/u)).toBeTruthy();
    /* What the balance becomes — before → after, both tokens. */
    expect(screen.getAllByText(/4750/u).length).toBeGreaterThan(0);
    /* The full address is one reveal away. */
    expect(screen.getByText(unshieldedRecipient)).toBeTruthy();
  });

  it('says ONCE, before, that sending cannot be undone', () => {
    toConfirm();
    expect(screen.getByText(/cannot be undone/u)).toBeTruthy();
  });

  it("a shielded amount says it is the builder's input, not a read-back", () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(shieldedRecipient);
    typeAmount('40');
    fireEvent.click(checkButton());
    fake.emit({
      name: 'confirm',
      facts: {
        ...facts,
        kind: 'shielded',
        recipientBech32: shieldedRecipient,
        stars: 40_000_000n,
        readBack: 'builder-input',
        nightBefore: 100_000_000n,
        nightAfter: 60_000_000n
      }
    });
    expect(screen.getByText(/cannot be read back off the transaction/u)).toBeTruthy();
    expect(screen.getByText(/the privacy working/u)).toBeTruthy();
  });

  it('Cancel cancels the send it started', () => {
    const fake = toConfirm();
    fireEvent.click(screen.getByText('Cancel'));
    expect(fake.cancels).toHaveLength(1);
  });
});

describe('the passkey before a send', () => {
  const press = (): void => {
    fireEvent.click(screen.getByText('Send with your passkey'));
  };
  const atConfirm = (askAgain: Session['askAgain']) => {
    const fake = fakeWiring();
    const held: Promise<unknown>[] = [];
    render(
      <InASession
        askAgain={askAgain}
        idle={{
          soon: false,
          stayOpen: () => undefined,
          whileWorking: (work) => {
            held.push(work);
            return work;
          }
        }}
      >
        {sendScreen(fake.wiring)}
      </InASession>
    );
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'confirm', facts });
    return { fake, held };
  };

  it('that is not used sends nothing, says so on the same card, and may be tried again', async () => {
    const answer = vi.fn<(why: AskWhy) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { fake } = atConfirm(asksWith(answer));
    press();
    /* RED WHEN: Send pressed with the passkey refused sends all the same. */
    expect(await screen.findByText('Your passkey was not used, so nothing was sent.')).toBeTruthy();
    expect(fake.confirms).toEqual([]);
    press();
    await vi.waitFor(() => expect(fake.confirms).toHaveLength(1));
    expect(answer.mock.calls).toEqual([['send'], ['send']]);
    expect(screen.queryByText('Your passkey was not used, so nothing was sent.')).toBeNull();
  });

  it.each([
    ['locks itself', 'by the clock'],
    ['is locked', 'by the press']
  ])('is not pressed: a payment left at its card is put away as the wallet %s', async (_, how) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const fake = fakeWiring();
      const OnlyWhileOpen = (): ReactNode => (useSession().phase.name === 'unlocked' ? sendScreen(fake.wiring) : null);
      const { now } = await anOpenSession({ screens: <OnlyWhileOpen /> });
      typeRecipient(unshieldedRecipient);
      typeAmount('250');
      fireEvent.click(checkButton());
      fake.emit({ name: 'confirm', facts });
      expect(fake.detaches).toEqual([]);
      if (how === 'by the clock') act(() => void vi.advanceTimersByTime(5 * 60_000));
      else act(() => now().lock());
      /* RED WHEN: a payment nobody confirmed keeps its coins set aside behind a locked wallet. */
      expect(fake.detaches).toHaveLength(1);
      expect(fake.confirms).toEqual([]);
      await reachesPhase(now, 'locked');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('that fails is told in its own words, and sends nothing', async () => {
    const { fake } = atConfirm(() => Promise.reject(new Error('that passkey is not this wallet’s')));
    press();
    expect(await screen.findByText(/that passkey is not this wallet’s/u)).toBeTruthy();
    expect(fake.confirms).toEqual([]);
  });

  it('holds the wallet open with the payment, from the press until it has ended', async () => {
    const { fake, held } = atConfirm(() => Promise.resolve(usedPasskey()));
    press();
    expect(held).toHaveLength(1);
    let isOver = false;
    void held[0]?.then(() => {
      isOver = true;
    });
    await vi.waitFor(() => expect(fake.confirms).toHaveLength(1));
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    /* RED WHEN: the wallet locks itself, and its worker stops, while a payment is being proved. */
    expect(isOver).toBe(false);
    fake.over();
    await vi.waitFor(() => expect(isOver).toBe(true));
  });
});

describe('the endings say exactly what is known — and no more', () => {
  const start = (): FakeWiring => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    return fake;
  };

  it('sent: the identifier, the figures — and NO irreversibility lecture afterwards', () => {
    const fake = start();
    fake.emit({ name: 'sent', txId: '00ab'.repeat(17), facts });
    expect(screen.getByText(/Sent\./u)).toBeTruthy();
    expect(screen.getByText('00ab'.repeat(17))).toBeTruthy();
    expect(screen.getByText(/Copy the transaction identifier/u)).toBeTruthy();
    /* the warning belongs BEFORE a send, and afterwards it is only
     * cruelty — pinned by absence. */
    expect(screen.queryByText(/cannot be undone/u)).toBeNull();
  });

  it('never confirmed: says where to look, and never that it was sent or failed', () => {
    const fake = start();
    fake.emit({ name: 'unconfirmed', identifiers: ['00ab'], facts });
    const told = screen.getByRole('alert').textContent ?? '';
    expect(told).toMatch(/does not show this payment.*Ask the person you paid.*home screen has a button/u);
    expect(screen.getByText('00ab')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Sent\.|did not go through|No money moved/u);
  });

  it('never gone through: says that the money is here and that it may be paid again', () => {
    const fake = start();
    fake.emit({ name: 'never', identifiers: ['00ab'], facts });
    /* RED WHEN: the screen goes on as if the payment were on its way, with no way back to the form. */
    expect(screen.getByText(/It never went through\. The money is still in this wallet\./u)).toBeTruthy();
    expect(screen.getByText('Start again')).toBeTruthy();
  });

  it('final by the node and not yet seen: never told as sent', () => {
    const fake = start();
    fake.emit({ name: 'sent', txId: '00ab', unseen: true, facts });
    /* RED WHEN: a payment that may have failed inside its block is told as sent. */
    expect(document.body.textContent).toMatch(/has not yet seen for itself how it ended/u);
    expect(document.body.textContent).not.toMatch(/Sent\.|accepted the transaction/u);
  });

  it('cancelled: nothing moved, coins released', () => {
    const fake = start();
    fake.emit({ name: 'cancelled' });
    expect(screen.getByText(/Nothing was sent\./u)).toBeTruthy();
    expect(screen.getByText(/coins it had set aside are released/u)).toBeTruthy();
  });

  it('a payment stopped by a record of ours is told in the screen’s own words, for every reason there is', () => {
    const fake = start();
    const codes: readonly (readonly [SendRefusal, RegExp])[] = [
      ['on-its-way', /already sent this payment.*result is not known yet/u],
      ['already-sent', /already sent this payment.*after you started this one/u],
      ['tried-since', /tried this same payment after you started this one.*did not go through/u],
      ['landed-after-all', /first payment went through.*home screen and press Understood/u],
      ['unread', /Check with the people you paid.*press Understood on the home screen/u],
      ['newer', /Reload this page/u],
      ['not-confirmed', /not known whether it went through.*Ask the person you paid.*let me pay this again/u],
      ['went-wrong', /no money moved.*send us the details below/u],
      ['not-read', /could not look up the payments/u],
      ['not-saved', /could not save a record.*without clearing this site's data/u],
      ['started-long-ago', /^You started this a while ago/u]
    ];
    for (const [code, words] of codes) {
      fake.emit({ name: 'refused', code, message: 'for the console' });
      const told = screen.getByRole('alert').textContent ?? '';
      expect(told).toMatch(words);
      expect(told).toMatch(/not sent|Nothing was sent/u);
    }
  });

  it("refused: the engine's words verbatim, and a way to start again", () => {
    const fake = start();
    fake.emit({ name: 'refused', message: 'the fee cannot be paid: no DUST. Nothing was sent and no money moved.' });
    expect(screen.getByRole('alert').textContent).toBe(
      'the fee cannot be paid: no DUST. Nothing was sent and no money moved.'
    );
    fireEvent.click(screen.getByText('Start again'));
    expect(screen.getByLabelText(/The recipient/u)).toBeTruthy();
  });

  it('THE MIDDLE: unknown says unknown, hands over identifiers, never claims either way', () => {
    const fake = start();
    fake.emit({
      name: 'unknown',
      identifiers: ['id-one', 'id-two'],
      facts,
      stillWaiting: true,
      message: 'the network has not answered in 45 seconds. Do not send again on the assumption it failed.'
    });
    expect(screen.getByText(/We do not know yet whether this payment went through\./u)).toBeTruthy();
    expect(screen.getByText('id-one')).toBeTruthy();
    expect(screen.getByText('id-two')).toBeTruthy();
    /* The screen says the wallet is watching and the question is carried on the home screen; the copy button is a courtesy. */
    // RED WHEN: the wallet is said to go on checking once it is closed.
    expect(screen.getByText(/Still checking\. .*while the wallet is open/u)).toBeTruthy();
    expect(screen.queryByText(/Sent\./u)).toBeNull();
    expect(screen.queryByText(/refused/iu)).toBeNull();
  });

  it("a RESOLVED middle says failed in the engine's words, with the identifiers", () => {
    const fake = start();
    fake.emit({
      name: 'failed',
      identifiers: ['id-one'],
      facts,
      message:
        "this payment did not go through: the transaction's own deadline has " +
        'passed and it never appeared on the chain as far as this wallet could see, ' +
        'so it can no longer be included and this payment is over. Whether it went ' +
        'through BEFORE the deadline and was simply never visible from here is NOT ' +
        'known. The only thing that said no was a silence. Check this payment on a ' +
        'block explorer before sending it again.'
    });
    expect(screen.getByText(/This payment did not go through\./u)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/can no longer be included/u);
    /* The screen must not be showing anybody "nothing moved". */
    expect(screen.getByRole('alert').textContent).not.toMatch(/[Nn]othing moved/u);
    expect(screen.getByText('id-one')).toBeTruthy();
    /* Terminal: the form comes back through Start again. */
    fireEvent.click(screen.getByText('Start again'));
    expect(screen.getByLabelText(/The recipient/u)).toBeTruthy();
  });
});

describe('the rehearsal is said out loud, and the paying wallet is named', () => {
  it('the banner says pretend chain and no real money, and scenarios lock in flight', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    expect(screen.getByText(/A rehearsal, not a real send/u)).toBeTruthy();
    expect(screen.getByText(/pretend chain/u)).toBeTruthy();
    expect(screen.getByText(/no real money can move/iu)).toBeTruthy();
    /* The picker is a FIELDSET, enabled before a send and disabled once one is in flight. */
    const fieldset = scenarioPicker();
    expect(fieldset.disabled).toBe(false);
    typeRecipient(unshieldedRecipient);
    typeAmount('1');
    fireEvent.click(checkButton());
    fake.emit({ name: 'working', stage: 'starting', forMs: 0 });
    expect(fieldset.disabled).toBe(true);
  });

  it('pays from the LAST-USED wallet, the one home has open — never account 0 by habit', () => {
    const fake = fakeWiring();
    const secret = secretFromWords(TEST_MNEMONIC);
    openAccount(walletIdOf(secret), 2);
    renderSend(fake.wiring, secret);
    expect(screen.getAllByText(/Subwallet 2/u).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Main wallet/u)).toBeNull();
  });

  it('leaving the screen stops the rehearsal behind the doors', () => {
    const fake = fakeWiring();
    const view = renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('1');
    fireEvent.click(checkButton());
    view.unmount();
    expect(fake.stops.length).toBeGreaterThan(0);
    expect(fake.detaches.length).toBeGreaterThan(0);
  });
});

describe('the live surface — real by default, rehearsal one quiet click away', () => {
  it('live mode is the default, says this is a test network (the record says so), and names every host', () => {
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    expect(screen.getByText(/This is a test network\./u)).toBeTruthy();
    /* The hosts are named before anything is pressed; the key material is this wallet's own, so the Foundation's bucket is not named as one. */
    expect(screen.getByText(/own origin/u)).toBeTruthy();
    expect(screen.getByText(/pinned fingerprints/u)).toBeTruthy();
    expect(screen.queryByText(/midnight-s3-fileshare/u)).toBeNull();
    expect(screen.getByText(new RegExp(`${networkRecord(NETWORK).label} node`, 'u'))).toBeTruthy();
    expect(screen.queryByText(/A rehearsal, not a real send/u)).toBeNull();
    expect(document.querySelector('fieldset[data-scenarios]')).toBeNull();
  });

  it('names its network only as the network record does, never by a name written in the screen', () => {
    /* RED WHEN the live notice writes a network's name itself instead of the record's label, which is true on whichever network this wallet is built for. */
    renderSend(fakeWiring({ live: true }).wiring);
    const notice = document.querySelector('section[aria-label^="This is a test network."]');
    const label = networkRecord(NETWORK).label;
    expect(notice?.textContent).toContain(`moves tNIGHT on ${label}, a test network`);
    expect(notice?.textContent).toContain(`through the ${label} node`);
    const leftOver = (notice?.textContent ?? '').split(label).join('');
    for (const id of NETWORK_IDS) expect(leftOver.toLowerCase()).not.toContain(id);
  });

  it('the toggle goes to the pretend chain and back, and hides while a send runs', () => {
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    fireEvent.click(screen.getByText('Practise on a pretend chain first'));
    expect(screen.getByText(/A rehearsal, not a real send/u)).toBeTruthy();
    fireEvent.click(screen.getByText('Back to real sending'));
    expect(screen.getByText(/This is a test network\./u)).toBeTruthy();
    typeRecipient(unshieldedRecipient);
    typeAmount('1');
    fireEvent.click(checkButton());
    fake.emit({ name: 'working', stage: 'starting', forMs: 0 });
    expect(screen.queryByText('Practise on a pretend chain first')).toBeNull();
  });

  it('without a live wiring the screen opens straight into the rehearsal', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    expect(screen.getByText(/A rehearsal, not a real send/u)).toBeTruthy();
    expect(screen.queryByText(/This is a test network\./u)).toBeNull();
    expect(fake.termsFetches).toHaveLength(0);
  });
});

describe("the network's terms — shown once, recorded, blocking nothing", () => {
  it('first live visit fetches, shows the url and the hash, and records', async () => {
    const fake = fakeWiring({
      live: true,
      fetchTerms: () => Promise.resolve({ hash: 'ab12'.repeat(16), url: 'https://terms.example/t' })
    });
    renderSend(fake.wiring);
    expect(fake.termsFetches).toHaveLength(1);
    expect(await screen.findByText('ab12'.repeat(16))).toBeTruthy();
    expect(screen.getByText('https://terms.example/t')).toBeTruthy();
    expect(screen.getByText(/not a gate of this wallet/u)).toBeTruthy();
    await vi.waitFor(() => expect(loadTermsSeen()).toMatchObject({ hash: 'ab12'.repeat(16) }));
  });

  it('a second visit shows no terms card at all', async () => {
    await recordTermsSeen({ hash: 'seen', url: 'https://terms.example/t' });
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    expect(screen.queryByText(/network’s terms/u)).toBeNull();
    expect(fake.termsFetches).toHaveLength(0);
  });

  it('a failed fetch blocks nothing and says so quietly', async () => {
    const fake = fakeWiring({
      live: true,
      fetchTerms: () => Promise.reject(new Error('the indexer is away'))
    });
    renderSend(fake.wiring);
    expect(await screen.findByText(/could not be fetched right now/u)).toBeTruthy();
    expect(screen.getByText(/Sending is not blocked/u)).toBeTruthy();
    /* The form still stands and still starts. */
    typeRecipient(unshieldedRecipient);
    typeAmount('1');
    expect(checkButton().disabled).toBe(false);
    fireEvent.click(checkButton());
    expect(fake.plans).toHaveLength(1);
  });

  it('the rehearsal never fetches terms — its promise is that nothing dials', () => {
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    /* One fetch on the live screen (never answered here)… */
    expect(fake.termsFetches).toHaveLength(1);
    fireEvent.click(screen.getByText('Practise on a pretend chain first'));
    /* …and none for switching to the pretend chain. */
    expect(fake.termsFetches).toHaveLength(1);
    expect(screen.queryByText(/network’s terms/u)).toBeNull();
  });
});

/*
 * A proof runs in a worker that dies with the page, and a record covers only a submitted transaction: so the screen
 * shows honest progress, treats a refused wake lock as a state, tells the truth for a dying tab and warns before anyone is trapped.
 */

/** A wake lock that answers, and a record of what was asked of it. */
function grantingWakeLock(): {
  readonly requests: string[];
  readonly releases: number[];
  readonly install: () => void;
} {
  const requests: string[] = [];
  const releases: number[] = [];
  return {
    requests,
    releases,
    install: () => {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: (kind: string) => {
            requests.push(kind);
            return Promise.resolve({
              release: () => {
                releases.push(releases.length + 1);
                return Promise.resolve();
              }
            });
          }
        }
      });
    }
  };
}

/** A browser that HAS the API and says no — the state, not the error. */
const refusingWakeLock = (): void => {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: { request: () => Promise.reject(new Error('NotAllowedError')) }
  });
};

const noWakeLockAtAll = (): void => {
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
};

/** Let the wake-lock promise settle inside `act`, so React has re-rendered
 * before anything is asserted about what the screen says. */
const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};

describe('the waiting behaviour: stay on this screen, awake', () => {
  const started = (): FakeWiring => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    return fake;
  };

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'wakeLock');
    vi.restoreAllMocks();
  });

  /** Honest progress and no percentage: the prover reports none, so the screen shows the stage, the clock and a usual duration. */
  it('says how long this usually takes, whose measurement it is, and shows no bar', async () => {
    noWakeLockAtAll();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 3_000 });
    await settle();
    expect(screen.getByText(/On a laptop this usually finishes in around/u)).toBeTruthy();
    expect(screen.getByText(/A phone has never been measured/u)).toBeTruthy();
    expect(screen.getByText(/no percentage to show you/u)).toBeTruthy();
    /* Not a bar, not a meter, not a spinner claiming a fraction. */
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.querySelector('progress')).toBeNull();
  });

  /** The duration before the send and the one during it come from one constant: two hardcoded numbers would drift. */
  it('the duration before the send and the duration during it are the same number', async () => {
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    const before = screen.getByText(/Pick a moment when you can leave this open/u).textContent ?? '';
    const stated = /(\d+m \d\ds|\d+s)/u.exec(before)?.[1] ?? '';
    expect(stated).toBeTruthy();

    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'working', stage: 'proving', forMs: 1_000 });
    await settle();
    expect(screen.getByText(/On a laptop this usually finishes in around/u).textContent).toContain(stated);
  });

  /** Both doors say the screen has to stay open: the live banner before anything is typed, and the confirmation before the button. */
  it('the live screen says you have to stay on it, before anything is typed', () => {
    const fake = fakeWiring({ live: true });
    renderSend(fake.wiring);
    expect(screen.getByText(/You have to stay on this screen while it works/u)).toBeTruthy();
    expect(screen.getByText(/Pick a moment when you can leave this open/u)).toBeTruthy();
  });

  it('the confirmation says it again, before the button — and it is not the undo sentence', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'confirm', facts });
    const wait = screen.getByText(/this screen has to stay open the whole time/u);
    const undo = screen.getByText(/cannot be undone/u);
    /* Two different sentences: the irreversibility line says nothing about time, and the waiting line nothing about refunds. */
    expect(wait).not.toBe(undo);
    expect(undo.textContent).not.toMatch(/stay open/u);
    expect(wait.textContent).not.toMatch(/cannot be undone/u);
    /* Both BEFORE the button, in document order. */
    const send = screen.getByText('Send with your passkey');
    expect(wait.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(undo.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /** The tab that dies anyway gets the truth, that it did not happen: pinned by what the screen says and by what it refuses to say. */
  it('while proving, says nothing was sent, nothing is pending, and nothing may still land', async () => {
    noWakeLockAtAll();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 5_000 });
    await settle();
    const truth = screen.getByText(/Nothing has been sent yet/u);
    expect(truth.textContent).toMatch(/no money moves/u);
    expect(truth.textContent).toMatch(/nothing is left pending/u);
    expect(truth.textContent).toMatch(/nothing to come back to/u);
    /* And never the sentence that would make a dead tab sound survivable. */
    expect(truth.textContent).not.toMatch(/still (land|arrive|go through)/u);
    expect(screen.queryByText(/carried on the home screen/u)).toBeNull();
  });

  it('and says none of that once the send is over — the warning is not left standing', async () => {
    noWakeLockAtAll();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 5_000 });
    await settle();
    expect(screen.getByText(/Stay on this screen\./u)).toBeTruthy();
    fake.emit({ name: 'sent', txId: 'ff00'.repeat(17), facts });
    await settle();
    expect(screen.queryByText(/Stay on this screen\./u)).toBeNull();
    expect(screen.queryByText(/keeping the screen awake/u)).toBeNull();
  });

  /* ------------------------------------------------------- the wake lock */

  it('asks for the screen wake lock when proving starts, and not before', async () => {
    const lock = grantingWakeLock();
    lock.install();
    const fake = started();
    fake.emit({ name: 'working', stage: 'balancing', forMs: 1_000 });
    await settle();
    expect(lock.requests).toHaveLength(0);
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    expect(lock.requests).toEqual(['screen']);
    expect(screen.getByText(/keeping the screen awake/u)).toBeTruthy();
  });

  it('releases it when proving ends', async () => {
    const lock = grantingWakeLock();
    lock.install();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    expect(lock.releases).toHaveLength(0);
    fake.emit({ name: 'working', stage: 'submitting', forMs: 0 });
    await settle();
    expect(lock.releases).toHaveLength(1);
  });

  /** *"including on failure and on unmount."* */
  it('releases it when the send FAILS, and when the screen goes away under it', async () => {
    const failing = grantingWakeLock();
    failing.install();
    const one = started();
    one.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    one.emit({
      name: 'failed',
      identifiers: ['id-one'],
      facts,
      message: 'it did not go through.'
    });
    await settle();
    expect(failing.releases).toHaveLength(1);

    cleanup();
    const leaving = grantingWakeLock();
    leaving.install();
    const fake = fakeWiring();
    const view = renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    view.unmount();
    await settle();
    expect(leaving.releases).toHaveLength(1);
  });

  /** A refused wake lock is a sentence, not an error: a browser that says no still proves and still sends. */
  it('A REFUSED lock is a sentence, not an error — and the send still completes', async () => {
    refusingWakeLock();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    expect(screen.getByText(/will not keep the screen awake/u)).toBeTruthy();
    expect(screen.getByText(/Keep it awake yourself/u)).toBeTruthy();
    expect(screen.queryByText(/is keeping the screen awake/u)).toBeNull();
    /* The refusal never reaches the engine: the clock is still moving and the
     * send still ends the way it would have. */
    fake.emit({ name: 'working', stage: 'proving', forMs: 61_000 });
    await settle();
    expect(screen.getByText('1m 01s')).toBeTruthy();
    fake.emit({ name: 'sent', txId: 'ab99'.repeat(17), facts });
    await settle();
    expect(screen.getByText(/Sent\./u)).toBeTruthy();
    expect(screen.getByText('ab99'.repeat(17))).toBeTruthy();
  });

  /** A browser with no wake lock at all says the SAME sentence — a person can
   * do nothing different about the two, so they are not two sentences. */
  it('a browser with no wake lock at all says the same thing', async () => {
    noWakeLockAtAll();
    const fake = started();
    fake.emit({ name: 'working', stage: 'proving', forMs: 0 });
    await settle();
    expect(screen.getByText(/will not keep the screen awake/u)).toBeTruthy();
    fake.emit({ name: 'sent', txId: 'cd11'.repeat(17), facts });
    await settle();
    expect(screen.getByText(/Sent\./u)).toBeTruthy();
  });
});

/*
 * The order of the confirmation's facts, and of the form beside the work, is a security property: a restyle must not
 * reorder it.
 */
describe('the order of things, pinned', () => {
  const positionsOf = (...texts: readonly (string | RegExp)[]): number[] =>
    texts.map((text) => {
      const found = screen.getByText(text);
      return [...document.querySelectorAll('*')].indexOf(found);
    });

  const toConfirm = (kind: 'unshielded' | 'shielded' = 'unshielded'): FakeWiring => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(kind === 'shielded' ? shieldedRecipient : unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    fake.emit({ name: 'confirm', facts });
    return fake;
  };

  /** The four facts in the order somebody checks them: who is paid, how much, the fee, and what is left. */
  it('the confirmation reads To, then Amount, then the fee, then what is left', () => {
    toConfirm();
    const [to = -1, amount = -1, fee = -1, after = -1] = positionsOf(
      /^To$/u,
      /^Amount$/u,
      /^The fee, in DUST$/u,
      /afterwards$/u
    );
    expect(to).toBeLessThan(amount);
    expect(amount).toBeLessThan(fee);
    expect(fee).toBeLessThan(after);
  });

  /** The two things said before the button come before it in the document too, for a keyboard and a screen reader. */
  it('everything a person is told comes before the control they are told about', () => {
    toConfirm();
    const [after = -1, undo = -1, wait = -1] = positionsOf(
      /afterwards$/u,
      /cannot be undone/u,
      /this screen has to stay open the whole time/u
    );
    const send = [...document.querySelectorAll('*')].indexOf(screen.getByText('Send with your passkey'));
    expect(after).toBeLessThan(undo);
    expect(undo).toBeLessThan(wait);
    expect(wait).toBeLessThan(send);
  });

  /** The form is gone while a send can still change the world: a form beside a running send is a second door onto the engine. */
  it('the form is not on screen while anything is in flight', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    expect(screen.queryByLabelText(/The recipient/u)).not.toBeNull();

    for (const state of [
      { name: 'working', stage: 'proving', forMs: 0 },
      { name: 'confirm', facts },
      { name: 'unknown', identifiers: ['id'], facts, stillWaiting: true, message: 'not known.' }
    ] as SendState[]) {
      fake.emit(state);
      expect(screen.queryByLabelText(/The recipient/u)).toBeNull();
      expect(screen.queryByText('Check this payment')).toBeNull();
    }
  });

  /** The rehearsal picker cannot be changed under a send that is running —
   * the same rule, on the control that decides which chain is being used. */
  it('the scenario picker cannot be changed while a send is in flight', () => {
    const fake = fakeWiring();
    renderSend(fake.wiring);
    typeRecipient(unshieldedRecipient);
    typeAmount('250');
    fireEvent.click(checkButton());
    const picker = scenarioPicker;
    fake.emit({ name: 'confirm', facts });
    expect(picker().disabled).toBe(true);
    fake.emit({
      name: 'unknown',
      identifiers: ['id'],
      facts,
      stillWaiting: true,
      message: 'not known.'
    });
    expect(picker().disabled).toBe(true);
    /* And it comes back once the send is over and nothing can change. */
    fake.emit({ name: 'cancelled' });
    expect(picker().disabled).toBe(false);
  });
});
