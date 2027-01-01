/** How one payment is named to the person: what it does, how much of which token, and when it was started. */
import type { Wanted } from '../wallets/wallet.js';
import { written } from './amount.js';
import type { Tokens } from './tokens-view.js';

type Text = (key: string, values?: Record<string, unknown>) => string;

export interface Named {
  readonly amount: string;
  readonly symbol: string;
}

/** A token the list does not name is written in its smallest unit. */
export function named(what: Wanted, tokens: Tokens, language: string, t: Text): Named {
  const listed = tokens.listed(what.token);
  return {
    amount: written(what.amount, listed?.decimals ?? 0, language),
    symbol: listed?.symbol ?? t('form.token.units')
  };
}

export function startedAt(at: number, language: string, t: Text, now = Date.now()): string {
  const then = new Date(at);
  const time = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(then);
  if (then.toDateString() === new Date(now).toDateString()) return t('when.today', { time });
  const date = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', year: 'numeric' }).format(then);
  return t('when.other', { date, time });
}
