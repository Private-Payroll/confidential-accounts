/** A wallet's window for a test of one ask: it listens at once, and answers what is asked with what the test gives it. */
import { READY_PING } from 'midnight-identity/profile/channel';

import type { Openable, WalletWindow } from '../wallet-sign-in.js';

/** Any object that crosses between the page and the wallet, before anybody has read it. */
export type Crossing = Readonly<Record<string, unknown>>;

export const isCrossing = (value: unknown): value is Crossing => typeof value === 'object' && value !== null;

/** What crosses as the browser hands it over: a copy, with nothing in it but data. */
export function asItCrosses(value: unknown): Crossing {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  if (!isCrossing(copy)) throw new Error('nothing crossed that has fields');
  return copy;
}

/**
 * @param origin - The wallet's address, which its messages arrive from.
 * @param answer - What the wallet says to an ask, a list for one thing after another, or undefined for one it never answers.
 * @returns The view the page opens the wallet in, every ask it was sent, and how many windows were opened.
 */
export function aWalletThatAnswers(
  origin: string,
  answer: (ask: unknown) => unknown
): { readonly view: Openable; readonly asked: Crossing[]; readonly opened: () => number } {
  const asked: Crossing[] = [];
  const hearing = new Set<(event: MessageEvent) => void>();
  let windows = 0;
  const open = (): WalletWindow => {
    windows += 1;
    const says = (from: WalletWindow, data: unknown): void => {
      queueMicrotask(() => {
        const event = new MessageEvent('message', { data, origin });
        Object.defineProperty(event, 'source', { value: from });
        for (const hears of hearing) hears(event);
      });
    };
    const wallet: WalletWindow = {
      closed: false,
      postMessage: (message) => {
        asked.push(asItCrosses(message));
        const said = answer(message);
        for (const one of Array.isArray(said) ? said : [said]) if (one !== undefined) says(wallet, one);
      }
    };
    says(wallet, { schema: READY_PING });
    return wallet;
  };
  const view: Openable = {
    open,
    addEventListener: (_type, hears) => void hearing.add(hears),
    removeEventListener: (_type, hears) => void hearing.delete(hears),
    setTimeout: (run, ms) => Number(setTimeout(run, ms)),
    clearTimeout: (id) => clearTimeout(id)
  };
  return { view, asked, opened: () => windows };
}
