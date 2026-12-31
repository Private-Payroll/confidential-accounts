// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ACT_ENDED_SCHEMA, PROGRESS_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';
import { KitProvider } from 'vaults-ui';
import { actInTheWallet, type ActOutcome } from 'vaults-web-shared/wallet-act.js';
import { closeWalletFrame, walletFrameState, walletInThisPage } from 'vaults-web-shared/wallet-frame.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LANGUAGES } from '../languages.js';
import { AccountFrame } from './account-frame.js';

/* The payroll page's own window around the wallet, with the wallet's half of an action spoken message by message. */

const WALLET = 'https://wallet.example';
const NONCE = 'act-1';
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
const card = () => document.querySelector<HTMLElement>('[data-account-frame]')!;
const bar = () => card().querySelector('[role=status]')!.textContent;
const button = () => card().querySelector<HTMLElement>('[data-action=stop-waiting]')!;
const inside = () => card().querySelector('iframe')!;

afterEach(() => {
  act(() => closeWalletFrame());
  cleanup();
});

/** An action started in the page's window, and what the wallet says of it from then on. */
async function started() {
  render(
    <KitProvider languages={LANGUAGES} pick="en">
      <AccountFrame />
    </KitProvider>
  );
  const seen: { outcome?: ActOutcome; error?: unknown; times: number } = { times: 0 };
  const call = vi.fn(async () => ({ status: 200, body: {} }));
  const run = () =>
    void actInTheWallet(walletInThisPage(window), WALLET, {
      intent: { name: 'pay-run', record: 'c-1' },
      nonce: NONCE,
      call
    }).then(
      (o) => {
        seen.outcome = o;
        seen.times += 1;
      },
      (e: unknown) => {
        seen.error = e;
        seen.times += 1;
      }
    );
  act(run);
  let from: Window | null = null;
  const says = async (data: unknown) => {
    /* Once the frame is taken away its window can still have a last word on its way. */
    from = card().querySelector('iframe')?.contentWindow ?? from;
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { origin: WALLET, source: from, data }));
    });
    await settle();
  };
  await says({ schema: READY_PING });
  await says({ schema: PROGRESS_SCHEMA, step: 1, steps: 2 });
  return { seen, says, call };
}
const ended = (over: Record<string, unknown>) => ({
  schema: ACT_ENDED_SCHEMA,
  nonce: NONCE,
  intent: 'pay-run',
  ended: 'done',
  step: 2,
  steps: 2,
  unconfirmed: 0,
  ...over
});
const STOPPED = { ended: 'stopped', step: 1, why: 'step-failed', unconfirmed: 1, stays: true };

describe("the wallet's window in the page while an action runs, and once it has ended", () => {
  it('closes by itself when the wallet says nothing is left to read', async () => {
    const { seen, says } = await started();
    expect(card().hidden).toBe(false);
    expect(bar()).toContain('Waiting for your account');
    expect(button().textContent).toBe('Stop waiting');
    await says(ended({}));
    /* RED WHEN: an action simply done leaves its window open for the person to put away. */
    expect(card().hidden).toBe(true);
    expect(seen.outcome).toMatchObject({ of: 'done' });
  });

  it.each([
    ['done, with something to read', { stays: true }, 'done'],
    ['stopped', STOPPED, 'stopped']
  ])('stays when the action is %s, with a bar that no longer waits', async (_, end, of) => {
    const { seen, says } = await started();
    const at = inside();
    await says(ended(end));
    /* RED WHEN: the window goes with an invitation link, a missing approval or the reason of a stop still unread. */
    expect(card().hidden).toBe(false);
    expect(inside()).toBe(at);
    /* RED WHEN: the bar still says it waits, or offers to stop what is over. */
    expect(bar()).toContain('This action is over');
    expect(card().textContent).not.toMatch(/waiting/iu);
    expect(button().textContent).toBe('Close');
    /* RED WHEN: the page learns how the action ended only once the person closes the window. */
    expect(seen).toMatchObject({ times: 1, outcome: { of } });
    fireEvent.click(button());
    await settle();
    expect(card().hidden).toBe(true);
    expect(card().querySelector('iframe')).toBeNull();
    /* RED WHEN: closing the window tells the page of a second end, or turns a done action into a stopped one. */
    expect(seen).toMatchObject({ times: 1, outcome: { of } });
  });

  it('makes no call and hears no end for a window whose action is over', async () => {
    const { seen, says, call } = await started();
    await says(ended(STOPPED));
    await says({
      schema: 'midnight-identity/act-call/v1',
      nonce: NONCE,
      step: 1,
      steps: 2,
      n: 1,
      method: 'GET',
      path: '/api/accounts/c-1'
    });
    await says(ended({}));
    /* RED WHEN: a window left open to be read can still have the page make a call for it, or change how the action ended. */
    expect(call).not.toHaveBeenCalled();
    expect(seen).toMatchObject({ times: 1, outcome: { of: 'stopped' } });
    expect(card().hidden).toBe(false);
  });

  it('is put away when the person stops waiting, and the page is told so once', async () => {
    const { seen, says } = await started();
    fireEvent.click(button());
    await settle();
    expect(card().hidden).toBe(true);
    /* RED WHEN: the page goes on waiting for an action the person stopped, and says nothing of it for minutes. */
    expect(seen).toMatchObject({ times: 1, outcome: { of: 'stopped', why: 'gave-up' } });
    await says(ended({}));
    /* RED WHEN: a window the person closed before the end comes back, or its late answer is taken. */
    expect(card().hidden).toBe(true);
    expect(seen).toMatchObject({ times: 1, outcome: { of: 'stopped' } });
  });

  it('never shows an action the person stopped in the window of the next one', async () => {
    const { says } = await started();
    fireEvent.click(button());
    await settle();
    const asked: unknown[] = [];
    act(() => {
      void actInTheWallet(walletInThisPage(window), WALLET, { intent: { name: 'raise-run' }, nonce: 'act-2' }).catch(
        () => undefined
      );
    });
    vi.spyOn(inside().contentWindow!, 'postMessage').mockImplementation((m: unknown) => void asked.push(m));
    await says({ schema: READY_PING });
    /* RED WHEN: a stopped payment is asked again first in the next action's window, where the person could approve it. */
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ nonce: 'act-2', intent: { name: 'raise-run' } });
  });

  it('goes with the page that showed it, an action under way told so', async () => {
    const { seen } = await started();
    cleanup();
    await settle();
    /* RED WHEN: a sign-in that ends elsewhere leaves a window, and the link in it, for whoever is next at the screen. */
    expect(walletFrameState()).toBe('away');
    expect(seen).toMatchObject({ times: 1, outcome: { of: 'stopped', why: 'gave-up' } });
  });

  it('gives focus back to the page where the button that opened it can take it no more', async () => {
    const opener = document.createElement('button');
    const panel = document.createElement('div');
    panel.setAttribute('data-panel', '');
    document.body.append(opener, panel);
    opener.focus();
    const { says } = await started();
    opener.remove();
    await says(ended({ stays: true }));
    button().focus();
    fireEvent.click(button());
    await settle();
    /* RED WHEN: a person on a keyboard is left nowhere once they close the window of an action that went through. */
    expect(document.activeElement).toBe(panel);
    panel.remove();
  });

  it('opens afresh for the next action, waiting again', async () => {
    const { says } = await started();
    await says(ended(STOPPED));
    act(() => {
      void actInTheWallet(walletInThisPage(window), WALLET, { intent: { name: 'pay-run' }, nonce: 'act-2' }).catch(
        () => undefined
      );
    });
    /* RED WHEN: the next action opens under a bar that says the account has finished. */
    expect(bar()).toContain('Waiting for your account');
    expect(button().textContent).toBe('Stop waiting');
  });

  it("gives a small phone's whole width to the wallet", async () => {
    await started();
    const dialog = card().querySelector('[role=dialog]')!;
    /* What each side of the wallet loses to the page's own padding, in px, on a phone under 352 px wide. */
    const padding = (e: Element): number => {
      const small = /max-\[22rem\]:px-(\d+)/u.exec(e.className);
      return 4 * Number(small?.[1] ?? /(?:^|\s)p[x]?-(\d+)/u.exec(e.className)?.[1] ?? 0);
    };
    /* RED WHEN: the page keeps so much of a 320 px phone that the wallet has under the 280 px it needs to take an Approve. */
    expect(320 - 2 * (padding(card()) + padding(dialog) + padding(inside()) + 1)).toBeGreaterThanOrEqual(280);
    expect(inside().className).not.toMatch(/\bm[xse]?-/u);
    /* RED WHEN: Close goes off the top of a short screen, or what does not fit can not be scrolled to. */
    expect(card().className).toMatch(/items-center-safe.*overflow-y-auto/u);
    expect(dialog.className).toContain('max-h-full');
    /* RED WHEN: the wallet in the page may no longer use a passkey, or copy a link. */
    expect(inside().getAttribute('allow')).toBe(
      'publickey-credentials-get; publickey-credentials-create; clipboard-write'
    );
    expect(inside().title).toBe('Your account');
  });

  it('has its frame named again when the person picks another language', () => {
    const languages = [...LANGUAGES, { tag: 'es', messages: { 'accountFrame.title': 'Tu cuenta' } }];
    const shown = (pick: string) => (
      <KitProvider languages={languages} pick={pick}>
        <AccountFrame />
      </KitProvider>
    );
    const { rerender } = render(shown('en'));
    act(() => void walletInThisPage(window).open(`${WALLET}/#/approve`, 'wallet'));
    const at = inside();
    expect(at.title).toBe('Your account');
    rerender(shown('es'));
    /* RED WHEN: a person who reads with a screen reader hears the frame named in the language they left, or it is loaded again. */
    expect(at.title).toBe('Tu cuenta');
    expect(inside()).toBe(at);
  });
});
