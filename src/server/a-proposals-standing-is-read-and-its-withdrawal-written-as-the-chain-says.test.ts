/** A proposal's standing is read, and its withdrawal written, only as the chain says, for a seat that may act, over real HTTP. */
import { raiseByOf } from 'vaults-core/core/proposal-filing.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { CO, keptNow } from './a-company-of-two-seats.test-support.js';
import {
  CHAIN,
  chain,
  ledger,
  open,
  P,
  post,
  proposal
} from './a-proposal-relayed-on-a-stand-in-chain.test-support.js';

describe("A PROPOSAL'S STANDING IS READ AND ITS WITHDRAWAL WRITTEN AS THE CHAIN SAYS", () => {
  it("WHERE A PROPOSAL STANDS IS THE CHAIN'S, AND A COUNT ALREADY WRITTEN IS NEVER LOWERED", async () => {
    open.set(CHAIN, 2);
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/standing`, {})).body).toMatchObject({
      approvalCount: 2
    });
    open.set(CHAIN, 1);
    /* RED WHEN a later, lower read writes the count backwards. */
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/standing`, {})).body).toMatchObject({
      approvalCount: 2
    });
    chain.unreadable = true;
    /* RED WHEN a chain that did not answer is read as a count of nothing. */
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/standing`, {})).body).toMatchObject({
      approvalCount: 2
    });
  });

  it('THE STANDING READ NEVER WRITES BACK WHAT CHANGED WHILE IT WAS ASKING THE CHAIN', async () => {
    open.set(CHAIN, 1);
    const status = ledger.status;
    /* While the read waits on the chain, another request withdraws the proposal. */
    ledger.status = async () => {
      const answer = await status();
      await keptNow.proposal(proposal({ status: 'cancelled' }));
      return answer;
    };
    try {
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/standing`, {});
      /* RED WHEN: the record read before the chain answered is written back whole, undoing the withdrawal. */
      expect(r.body).toMatchObject({ status: 'cancelled' });
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('cancelled');
    } finally {
      ledger.status = status;
    }
  });

  it('A WITHDRAWAL CLOSES ONE ONLY WRITTEN DOWN, AND NEITHER ONE THE CHAIN HOLDS NOR ONE SENT AND NOT YET SEEN', async () => {
    /* Only written down, the chain's time past its deadline: withdrawn here with no call. RED WHEN a call is demanded for it, or one is sent. */
    const raiseBy = Number(raiseByOf(proposal().createdAt, 'governance')) * 1000;
    chain.chainTime = raiseBy - 1000;
    /* RED WHEN a raise that may still land is withdrawn before its deadline on the chain's clock. */
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {})).status).toBe(422);
    chain.chainTime = raiseBy;
    let r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {});
    expect(r.body).toMatchObject({ status: 'cancelled' });
    /* Sent, and not seen yet: it may still land. RED WHEN it is closed here. */
    chain.chainTime = Date.parse(proposal().createdAt);
    await keptNow.proposal(proposal());
    r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {});
    expect(r.status).toBe(422);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
    /* On the chain: withdrawn there, by the signer's own wallet. RED WHEN it is closed here, or a call is taken for it. */
    open.set(CHAIN, 1);
    /* Past its deadline, and the service's read of the history has not seen its raise yet. */
    chain.chainTime = raiseBy;
    chain.historyBehind = true;
    await keptNow.proposal(proposal());
    r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {});
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'error')).toMatch(/the chain holds this proposal, so it is withdrawn on the chain/u);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
    r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, { tx: 'AAAA' });
    expect(r.status).toBe(400);
    /* A ledger that does not answer withdraws nothing. */
    await keptNow.proposal(proposal());
    chain.unreadable = true;
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {})).status).toBe(422);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
  });
});
