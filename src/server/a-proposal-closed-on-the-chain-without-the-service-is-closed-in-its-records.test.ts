/**
 * A proposal carried out or withdrawn by a call a signer's wallet sent straight to the chain is closed in the service's record, as the chain's history shows it closed.
 * Over real HTTP, beside one company of two seats; nothing here sends a call, so the ledger's door for a proven call refuses every one.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type CompanyReads, CompanyReadsAt } from '../db/company-at.js';
import {
  aCompanyOfTwoSeats,
  ADA,
  CO,
  EVE,
  keptNow,
  readCompany,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { proposalRelayRoutes } from './proposal-relays.js';

const open = new Map<string, number>();
let history: ClosedOnChain = 'carried';
let callsSent = 0;
const historyAskedOf: string[] = [];

const ledger = {
  wiring: 'simulated' as const,
  status: async (): Promise<LedgerStatus | null> => ({
    assets: [],
    openProposals: [...open].map(([id, approvals]) => ({ id: id as Hex, change: '00'.repeat(32) as Hex, approvals })),
    threshold: 2,
    vaultThresholds: [],
    signerCount: 2,
    movementCount: 0,
    retiredVaults: []
  }),
  submitProvenCall: async () => {
    callsSent += 1;
    throw new Error('closing a record sends no call');
  }
};

aCompanyOfTwoSeats((app, deps) => {
  app.use(
    proposalRelayRoutes({
      signedIn: deps.signedIn,
      member: deps.member,
      refuseSigningSecret: (_req, _res, next) => next(),
      store: store(),
      ledger,
      wiring: () => ledger.wiring,
      directoryOf: deps.directoryOf,
      recordRefusal: () => undefined,
      proposalIdOf: (h, salt, vault) => MidnightCommitments.proposalId(h as Hex, salt as Hex, vault as Hex | undefined),
      closedOnChain: async (accountId, chainId) => {
        historyAskedOf.push(accountId);
        return open.has(chainId) ? 'open' : history;
      }
    })
  );
});

const P = 'prp_closedAAAAAAA';
const CHAIN = '23'.repeat(32);
const proposal = (over: Partial<SealedProposal> = {}): SealedProposal => ({
  id: P,
  accountId: CO,
  status: 'open',
  createdAt: '2026-10-07T00:00:00.000Z',
  digest: '11'.repeat(32) as Hex,
  chainId: CHAIN as Hex,
  approvalCount: 1,
  keyEpoch: 0,
  sealed: { iv: '', tag: '', body: '' },
  raisedAt: '2026-10-07T00:01:00.000Z',
  ...over
});

beforeEach(async () => {
  open.clear();
  history = 'carried';
  callsSent = 0;
  await keptNow.proposal(proposal());
});

const closed = (
  who: string,
  how?: string,
  filer = who === 'ada' ? ADA.statement.signingKey : EVE.statement.signingKey
) =>
  sendAs(who)(`/api/accounts/${CO}/proposals/${P}/closed`, {
    method: 'POST',
    body: JSON.stringify({ filer, ...(how === undefined ? {} : { how }) })
  });

describe("A PROPOSAL CLOSED STRAIGHT ON THE CHAIN IS CLOSED IN THE SERVICE'S RECORD AS THE CHAIN CLOSED IT", () => {
  it("one the account's history shows carried out is marked carried out, whatever the request names, and no call is sent", async () => {
    const r = await closed('ada');
    /* RED WHEN: a proposal carried out by a signer's own wallet stays open in the company's records. */
    expect(r.status).toBe(200);
    expect(bodyField(r.body, 'status')).toBe('executed');
    expect((await readCompany((reads) => reads.getProposal(P)))!.status).toBe('executed');
    expect(callsSent).toBe(0);
  });

  it("one the history shows withdrawn is marked withdrawn, never carried out on a device's word", async () => {
    history = 'withdrawn';
    /* RED WHEN: a request naming the wrong way closes the record that way - a withdrawn run marked carried out, or the reverse. */
    expect((await closed('ada', 'carried')).status).toBe(409);
    expect((await readCompany((r) => r.getProposal(P)))!.status).toBe('open');
    /* RED WHEN: a proposal withdrawn by a signer's own wallet stays open in the company's records. */
    expect(bodyField((await closed('ada')).body, 'status')).toBe('cancelled');
    expect((await readCompany((r) => r.getProposal(P)))!.status).toBe('cancelled');
  });

  it('one the chain still holds open, or whose closing cannot be told from the history, is answered as it stands', async () => {
    open.set(CHAIN, 1);
    /* RED WHEN: a proposal the chain still holds open is closed. */
    expect(bodyField((await closed('ada', 'carried')).body, 'status')).toBe('open');
    open.clear();
    history = 'unknown';
    /* RED WHEN: a proposal is closed when its history could not be read or does not say how it closed. */
    expect(bodyField((await closed('ada', 'carried')).body, 'status')).toBe('open');
    expect((await readCompany((r) => r.getProposal(P)))!.status).toBe('open');
  });

  it('one the service never saw raised is closed when the history shows it closed, and one the chain never held is not', async () => {
    await keptNow.proposal(proposal({ raisedAt: undefined }));
    /* RED WHEN: a proposal raised and carried out straight on the chain between two reads of the service is left open for good. */
    expect(bodyField((await closed('ada')).body, 'status')).toBe('executed');
    await keptNow.proposal(proposal({ raisedAt: undefined }));
    history = 'never';
    /* RED WHEN: a proposal only written down is marked closed because the chain does not hold it. */
    expect((await closed('ada')).status).toBe(409);
    expect((await readCompany((r) => r.getProposal(P)))!.status).toBe('open');
  });

  it('only a seat of the company may close it, under its own filing key, and only as carried out or withdrawn', async () => {
    /* RED WHEN: a seat of another company, or a request under a key no seat of this company holds, closes the record. */
    expect((await closed('eve')).status).not.toBe(200);
    expect((await closed('ada', undefined, 'cc'.repeat(32))).status).toBe(403);
    /* RED WHEN: a request may name a closing that is neither. */
    expect((await closed('ada', 'blocked')).status).toBe(400);
    expect((await readCompany((r) => r.getProposal(P)))!.status).toBe('open');
  });

  it('THE CHAIN IS ASKED ABOUT THE COMPANY THE CHECK ADMITTED, NEVER THE ONE A PROPOSAL READ NAMES', async () => {
    const read = CompanyReadsAt.prototype.read;
    const namingAnother = vi.spyOn(CompanyReadsAt.prototype, 'read').mockImplementation(function <T>(
      this: CompanyReadsAt,
      fn: (reads: CompanyReads) => Promise<T>
    ): Promise<T> {
      return read.bind(this)((reads) =>
        fn({
          ...reads,
          getProposal: async (id) => {
            const p = await reads.getProposal(id);
            return p === null ? null : { ...p, accountId: 'acc_another' };
          }
        })
      );
    });
    historyAskedOf.length = 0;
    try {
      history = 'never';
      expect((await closed('ada')).status).toBe(409);
      history = 'unknown';
      expect((await closed('ada')).status).toBe(200);
    } finally {
      namingAnother.mockRestore();
    }
    /* RED WHEN: a proposal route asks the chain about the company its proposal row names instead of the checked one. */
    expect(historyAskedOf).toEqual([CO, CO]);
  });

  it('one already closed is answered as it stands', async () => {
    await keptNow.proposal(proposal({ status: 'cancelled' }));
    /* RED WHEN: a withdrawn proposal is turned into a carried-out one by a later request. */
    expect(bodyField((await closed('ada', 'carried')).body, 'status')).toBe('cancelled');
  });
});
