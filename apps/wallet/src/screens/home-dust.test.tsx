// @vitest-environment jsdom
/** The button that turns NIGHT into DUST, and the choice to always pay network fees. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { type Identity, identityFromSecret, newSecret } from 'midnight-identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { alwaysPaysOwnFees } from '../accounts/own-fees.js';
import { feesOf, feesShownAs } from '../actions/hand-over-in-the-wallet.js';
import { NightIntoDustContext } from '../chain/balance-context.js';
import type { NightTurned } from '../chain/night-into-dust.js';
import { InASession } from '../testing/in-a-session.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import { DustActions } from './home-dust.js';

const person: Identity = identityFromSecret(newSecret());

const drawn = (turn: (stillWanted: () => boolean) => Promise<NightTurned>) => {
  const asked: number[] = [];
  const view = render(
    <NightIntoDustContext.Provider
      value={async (_identity, account, stillWanted) => {
        asked.push(account);
        return turn(stillWanted);
      }}
    >
      <DustActions identity={person} account={3} />
    </NightIntoDustContext.Provider>
  );
  return { asked, view, button: () => screen.getByRole('button', { name: 'Turn NIGHT into DUST' }) };
};

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

describe('turning NIGHT into DUST from the home screen', () => {
  it('nothing is asked before the press, and the open account is the one asked for', async () => {
    const d = drawn(async () => ({ name: 'turned', coins: 1, fee: 2_000_000_000_000_000n }));
    expect(d.asked).toEqual([]);
    fireEvent.click(d.button());
    /* RED WHEN: the cost is not told, or another account's NIGHT is registered. */
    expect(await screen.findByText(/It cost at most 2 DUST/)).toBeTruthy();
    expect(d.asked).toEqual([3]);
  });

  it('too early shows the time, and the button can be pressed again', async () => {
    const at = new Date(1_800_000_000_000);
    const d = drawn(async () => ({ name: 'too-early', at }));
    fireEvent.click(d.button());
    /* RED WHEN: a person is told only that it is too early, or is left waiting on it. */
    expect(await screen.findByText(at.toLocaleString())).toBeTruthy();
    expect(d.button().hasAttribute('disabled')).toBe(false);
  });

  it.each([
    [{ name: 'already' }, /already makes DUST/],
    [{ name: 'no-night' }, /holds no NIGHT/],
    [{ name: 'too-early', at: null }, /too little NIGHT/]
  ] satisfies [NightTurned, RegExp][])('%o is told in its own words', async (ended, words) => {
    fireEvent.click(drawn(async () => ended).button());
    /* RED WHEN: one ending is told as another. */
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('a failure is told in the words it came with', async () => {
    fireEvent.click(drawn(() => Promise.reject(new Error('the node is away'))).button());
    /* RED WHEN: a failed press looks like nothing happened. */
    expect(await screen.findByText(/the node is away/)).toBeTruthy();
  });

  it('holds the wallet open from the press until it has ended', async () => {
    let end = (_: NightTurned): void => undefined;
    const ends = new Promise<NightTurned>((resolve) => {
      end = resolve;
    });
    const held: Promise<unknown>[] = [];
    const whileWorking = <T,>(work: Promise<T>): Promise<T> => {
      held.push(work);
      return work;
    };
    render(
      <InASession idle={{ soon: false, stayOpen: () => undefined, whileWorking }}>
        <NightIntoDustContext.Provider value={() => ends}>
          <DustActions identity={person} account={3} />
        </NightIntoDustContext.Provider>
      </InASession>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turn NIGHT into DUST' }));
    /* RED WHEN: the wallet locks itself while the registration is being made. */
    expect(held).toHaveLength(1);
    end({ name: 'already' });
    await expect(held[0]).resolves.toEqual({ name: 'already' });
  });

  it('a second press waits for the first, and a page that is left is no longer wanted', () => {
    const seen = vi.fn<() => boolean>();
    const d = drawn((stillWanted) => {
      seen.mockImplementation(stillWanted);
      return new Promise(() => undefined);
    });
    fireEvent.click(d.button());
    fireEvent.click(d.button());
    /* RED WHEN: two registrations of the same NIGHT are made at once. */
    expect(d.asked).toEqual([3]);
    expect(seen()).toBe(true);
    d.view.unmount();
    /* RED WHEN: a registration is still sent after the person left the screen. */
    expect(seen()).toBe(false);
  });
});

describe('always paying network fees oneself', () => {
  it('is off until chosen, is kept in this browser, and can be taken back', () => {
    drawn(async () => ({ name: 'already' }));
    const box = screen.getByRole('checkbox', { name: 'Always pay network fees myself' });
    expect(alwaysPaysOwnFees()).toBe(false);
    fireEvent.click(box);
    /* RED WHEN: the choice is not kept, or a window goes on saying a fee payer is asked. */
    expect(alwaysPaysOwnFees()).toBe(true);
    expect(feesShownAs('act.finish-company.shown.fees')).toBe('act.fee.you-pay');
    fireEvent.click(box);
    expect(alwaysPaysOwnFees()).toBe(false);
    expect(feesShownAs('act.finish-company.shown.fees')).toBe('act.finish-company.shown.fees');
  });

  it("decides a step's fees: the person's own wallet, and only when chosen", () => {
    const ctx = { intent: { name: 'approve-proposal' as const } };
    /* RED WHEN: the choice does not reach the step's hand-over, or a person who never chose it is not covered. */
    expect(feesOf({ ...ctx, paysOwnFees: true }, 'co')).toEqual({ ownWalletChosen: true });
    expect(feesOf({ ...ctx, paysOwnFees: false }, 'co')).toEqual({});
  });
});
