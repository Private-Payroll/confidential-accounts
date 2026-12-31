/** A company's creation asked of the wallet's builder for a network this product does not run on is refused by name
 * before anything is built. */
import { describe, expect, it } from 'vitest';

import { accountBuilderDeps, answerAccountAsk } from './account-builder.js';

describe("a company's creation for a network this product does not run on", () => {
  it('IS REFUSED BY NAME, AND NOTHING IS BUILT', async () => {
    const answer = await answerAccountAsk(accountBuilderDeps({ keysAt: 'http://wallet.test/keys' }), {
      id: 4,
      ask: 'account-deploy',
      network: 'nowhere',
      foundingLeaf: '00'.repeat(32),
      label: 'a company',
      payKeyCommitment: '02'.repeat(32),
      foundingKey: { tag: 'schnorr', value: 'ab'.repeat(32) },
      verifiers: []
    });
    /* RED WHEN: the deploy is built for whatever network the ask names. */
    expect(answer).toMatchObject({ id: 4, ok: false, error: expect.stringMatching(/"nowhere" is not a network/u) });
  });
});
