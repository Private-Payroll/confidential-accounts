/** What the page is told when the wallet would not take its ask: that it may not ask, or that the ask could not be read. */
import { describe, expect, it } from 'vitest';

import { aWalletThatAnswers } from './testing/a-wallet-that-answers.js';
import { askWallet, WalletClosed } from './wallet-sign-in.js';

const WALLET = 'https://wallet.example';

/** The refusal the page reads when the wallet answers one ask with `reason`. */
async function refusedWith(reason: string): Promise<WalletClosed> {
  const { view } = aWalletThatAnswers(WALLET, () => ({ schema: 'midnight-identity/disclosure-refused/v1', reason }));
  const refusal: unknown = await askWallet(view, WALLET, { schema: 'an-ask' }).catch((e: unknown) => e);
  if (!(refusal instanceof WalletClosed)) throw new Error('the wallet was not read as refusing');
  return refusal;
}

describe('an ask the wallet refuses before anybody is asked', () => {
  /* RED WHEN: a page that may not ask is told that its ask could not be read, and to reload and try again. */
  it('is told as one this page may not make', async () => {
    const { refusal, message } = await refusedWith('not-allowed');
    expect(refusal).toEqual({ of: 'not-allowed' });
    expect(message).toContain('nothing has been sent');
    expect(message).not.toContain('could not read');
    expect(message).not.toContain('ry again');
  });

  it('is told as unreadable where that is what it was', async () => {
    expect((await refusedWith('unreadable')).refusal).toEqual({ of: 'unreadable' });
  });

  /* RED WHEN: a reason a newer wallet gives, which this page does not know, leaves the page waiting. */
  it('ends at once for a reason this page does not know', async () => {
    expect((await refusedWith('a-reason-of-later')).refusal).toEqual({ of: 'declined' });
  });
});
