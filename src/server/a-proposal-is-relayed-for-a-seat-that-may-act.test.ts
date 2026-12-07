// A proposal's raise, approval, withdrawal and carrying out are relayed with no key, only for a seat that may act,
// over real HTTP and a stand-in chain: Ada holds a seat, Bo an approver's, Eve another company's, Cy no seat.
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { pureCircuits } from '../../contracts/managed/contract/index.js';
import { pureCircuits as vaultPure } from '../../contracts/managed-vault/contract/index.js';
import { ANOTHER_REQUEST_HOLDS_IT } from '../core/another-request-holds-it.js';
import type { Hex } from '../core/crypto.js';
import { signingPublicKeyOf } from '../core/crypto.js';
import { DEVICE_RAISE_VERSION } from '../core/device-raise.js';
import { acceptanceHashOf } from '../core/invitation.js';
import {
  batchDigestOf,
  type ProposalFiling,
  sealTransferProposal,
  signProposalFiling
} from '../core/proposal-filing.js';
import type { Invite, SealedProposal } from '../core/types.js';
import { MidnightCommitments } from '../midnight/commitments.js';
import { recordsKeypairFrom } from '../midnight/company-nonce-secret.js';
import { secretRunWindowFrom } from '../midnight/secret-run-window.js';
import { adoptionRoundOf, firstSecretRunCarriedOf, secretRunOf } from '../midnight/vault-start.js';
import { bodyField } from '../testing/answer-body.js';
import { ADA, BO, chains, CO, keptNow, OTHER, seatOf, sendAs, store } from './a-company-of-two-seats.test-support.js';
import {
  adopted,
  CHAIN,
  chain,
  FILER,
  ledger,
  open,
  P,
  post,
  proposal,
  secrets,
  sent,
  started,
  tx
} from './a-proposal-relayed-on-a-stand-in-chain.test-support.js';

describe('A PROPOSAL IS RELAYED WITH NO KEY, FOR A SEAT THAT MAY ACT', () => {
  it("AN APPROVAL A SEAT'S DEVICE PROVED IS RELAYED AS AN APPROVAL, AND THE CHAIN'S COUNT IS WRITTEN DOWN", async () => {
    open.set(CHAIN, 0);
    const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) });
    /* RED WHEN the route relays nothing, or relays it as another call. */
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'approve', proposal: CHAIN }]);
    /* RED WHEN the count is not read back off the chain after the send, or the proposal is not marked seen. */
    expect(r.body).toMatchObject({ id: P, chainId: CHAIN, approvalCount: 1, status: 'open' });
    expect(typeof bodyField(r.body, 'raisedAt')).toBe('string');
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.approvalCount).toBe(1);
  });

  it('AN APPROVAL WHOSE FEE COULD NOT BE PAID IS REFUSED AS NOTHING SENT, WITH THE CODE A PAGE SAYS IT BY', async () => {
    open.set(CHAIN, 0);
    chain.feeNotPaid = true;
    const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) });
    /* RED WHEN: a fee that could not be paid reaches the page with no code, so it can only say the step did not finish. */
    expect(r).toMatchObject({ status: 422, body: { nothingWasSent: true, code: 'fee-not-paid' } });
    chain.feeNotPaid = false;
    chain.refuseAtTheDoor = 'the chain refused it. Nothing was sent.';
    /* RED WHEN: a refusal that is not about the fee is given the fee's code. */
    expect(
      bodyField(
        (await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) })).body,
        'code'
      )
    ).toBeUndefined();
  });

  it('NO ROUTE TAKES A KEY: A BODY THAT CARRIES ONE IS REFUSED, AND NOTHING IS SENT', async () => {
    open.set(CHAIN, 0);
    const key = 'ab'.repeat(32);
    /* RED WHEN a route's schema stops being strict, so a viewing key is carried past it. */
    for (const [path, body] of [
      [`/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN), viewingKey: key }],
      [`/api/accounts/${CO}/proposals/${P}/standing`, { viewingKey: key }],
      [`/api/accounts/${CO}/proposals/${P}/cancel`, { viewingKey: key }],
      [
        `/api/accounts/${CO}/proposals/${P}/send`,
        { tx: tx('propose', CHAIN), version: DEVICE_RAISE_VERSION, viewingKey: key }
      ],
      [
        `/api/accounts/${CO}/proposals/${P}/carry`,
        { tx: tx('setThreshold', CHAIN), circuit: 'setThreshold', viewingKey: key }
      ],
      [`/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN), viewingKey: key }]
    ] as const) {
      const r = await post('ada', path, body);
      expect(r.status, path).toBe(400);
      expect(bodyField(r.body, 'nothingWasSent'), path).toBe(true);
      /* Refused as a field the route does not take, with no code: so the named refusal below is the rule, not the strictness. */
      expect(bodyField(r.body, 'code'), path).toBeUndefined();
    }
    /* RED WHEN the named refusal of a signing secret is taken off the approval route. */
    expect(
      bodyField(
        (
          await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, {
            tx: tx('approve', CHAIN),
            signingSecret: key
          })
        ).body,
        'code'
      )
    ).toBe('signing-secret-refused');
    expect(sent).toEqual([]);
  });

  it("ONLY A MEMBER OF THE PROPOSAL'S COMPANY REACHES ANY OF ITS ROUTES, AND ONLY ITS SEATS ARE RELAYED FOR", async () => {
    open.set(CHAIN, 0);
    const calls = [
      [`/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) }],
      [`/api/accounts/${CO}/proposals/${P}/standing`, {}],
      [`/api/accounts/${CO}/proposals/${P}/cancel`, { tx: tx('cancel', CHAIN) }],
      [`/api/accounts/${CO}/proposals/${P}/send`, { tx: tx('propose', CHAIN), version: DEVICE_RAISE_VERSION }],
      [`/api/accounts/${CO}/proposals/${P}/carry`, { tx: tx('setThreshold', CHAIN), circuit: 'setThreshold' }],
      [`/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN) }]
    ] as const;
    const gatedOnly = ['retirement', 'carried', 'closed'].map(
      (r) => [`/api/accounts/${CO}/proposals/${P}/${r}`, {}] as const
    );
    for (const [path, body] of [...calls, ...gatedOnly]) {
      /* RED WHEN the company check is taken off the route: another company's seat would be relayed for. */
      expect((await post('eve', path, body)).status, path).toBe(404);
      /* RED WHEN the proposal is not read in the checked company: a member reaches another company's proposal. */
      const underOther = await post('eve', path.replace(CO, OTHER), body);
      expect([underOther.status, underOther.body], path).toEqual([404, { error: 'not found' }]);
      expect((await post(null, path, body)).status, path).toBe(401);
    }
    /* The gate lets a member through: the same member's company's proposal answers. */
    expect((await post('cy', `/api/accounts/${CO}/proposals/${P}/standing`, {})).status).toBe(200);
    const none = await post('cy', `/api/accounts/${CO}/proposals/prp_none/standing`, {});
    expect([none.status, none.body]).toEqual([404, { error: 'not found' }]);
    for (const [path, body] of calls.filter(([p]) => !p.endsWith('/standing'))) {
      /* RED WHEN the directory seat is not asked: a member with no seat would be relayed for. */
      const r = await post('cy', path, body);
      expect(r.status, path).toBe(422);
      expect(r.body).toMatchObject({ nothingWasSent: true });
      expect(bodyField(r.body, 'error'), path).toMatch(/you hold no seat on this company/u);
    }
    expect(sent).toEqual([]);
    /* And the other way: another company's member cannot reach Ada's company's proposal list to write one down. */
    expect((await post('eve', `/api/accounts/${CO}/proposals`, { proposal: {} })).status).toBe(404);
    expect((await post('ada', `/api/accounts/${OTHER}/proposals`, { proposal: {} })).status).toBe(404);
  });

  it('A PROPOSAL WITHDRAWN, CARRIED OUT OR STOPPED TAKES NO APPROVAL, AND NOTHING IS SENT', async () => {
    open.set(CHAIN, 0);
    for (const status of ['cancelled', 'executed', 'blocked'] as const) {
      await keptNow.proposal(proposal({ status }));
      /* RED WHEN the route stops reading the plain status before it relays. */
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) });
      expect(r.status, status).toBe(422);
    }
    expect(sent).toEqual([]);
  });

  it("A PROPOSAL SENT AND NEVER SEEN IS WITHDRAWN WITH NO CALL ONLY ONCE THE CHAIN'S OWN TIME IS PAST ITS DEADLINE AND THE CHAIN NEVER HELD IT", async () => {
    /* The proposal is written down a day before this deadline: a raise of it lands only in a block before it. */
    const DEADLINE = Date.parse('2026-10-08T00:00:00.000Z');
    await keptNow.proposal(proposal({ txRef: 'ref-x' }));
    const cancel = (body: object = {}) => post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, body);

    /* Inside the deadline it may still land. RED WHEN it is closed here, or the refusal does not say until when. */
    chain.chainTime = DEADLINE - 1_000;
    let r = await cancel();
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'error')).toMatch(
      /may still arrive until 2026-10-08T00:00:00\.000Z, by the chain's time/u
    );
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
    /* RED WHEN a time the caller names is taken in place of the chain's. */
    expect((await cancel({ chainTime: DEADLINE + 1_000 })).status).toBe(400);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');

    /* Past the deadline and a raise of it did land: RED WHEN it is closed here as withdrawn. */
    chain.chainTime = DEADLINE;
    for (const landed of ['open', 'carried', 'withdrawn', 'unknown'] as const) {
      chain.history = landed;
      r = await cancel();
      expect(r.status, landed).toBe(422);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status, landed).toBe('open');
    }
    chain.history = 'never';

    /* RED WHEN it is closed with the chain's time unread, or read from this service's own clock. */
    chain.chainTime = null;
    expect((await cancel()).status).toBe(422);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');

    /* Past the deadline by the chain's time, never held: no raise of it can land. RED WHEN it is still refused, or a call is sent. */
    chain.chainTime = DEADLINE;
    r = await cancel();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'cancelled' });
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('cancelled');
    expect(sent).toEqual([]);
  });

  it('A RECORD THE CHAIN DOES NOT HOLD AND NO RAISE WAS RELAYED FOR IS WITHDRAWN ONLY BY ITS WRITER, ONLY ONCE NO RAISE OF IT CAN LAND, AND ONE STOPPED BY POLICY IS READ ON THE CHAIN', async () => {
    /* A signer's wallet may send its raise straight to the chain, leaving nothing here; it lands only in a block before a day after it was written down. */
    const DEADLINE = Date.parse('2026-10-08T00:00:00.000Z');
    /* A filing is kept once, so a record Ada filed is a proposal of its own, beside the one every case starts with. */
    const W = 'prp_writtenByAda';
    const byAda = {
      id: W,
      digest: '12'.repeat(32) as Hex,
      filedBy: { publicKey: FILER['ada'] as Hex, signature: '00'.repeat(64) as Hex }
    };
    const cancel = (who: string) => post(who, `/api/accounts/${CO}/proposals/${W}/cancel`, {});
    await keptNow.proposal(proposal(byAda));

    /* Inside the deadline. RED WHEN it is closed here at once, or the refusal does not say until when. */
    chain.chainTime = DEADLINE - 1_000;
    let r = await cancel('ada');
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'error')).toMatch(
      /sent straight from a signer's wallet may still arrive until 2026-10-08T00:00:00\.000Z, by the chain's time/u
    );
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('open');

    /* Past the deadline, another seat. RED WHEN a seat that did not write it down closes it. */
    chain.chainTime = DEADLINE;
    r = await cancel('bo');
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'error')).toMatch(/only the signer who wrote it down withdraws it/u);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('open');

    /* Past the deadline, its writer: no raise of it can land. */
    r = await cancel('ada');
    expect(r.body).toMatchObject({ status: 'cancelled' });
    expect(sent).toEqual([]);

    /* Stopped by the company's policy, and the chain holds it, past the deadline, with the history not yet showing it. RED WHEN it is closed with the chain unread. */
    await keptNow.proposal(proposal({ ...byAda, status: 'blocked' }));
    open.set(CHAIN, 1);
    chain.historyBehind = true;
    expect((await cancel('ada')).status).toBe(422);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('blocked');
    /* Stopped by policy, not on the chain, inside the deadline. RED WHEN it is closed while a raise of it may still land. */
    open.clear();
    chain.historyBehind = false;
    chain.chainTime = DEADLINE - 1_000;
    expect((await cancel('ada')).status).toBe(422);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('blocked');
    chain.chainTime = DEADLINE;
    expect((await cancel('ada')).body).toMatchObject({ status: 'cancelled' });
    expect(sent).toEqual([]);
  });

  it('A SEND AND A WITHDRAWAL OF ONE PROPOSAL AT ONCE: THE SEND CLAIMS IT, AND THE WITHDRAWAL IS REFUSED WITHOUT CLOSING IT', async () => {
    /* Past its deadline and never held, so its writer could withdraw it with no call, were no send of it in flight. */
    const W = 'prp_writtenByAda';
    const byAda = {
      id: W,
      digest: '12'.repeat(32) as Hex,
      filedBy: { publicKey: FILER['ada'] as Hex, signature: '00'.repeat(64) as Hex }
    };
    await keptNow.proposal(proposal(byAda));
    chain.chainTime = Date.parse('2026-10-08T00:00:00.000Z');
    let reached!: () => void;
    let letThrough!: () => void;
    const atTheDoor = new Promise<void>((r) => (reached = r));
    const opened = new Promise<void>((r) => (letThrough = r));
    chain.door = () => {
      reached();
      return opened;
    };
    const sending = post('ada', `/api/accounts/${CO}/proposals/${W}/send`, {
      tx: tx('propose', CHAIN),
      version: DEVICE_RAISE_VERSION
    });
    await atTheDoor;
    try {
      /* RED WHEN: the withdrawal does not read the send's claim, so it closes a proposal whose raise is on its way. */
      const r = await post('ada', `/api/accounts/${CO}/proposals/${W}/cancel`, {});
      expect(r.status).toBe(422);
      expect(bodyField(r.body, 'error')).toMatch(
        /being sent to the chain right now|sent to the chain while it was being withdrawn/u
      );
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('open');
    } finally {
      letThrough();
    }
    expect((await sending).status).toBe(200);
    expect(sent.map((s) => s.circuit)).toEqual(['propose']);
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(W)))!.status).toBe('open');
  });

  /* RED WHEN: a send another request holds is answered in words only, so no client knows to ask again. */
  it('A SEND ANOTHER REQUEST HOLDS IS ANSWERED AS HELD, WITH THE CODE A CLIENT ASKS AGAIN ON, AND NOTHING IS SENT', async () => {
    await keptNow.proposal(proposal());
    const at = await keptNow.at(CO).write((ops) => ops.takeClaim(`send ${P}`, 60_000));
    const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/send`, {
      tx: tx('propose', CHAIN),
      version: DEVICE_RAISE_VERSION
    });
    expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true, ...ANOTHER_REQUEST_HOLDS_IT } });
    expect(bodyField(r.body, 'error')).toMatch(/is being sent from another request right now/u);
    expect(sent).toEqual([]);
    await keptNow.at(CO).write((ops) => ops.releaseClaim(`send ${P}`, at ?? 0));
  });

  it('A WITHDRAWAL OF A PROPOSAL CARRIED OUT WHILE THE CHAIN WAS READ IS REFUSED IN ITS CLAIM, AND NOTHING IS SENT', async () => {
    open.set(CHAIN, 1);
    const status = ledger.status;
    const carriedMeanwhile = vi.spyOn(ledger, 'status').mockImplementationOnce(async () => {
      await keptNow.proposal(proposal({ status: 'executed' }));
      return status();
    });
    try {
      /* RED WHEN: the withdrawal's claim is taken on the status read before the chain was asked, not in its own transaction. */
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, { tx: tx('cancel', CHAIN) });
      expect(r.status).toBe(422);
      expect(bodyField(r.body, 'error')).toMatch(/carried out, so there is nothing to withdraw/u);
    } finally {
      carriedMeanwhile.mockRestore();
    }
    expect(sent).toEqual([]);
  });

  it('A GOVERNANCE CHANGE CARRIED OUT IS WRITTEN DOWN AS CARRIED OUT ONLY ONCE THE CHAIN CLOSED IT', async () => {
    /* Not on the chain: nothing to carry out. */
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/carry`, {
          tx: tx('setThreshold', CHAIN),
          circuit: 'setThreshold'
        })
      ).status
    ).toBe(422);
    open.set(CHAIN, 2);
    const r = await post('bo', `/api/accounts/${CO}/proposals/${P}/carry`, {
      tx: tx('setThreshold', CHAIN),
      circuit: 'setThreshold'
    });
    /* RED WHEN the circuit named is not the one relayed, or the proposal is not closed once the chain closed it. */
    expect(sent).toEqual([{ accountId: CO, circuit: 'setThreshold', proposal: CHAIN }]);
    expect(r.body).toMatchObject({ status: 'executed' });
    /* RED WHEN a circuit the route does not carry is relayed. */
    expect(
      (await post('ada', `/api/accounts/${CO}/proposals/${P}/carry`, { tx: tx('approve', CHAIN), circuit: 'approve' }))
        .status
    ).toBe(400);
  });

  describe("A VAULT'S ADOPTION THE CHAIN CARRIED OUT IS WRITTEN DOWN AS CARRIED OUT, AND NOTHING ELSE IS", () => {
    const V = 'ab'.repeat(32) as Hex;
    const A = 'prp_adoptionAAAA';
    const round = adoptionRoundOf(pureCircuits, V);
    const raisedAt = '2026-10-20T18:03:50.963Z';
    const adoption = (over: Partial<SealedProposal> = {}) =>
      proposal({ id: A, chainId: round.proposal, digest: round.payload, raisedAt, ...over });
    const carried = (who: string, id = A, body: Record<string, unknown> = { vault: V }) =>
      post(who, `/api/accounts/${CO}/proposals/${id}/carried`, body);

    it("writes it down once the chain no longer holds it open and shows the vault adopted by the company's account, sending nothing", async () => {
      await keptNow.proposal(adoption());
      open.set(round.proposal, 1);
      adopted.add(V);
      /* RED WHEN: an adoption the chain still holds open is written down as carried out - its approvals would be refused. */
      const stillOpen = await carried('ada');
      expect(stillOpen.status).toBe(409);
      expect(bodyField(stillOpen.body, 'error')).toMatch(
        /still shows this adoption open, so it does not mark it done yet\. The vault is not affected\. Press again in a minute$/u
      );
      open.delete(round.proposal);
      adopted.clear();
      /* RED WHEN: an adoption closed on the chain without the vault adopted - withdrawn - is written down as carried out. */
      const notAdopted = await carried('ada');
      expect(bodyField(notAdopted.body, 'error')).toMatch(/does not show this vault adopted yet/u);
      /*
       * RED WHEN: a refusal the page says after "the adoption is carried out on the chain" tells the person to approve,
       * raise or withdraw it again, or to change the service; or does not say the vault is not affected and nothing was sent.
       */
      expect(notAdopted.body).toMatchObject({ nothingWasSent: true });
      expect(bodyField(notAdopted.body, 'error')).toMatch(/The vault is not affected\. Press again in a minute$/u);
      expect(bodyField(notAdopted.body, 'error')).not.toMatch(/withdrawn|Approve|raise|turns that read on/u);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(A)))!.status).toBe('open');
      adopted.add(V);
      chain.unreadable = true;
      /* RED WHEN: a chain that did not answer is read as one that closed it. */
      expect((await carried('ada')).status).toBe(503);
      chain.unreadable = false;
      /* RED WHEN: the vault's adoption, carried out on the chain, stays open with no approvals on every screen. */
      expect((await carried('ada')).body).toMatchObject({ status: 'executed' });
      expect(sent).toEqual([]);
    });

    it('keeps a change written while the chain is read: the adoption is written down as carried out on the newest', async () => {
      await keptNow.proposal(adoption());
      adopted.add(V);
      /* Another request writes the chain's count of approvals while this one reads the chain. */
      chain.whileRead = async () => {
        await keptNow.proposal({ ...(await keptNow.at(CO).read((reads) => reads.getProposal(A)))!, approvalCount: 2 });
      };
      expect((await carried('ada')).body).toMatchObject({ status: 'executed' });
      /* RED WHEN: the adoption is written down from the proposal as read before the chain, over the change made meanwhile. */
      expect(await keptNow.at(CO).read((reads) => reads.getProposal(A))).toMatchObject({
        status: 'executed',
        approvalCount: 2
      });
    });

    it("writes down a retired vault's adoption made again from the proposal that retired it, and only under that proposal", async () => {
      const RETIRED_BY = '7c'.repeat(32);
      const again = adoptionRoundOf(pureCircuits, V, RETIRED_BY);
      /* An adoption made again is filed as a proposal of its own. */
      const AGAIN = 'prp_adoptedAgain';
      await keptNow.proposal(adoption({ id: AGAIN, chainId: again.proposal, digest: again.payload }));
      adopted.add(V);
      /* RED WHEN: a vault adopted again stays open on every screen, because its record is checked against the first adoption. */
      expect((await carried('ada', AGAIN, { vault: V, again: RETIRED_BY })).body).toMatchObject({ status: 'executed' });
      await keptNow.proposal(adoption({ id: AGAIN, chainId: again.proposal, digest: again.payload }));
      /* RED WHEN: a re-adoption is written down without the proposal it was made from, or under another one. */
      expect((await carried('ada', AGAIN)).status).toBe(409);
      expect((await carried('ada', AGAIN, { vault: V, again: '7d'.repeat(32) })).status).toBe(409);
      expect(sent).toEqual([]);
      /* Withdrawn, so the next case's adoption of the same change is the company's only live one. */
      await keptNow.proposal(
        adoption({ id: AGAIN, chainId: again.proposal, digest: again.payload, status: 'cancelled' })
      );
    });

    it("refuses a run that closed unpaid, any proposal that is not that vault's adoption, and one withdrawn", async () => {
      adopted.add(V);
      /* A run raised, approved and never paid, closed on the chain once its window passed: no longer open there. */
      await keptNow.proposal(proposal({ raisedAt, approvalCount: 2 }));
      /* RED WHEN: a run the chain closed unpaid is written down as carried out, and every screen shows it paid. */
      expect(bodyField((await carried('ada', P)).body, 'error')).toMatch(/not the adoption of that vault/u);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
      /* RED WHEN: a proposal is taken for an adoption because the vault named is adopted, whatever the proposal is. */
      const OTHER_CHANGE = 'prp_anotherChange';
      await keptNow.proposal(adoption({ id: OTHER_CHANGE, digest: '34'.repeat(32) as Hex }));
      expect((await carried('ada', OTHER_CHANGE)).status).toBe(409);
      /* RED WHEN: an adoption is written down for a vault it is not the adoption of. */
      await keptNow.proposal(adoption());
      adopted.add('cd'.repeat(32));
      expect((await carried('ada', A, { vault: 'cd'.repeat(32) })).status).toBe(409);
      /* RED WHEN: a proposal withdrawn is written down again as carried out. */
      await keptNow.proposal(adoption({ status: 'cancelled' }));
      expect((await carried('ada')).status).toBe(409);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(A)))!.status).toBe('cancelled');
      /* RED WHEN: a proposal the chain never showed raised is written down as carried out. */
      await keptNow.proposal(adoption({ raisedAt: undefined }));
      expect((await carried('ada')).status).toBe(409);
    });

    it('is asked only from a seat that may act, of a company the person is a member of', async () => {
      await keptNow.proposal(adoption());
      adopted.add(V);
      /* RED WHEN: a member who holds no seat writes a proposal down as carried out. */
      expect((await carried('cy')).status).toBe(403);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(A)))!.status).toBe('open');
      /* RED WHEN: a person not a member of the company reaches it. */
      expect((await carried('eve')).status).toBe(404);
      /* RED WHEN: a request that names no vault is taken. */
      expect((await carried('ada', A, {})).status).toBe(400);
      expect((await carried('ada')).body).toMatchObject({ status: 'executed' });
    });
  });

  describe("A VAULT'S FIRST SECRET RUN IS WRITTEN DOWN AS CARRIED OUT ONLY ONCE THE CHAIN SHOWS ITS SECRET SET", () => {
    const V = 'ab'.repeat(32) as Hex;
    const S = 'prp_secretRunAAA';
    const run = secretRunOf(
      { vault: vaultPure, account: pureCircuits },
      {
        vault: V,
        secret: `${'5e'.repeat(31)}00`,
        readers: [recordsKeypairFrom(new Uint8Array(32).fill(1)).publicKey]
      }
    );
    const window = secretRunWindowFrom(1_800_000_000n);
    /* The run's public parts, as the call that set its secret discloses them. */
    const parts = {
      root: run.root,
      opensAt: String(window.opensAt),
      closesAt: String(window.closesAt),
      salt: run.salt,
      nonce: run.nonce,
      copiesRoot: run.copiesRoot,
      count: String(run.count)
    };
    const made = firstSecretRunCarriedOf({ vault: vaultPure, account: pureCircuits }, V, parts);
    const raisedAt = '2026-10-20T18:03:50.963Z';
    const secretRun = (over: Partial<SealedProposal> = {}) =>
      proposal({ id: S, chainId: made.proposal, digest: made.payload, raisedAt, ...over });
    const carried = (who: string, body: Record<string, unknown> = { vault: V, run: parts }, id = S) =>
      post(who, `/api/accounts/${CO}/proposals/${id}/carried`, body);

    it('writes it down once the chain no longer holds the run open and the vault holds the very secret the run sets with every sealed copy written, sending nothing', async () => {
      await keptNow.proposal(secretRun());
      open.set(made.proposal, 1);
      secrets.set(V, run.commitment);
      /* RED WHEN: a run the chain still holds open is written down as carried out on the device's word. */
      const stillOpen = await carried('ada');
      expect(stillOpen).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(bodyField(stillOpen.body, 'error')).toMatch(/still shows this secret run open/u);
      open.delete(made.proposal);
      secrets.delete(V);
      /* RED WHEN: a run closed on the chain is written down as carried out while the vault holds no secret: closed unpaid, never set. */
      const notSet = await carried('ada');
      expect(notSet.status).toBe(409);
      expect(bodyField(notSet.body, 'error')).toMatch(/does not show this vault's secret set yet/u);
      expect(bodyField(notSet.body, 'error')).toMatch(/The vault is not affected/u);
      /* RED WHEN: a vault holding a secret is taken as holding this run's, so another run's secret closes this one. */
      secrets.set(V, '77'.repeat(32));
      expect(bodyField((await carried('ada')).body, 'error')).toMatch(/not the one this run sets/u);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(S)))!.status).toBe('open');
      secrets.set(V, run.commitment);
      /* RED WHEN: a run whose secret is set is written down as carried out while a sealed copy is still owed and the vault takes nothing. */
      const notStarted = await carried('ada');
      expect(notStarted.status).toBe(409);
      expect(bodyField(notStarted.body, 'error')).toMatch(/not every signer's sealed copy of it written/u);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(S)))!.status).toBe('open');
      started.add(V);
      chain.unreadable = true;
      /* RED WHEN: a chain that did not answer is read as one that shows the secret set. */
      expect((await carried('ada')).status).toBe(503);
      chain.unreadable = false;
      /* RED WHEN: the first secret run, carried out on the chain, stays open on every screen. */
      expect((await carried('ada')).body).toMatchObject({ status: 'executed' });
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(S)))!.status).toBe('executed');
      expect(sent).toEqual([]);
    });

    it("writes down a run that replaced the vault's secret from its parts with the commitment it replaced, a value the chain disclosed", async () => {
      const held = '9c'.repeat(32);
      const next = secretRunOf(
        { vault: vaultPure, account: pureCircuits },
        {
          vault: V,
          secret: `${'6e'.repeat(31)}00`,
          readers: [recordsKeypairFrom(new Uint8Array(32).fill(1)).publicKey],
          previous: held
        }
      );
      const nextParts = {
        root: next.root,
        opensAt: String(window.opensAt),
        closesAt: String(window.closesAt),
        salt: next.salt,
        nonce: next.nonce,
        copiesRoot: next.copiesRoot,
        count: String(next.count),
        previous: held
      };
      const nextMade = firstSecretRunCarriedOf({ vault: vaultPure, account: pureCircuits }, V, nextParts);
      await keptNow.proposal(
        proposal({ id: 'prp_secretRunNXT', chainId: nextMade.proposal, digest: nextMade.payload, raisedAt })
      );
      secrets.set(V, next.commitment);
      started.add(V);
      /* RED WHEN: the parts are made again over zero whatever they replaced, so a replacement's root never matches and it stays open. */
      expect(
        (await carried('ada', { vault: V, run: { ...nextParts, previous: undefined } }, 'prp_secretRunNXT')).status
      ).toBe(409);
      expect((await carried('ada', { vault: V, run: nextParts }, 'prp_secretRunNXT')).body).toMatchObject({
        status: 'executed'
      });
      /* RED WHEN: a field the parts do not name is taken: `previous` is a 64-hex commitment or nothing. */
      expect(
        (await carried('ada', { vault: V, run: { ...nextParts, previous: 'zz' } }, 'prp_secretRunNXT')).status
      ).toBe(400);
    });

    it("refuses parts that are not this proposal's run, a run of another vault, one withdrawn, and one the chain never showed raised", async () => {
      secrets.set(V, run.commitment);
      await keptNow.proposal(secretRun());
      /* RED WHEN: the device's parts are taken for the run whatever window they name, so a record is closed under another run. */
      expect(
        bodyField(
          (await carried('ada', { vault: V, run: { ...parts, closesAt: String(window.closesAt + 1n) } })).body,
          'error'
        )
      ).toMatch(/not the secret run of that vault/u);
      /* RED WHEN: a run is written down for a vault it is not the run of. */
      secrets.set('cd'.repeat(32), run.commitment);
      expect((await carried('ada', { vault: 'cd'.repeat(32), run: parts })).status).toBe(409);
      /* RED WHEN: a proposal with no run named is taken for an adoption and refused for that, or parts that are not parts are taken. */
      expect((await carried('ada', { vault: V, run: { ...parts, count: 'two' } })).status).toBe(400);
      await keptNow.proposal(secretRun({ status: 'cancelled' }));
      /* RED WHEN: a proposal withdrawn is written down again as carried out. */
      expect((await carried('ada')).status).toBe(409);
      await keptNow.proposal(secretRun({ raisedAt: undefined }));
      /* RED WHEN: a proposal the chain never showed raised is written down as carried out. */
      expect((await carried('ada')).status).toBe(409);
      /* RED WHEN: a member who holds no seat writes a first secret run down as carried out. */
      await keptNow.proposal(secretRun());
      expect((await carried('cy')).status).toBe(403);
      expect((await keptNow.at(CO).read((reads) => reads.getProposal(S)))!.status).toBe('open');
    });
  });

  it('A RETIREMENT SIGNATURE IS KEPT BESIDE ITS PROPOSAL AS THE SEAT HANDED IT IN, WITH ITS APPROVAL OR SIGNED AGAIN, AND SERVED UNJUDGED', async () => {
    open.set(CHAIN, 0);
    const adas = { signedFor: 4, publicKey: FILER.ada, signature: 'a1'.repeat(64) };
    expect(
      (await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN), retirement: adas }))
        .status
    ).toBe(200);
    /* RED WHEN: a retirement signature an approval carries is not kept beside its proposal. */
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.retirementSignatures).toEqual([adas]);
    const bos = { signedFor: 5, publicKey: FILER.bo, signature: 'b1'.repeat(64) };
    expect((await post('bo', `/api/accounts/${CO}/proposals/${P}/retirement`, { signature: bos })).status).toBe(200);
    /* RED WHEN: one seat's signature for a version replaces another's, or a second for the same version is kept beside the first. */
    const adasAgain = { ...adas, signature: 'a2'.repeat(64) };
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/retirement`, { signature: adasAgain })).status).toBe(
      200
    );
    const adasFor6 = { ...adas, signedFor: 6, signature: 'a3'.repeat(64) };
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/retirement`, { signature: adasFor6 })).status).toBe(
      200
    );
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.retirementSignatures).toEqual([
      bos,
      adasAgain,
      adasFor6
    ]);
    expect(sent.map((x) => x.circuit)).toEqual(['approve']);
    /* RED WHEN: a seat hands in a signature under another seat's key, with an approval or alone. */
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/retirement`, {
          signature: { ...bos, signature: 'c1'.repeat(64) }
        })
      ).status
    ).toBe(422);
    expect(
      (await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN), retirement: bos }))
        .status
    ).toBe(422);
    expect(sent).toHaveLength(1);
    expect(
      (await post('ada', `/api/accounts/${CO}/proposals/${P}/retirement`, { signature: { ...adas, signature: 'zz' } }))
        .status
    ).toBe(400);
    /* RED WHEN: one seat handing in signature after signature crowds another seat's out, or is kept without end. */
    for (let v = 10; v < 20; v += 1) {
      expect(
        (
          await post('bo', `/api/accounts/${CO}/proposals/${P}/retirement`, {
            signature: { ...bos, signedFor: v, signature: 'b2'.repeat(64) }
          })
        ).status
      ).toBe(200);
    }
    const kept = (await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.retirementSignatures!;
    expect(kept.filter((x) => x.publicKey === FILER.bo).map((x) => x.signedFor)).toEqual([16, 17, 18, 19]);
    expect(kept.filter((x) => x.publicKey === FILER.ada)).toEqual([adasAgain, adasFor6]);
    /* RED WHEN: an approval's signature is kept only after the approval was relayed, so a refused keep follows a counted approval. */
    chain.refuseAtTheDoor = 'the chain refused it. Nothing was sent.';
    const adasFor7 = { ...adas, signedFor: 7, signature: 'a4'.repeat(64) };
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, {
          tx: tx('approve', CHAIN),
          retirement: adasFor7
        })
      ).status
    ).toBe(422);
    expect(
      (await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.retirementSignatures!.some((x) => x.signedFor === 7)
    ).toBe(true);
    chain.refuseAtTheDoor = null;
    /* RED WHEN: a withdrawn proposal still takes retirement signatures. */
    await keptNow.proposal(proposal({ status: 'cancelled' }));
    expect((await post('ada', `/api/accounts/${CO}/proposals/${P}/retirement`, { signature: adas })).status).toBe(422);
  });

  it("A VAULT'S SPENDING POLICY AND THE APPROVALS A POLICY CHANGE NEEDS ARE CARRIED OUT BY THE SAME ROUTE, AS THEIR OWN CIRCUITS", async () => {
    for (const circuit of ['setPolicy', 'setPolicyBar']) {
      sent.length = 0;
      await keptNow.proposal(proposal());
      /* Not on the chain: nothing to carry out, and nothing is sent. */
      expect(
        (await post('ada', `/api/accounts/${CO}/proposals/${P}/carry`, { tx: tx(circuit, CHAIN), circuit })).status,
        circuit
      ).toBe(422);
      expect(sent, circuit).toEqual([]);
      open.set(CHAIN, 2);
      const r = await post('bo', `/api/accounts/${CO}/proposals/${P}/carry`, { tx: tx(circuit, CHAIN), circuit });
      /* RED WHEN the route refuses a policy or its bar, or relays it as another circuit - a policy approved on devices is never set. */
      expect(r.status, circuit).toBe(200);
      expect(sent, circuit).toEqual([{ accountId: CO, circuit, proposal: CHAIN }]);
      /* RED WHEN a policy carried out is not written down as carried out once the chain closed it. */
      expect(r.body, circuit).toMatchObject({ status: 'executed' });
    }
  });

  it("A SIGNER'S REMOVAL IS CARRIED OUT BY THE SAME ROUTE, AS THE ONE REMOVAL CIRCUIT THE ACCOUNT HAS", async () => {
    await keptNow.proposal(proposal());
    open.set(CHAIN, 2);
    /* RED WHEN the route still takes a removal by a circuit the account no longer has. */
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/carry`, {
          tx: tx('amendSigner', CHAIN),
          circuit: 'amendSigner'
        })
      ).status
    ).toBe(400);
    expect(sent).toEqual([]);
    const r = await post('bo', `/api/accounts/${CO}/proposals/${P}/carry`, {
      tx: tx('removeSignerAndSetThreshold', CHAIN),
      circuit: 'removeSignerAndSetThreshold'
    });
    /* RED WHEN the route refuses a removal, or relays it as another circuit: a removal approved on devices is never carried out. */
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'removeSignerAndSetThreshold', proposal: CHAIN }]);
    expect(r.body).toMatchObject({ status: 'executed' });
  });

  it('AN APPROVED RUN CHARGED TO ITS PERIOD IS RELAYED AS clearRun, AND ITS PROPOSAL, STILL OPEN TO BE PAID, IS NOT WRITTEN DOWN AS CARRIED OUT', async () => {
    /* Not on the chain: nothing to charge. RED WHEN the route stops asking whether the chain holds it. */
    const notHeld = await post('ada', `/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN) });
    expect(notHeld.status).toBe(422);
    expect(notHeld.body).toMatchObject({ nothingWasSent: true });
    expect(sent).toEqual([]);
    open.set(CHAIN, 2);
    const r = await post('bo', `/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN) });
    /* RED WHEN the route relays it as any other call than clearRun. */
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'clearRun', proposal: CHAIN }]);
    /* RED WHEN a proposal the chain still holds open after the charge is written down as carried out, as /carry would. */
    expect(r.body).toMatchObject({ id: P, status: 'open', approvalCount: 2 });
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.status).toBe('open');
    /* RED WHEN the route takes a circuit from the body: it relays clearRun and nothing else. */
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/charge`, {
          tx: tx('clearRun', CHAIN),
          circuit: 'setThreshold'
        })
      ).status
    ).toBe(400);
    /* RED WHEN a withdrawn, carried-out or stopped proposal is charged: its plain status is read before anything is sent. */
    for (const status of ['cancelled', 'executed', 'blocked'] as const) {
      await keptNow.proposal(proposal({ status }));
      expect(
        (await post('ada', `/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN) })).status,
        status
      ).toBe(422);
    }
    expect(sent).toHaveLength(1);
  });
});

describe("A PROPOSAL A SEAT'S DEVICE WROTE DOWN IS FILED ONLY AS THAT SEAT SIGNED IT", () => {
  /* A change to the company is raised for no vault: its identity on the chain is made with the reserved one. */
  const SALT = '0a'.repeat(32);
  const VAULT = 'c5'.repeat(32);
  const filing = (id: string, digest = '33'.repeat(32), keyEpoch = 0, vault?: string): ProposalFiling => ({
    id,
    digest: digest as Hex,
    chainId: MidnightCommitments.proposalId(digest as Hex, SALT as Hex, vault as Hex | undefined),
    keyEpoch,
    createdAt: '2026-10-07T00:00:00.000Z',
    sealed: { iv: 'aa', tag: 'bb', body: 'cc' }
  });

  it("FILED, AND ITS RAISE SENT, WHEN SIGNED BY THE SIGNED-IN PERSON'S OWN DIRECTORY KEY", async () => {
    const f = signProposalFiling(CO, filing('prp_filedByAdaAA'), ADA.signingSecret as Hex);
    const r = await post('ada', `/api/accounts/${CO}/proposals`, {
      proposal: f,
      tx: tx('propose', f.chainId),
      version: DEVICE_RAISE_VERSION,
      salt: SALT
    });
    expect(r.status).toBe(200);
    expect(sent.map((x) => x.circuit)).toEqual(['propose']);
    /* RED WHEN the filer's signature is not kept with the proposal, for every device to check. The count is the chain's: the raise counted Ada. */
    expect(await keptNow.at(CO).read((reads) => reads.getProposal('prp_filedByAdaAA'))).toMatchObject({
      accountId: CO,
      status: 'open',
      approvalCount: 1,
      filedBy: f.filedBy
    });
  });

  it("REFUSED WHEN SIGNED BY ANOTHER SEAT'S KEY, CHANGED AFTER SIGNING, OR BESIDE AN OPEN ONE FOR THE SAME CHANGE, AND FILED AT ANY KEY EPOCH", async () => {
    const send = (who: string, p: unknown) => post(who, `/api/accounts/${CO}/proposals`, { proposal: p, salt: SALT });
    /* RED WHEN the filer's key is not held to the signed-in person's seat. */
    expect(
      bodyField(
        (await send('ada', signProposalFiling(CO, filing('prp_notYoursAAAA'), BO.signingSecret as Hex))).body,
        'error'
      )
    ).toMatch(/not your seat/u);
    /* RED WHEN the signature is not checked over the whole filing. */
    const tampered = {
      ...signProposalFiling(CO, filing('prp_tamperedAAAA'), ADA.signingSecret as Hex),
      digest: '55'.repeat(32)
    };
    expect(bodyField((await send('ada', tampered)).body, 'error')).toMatch(/signature does not cover/u);
    /*
     * The service judges no change of the company's key, so its own count of the key epoch refuses nothing.
     * RED WHEN a filing is refused for the key epoch it names.
     */
    const atAnotherEpoch = await send(
      'ada',
      signProposalFiling(CO, filing('prp_oldEpochAAAA', '66'.repeat(32), 1), ADA.signingSecret as Hex)
    );
    expect(atAnotherEpoch.status).toBe(200);
    expect(await keptNow.at(CO).read((reads) => reads.getProposal('prp_oldEpochAAAA'))).toMatchObject({
      keyEpoch: 1,
      status: 'open'
    });
    /* RED WHEN a second open proposal for the same change is filed beside the first. */
    expect(
      bodyField(
        (
          await send(
            'ada',
            signProposalFiling(CO, filing('prp_besideAAAAAA', '11'.repeat(32)), ADA.signingSecret as Hex)
          )
        ).body,
        'error'
      )
    ).toMatch(/already holds proposal prp_relayedAAAAA open/u);
    /* RED WHEN a member with no seat may write one down. */
    expect(
      (await send('cy', signProposalFiling(CO, filing('prp_noSeatAAAAAA'), ADA.signingSecret as Hex))).status
    ).toBe(422);
    for (const id of ['prp_notYoursAAAA', 'prp_tamperedAAAA', 'prp_besideAAAAAA', 'prp_noSeatAAAAAA'])
      expect(await keptNow.at(CO).read((reads) => reads.getProposal(id))).toBeNull();
    expect(sent).toEqual([]);
  });

  it('A PROPOSAL THAT COMMITS TO WHAT IT PAYS IS NOT FILED WITHOUT THE RUN IT RAISES, ONE WHOSE IDENTITY ITS PARTS DO NOT MAKE IS NOT FILED, AND A BODY NAMING WHAT IT PAYS IS NOT TAKEN', async () => {
    const send = (p: unknown, more: Record<string, unknown> = {}) =>
      post('ada', `/api/accounts/${CO}/proposals`, {
        proposal: p,
        salt: SALT,
        tx: tx('propose', '44'.repeat(32)),
        version: DEVICE_RAISE_VERSION,
        ...more
      });
    /* RED WHEN a proposal whose identity names a vault is written down with no vault beside it to hold that identity to. */
    const forAVault = await send(
      signProposalFiling(CO, filing('prp_forAVaultAAA', '77'.repeat(32), 0, VAULT), ADA.signingSecret as Hex)
    );
    expect(forAVault.status).toBe(422);
    expect(bodyField(forAVault.body, 'error')).toMatch(
      /identity on the chain is not the one its parts, its salt and the vault it is written down for make/u
    );
    /* RED WHEN a filing committing to payments is written down with no run. */
    const paying = await send(
      signProposalFiling(
        CO,
        { ...filing('prp_payingAAAAAA', '78'.repeat(32)), pays: '99'.repeat(32) as Hex },
        ADA.signingSecret as Hex
      )
    );
    expect(bodyField(paying.body, 'error')).toMatch(/only with the run it raises/u);
    /* RED WHEN the salt the identity is held to is not the one it was made with. */
    const otherSalt = await send(
      signProposalFiling(CO, filing('prp_otherSaltAAA', '79'.repeat(32)), ADA.signingSecret as Hex),
      { salt: '0b'.repeat(32) }
    );
    expect(bodyField(otherSalt.body, 'error')).toMatch(/identity on the chain is not the one its parts, its salt/u);
    /* RED WHEN: a body that names what it pays - an amount and a currency in the clear - is taken by the service at all. */
    const declaring = await send(
      signProposalFiling(CO, filing('prp_declaringAAA', '7a'.repeat(32)), ADA.signingSecret as Hex),
      {
        pays: {
          vault: VAULT,
          asset: '11'.repeat(32),
          payments: [{ kind: 'shielded', token: '11'.repeat(32), amount: '5' }]
        }
      }
    );
    expect(declaring.status).toBe(400);
    expect(bodyField(declaring.body, 'error')).toMatch(/does not carry a proposal to write down/u);
    for (const id of ['prp_forAVaultAAA', 'prp_payingAAAAAA', 'prp_otherSaltAAA', 'prp_declaringAAA'])
      expect(await keptNow.at(CO).read((reads) => reads.getProposal(id))).toBeNull();
    expect(sent).toEqual([]);
  });

  it('A RUN NAMED FOR A VAULT THAT PAYS NOBODY IS WRITTEN DOWN ONLY WHEN ITS IDENTITY NAMES THAT VAULT', async () => {
    const send = (p: unknown, more: Record<string, unknown>) =>
      post('ada', `/api/accounts/${CO}/proposals`, { proposal: p, salt: SALT, ...more });
    const raised = (id: string, digest: string) =>
      signProposalFiling(CO, filing(id, digest, 0, VAULT), ADA.signingSecret as Hex);
    /* RED WHEN: a new vault's first secret run, named for its vault and paying nobody, cannot be written down and raised. */
    const first = raised('prp_firstSecretA', '7b'.repeat(32));
    const ok = await send(first, { vault: VAULT, tx: tx('propose', first.chainId), version: DEVICE_RAISE_VERSION });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'propose', proposal: first.chainId }]);
    expect(await keptNow.at(CO).read((reads) => reads.getProposal('prp_firstSecretA'))).toMatchObject({
      chainId: first.chainId,
      status: 'open',
      filedBy: first.filedBy
    });
    sent.length = 0;
    /* RED WHEN: the vault beside the filing is not held to the identity the filing signs. */
    const other = await send(raised('prp_otherVaultAA', '7c'.repeat(32)), {
      vault: 'c6'.repeat(32),
      tx: tx('propose', '44'.repeat(32)),
      version: DEVICE_RAISE_VERSION
    });
    expect(other.status).toBe(422);
    expect(bodyField(other.body, 'error')).toMatch(
      /identity on the chain is not the one its parts, its salt and the vault it is written down for make/u
    );
    /* RED WHEN: a vault named beside the filing lets one that says what it pays, or comes with a run, past the payroll rule. */
    const paying = await send(
      signProposalFiling(
        CO,
        { ...filing('prp_payingVaultA', '7d'.repeat(32), 0, VAULT), pays: '99'.repeat(32) as Hex },
        ADA.signingSecret as Hex
      ),
      { vault: VAULT }
    );
    expect(paying.status).toBe(422);
    const withARun = await send(raised('prp_withARunAAAA', '7e'.repeat(32)), { vault: VAULT, run: {} });
    expect(withARun.status).toBe(422);
    expect(bodyField(withARun.body, 'error')).toMatch(/its vault is sealed in its records, never named beside it/u);
    for (const id of ['prp_otherVaultAA', 'prp_payingVaultA', 'prp_withARunAAAA'])
      expect(await keptNow.at(CO).read((reads) => reads.getProposal(id))).toBeNull();
    expect(sent).toEqual([]);
  });

  it('A ONE-OFF PAYMENT IS WRITTEN DOWN AND ITS RAISE SENT WITH ITS VAULT AND NO RUN, AND THE SERVICE KEEPS NOTHING OF WHAT IT PAYS', async () => {
    const sealed = sealTransferProposal({
      accountId: CO,
      viewingKey: '5c'.repeat(32) as Hex,
      vault: VAULT as Hex,
      summary: 'One-off payment from a vault',
      oneOff: { id: `one_${'ab'.repeat(16)}`, version: 1 },
      change: { asset: '11'.repeat(32), amount: 31_415_926n, batchDigest: batchDigestOf([]), salt: SALT as Hex },
      proposedBy: ADA.seat
    });
    const oneOff = signProposalFiling(
      CO,
      { ...filing('prp_oneOffAAAAAA', '7f'.repeat(32), 0, VAULT), sealed },
      ADA.signingSecret as Hex
    );
    const body = {
      proposal: oneOff,
      salt: SALT,
      vault: VAULT,
      tx: tx('propose', oneOff.chainId),
      version: DEVICE_RAISE_VERSION
    };
    /* RED WHEN: a one-off payment, a run of one payee raised for its vault with no run record and no payments named, cannot be written down and raised. */
    const ok = await post('ada', `/api/accounts/${CO}/proposals`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'propose', proposal: oneOff.chainId }]);
    const kept = (await keptNow.at(CO).read((reads) => reads.getProposal('prp_oneOffAAAAAA')))!;
    expect(kept).toMatchObject({ chainId: oneOff.chainId, status: 'open', filedBy: oneOff.filedBy });
    /* RED WHEN: the service keeps, or is sent, anything about what the one-off pays in the clear. */
    expect(kept.pays).toBeUndefined();
    expect(JSON.stringify([body, kept]).includes('31415926')).toBe(false);
    sent.length = 0;
  });
});

describe('A RELAY IS PAID FOR THE SEAT WHOSE FILING KEY THE DEVICE SENDS, AMONG EVERY ENTRY ITS PERSON FILED', () => {
  /* Ada is seated a second time, and enters that seat under a new filing key. */
  const AGAIN = seatOf('ada', 11);
  const againKey = signingPublicKeyOf(AGAIN.signingSecret as Hex);
  /** The chain holding `seats` of Acme's, as the service reads it. */
  const holding = (seats: readonly string[]) => {
    const now = chains.get(CO)!;
    chains.set(CO, { ...now, seats: { ...now.seats, seats: [...seats] } });
  };
  beforeAll(async () => {
    holding([ADA.seat, BO.seat, AGAIN.seat]);
    const version = (await keptNow.at(CO).read((reads) => reads.directoryFilingsOf())).length + 1;
    const r = await sendAs('ada')(`/api/accounts/${CO}/directory/${version}`, {
      method: 'POST',
      body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry: AGAIN.entry } })
    });
    expect(r.status).toBe(201);
  });

  it('a person with two entries under two filing keys acts under the seat whose key their device sends', async () => {
    open.set(CHAIN, 0);
    /* The chain no longer holds Ada's first seat, and holds her second. */
    holding([BO.seat, AGAIN.seat]);
    /* RED WHEN the relay takes the person's first entry whatever key the device sends: its seat is not held, and nothing is relayed. */
    expect(
      (await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN), filer: againKey }))
        .status
    ).toBe(200);
    /* And under the first entry's key, its seat not held, nothing is relayed. */
    expect(
      (
        await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, {
          tx: tx('approve', CHAIN),
          filer: ADA.statement.signingKey
        })
      ).status
    ).toBe(422);
    const SALT = '0a'.repeat(32);
    const digest = '3c'.repeat(32) as Hex;
    const f = signProposalFiling(
      CO,
      {
        id: 'prp_secondKeyAAA',
        digest,
        chainId: MidnightCommitments.proposalId(digest, SALT as Hex, undefined),
        keyEpoch: 0,
        createdAt: '2026-10-07T00:00:00.000Z',
        sealed: { iv: 'aa', tag: 'bb', body: 'cc' }
      },
      AGAIN.signingSecret as Hex
    );
    /* RED WHEN a proposal signed under the person's second filing key is refused as not their seat's. */
    const r = await post('ada', `/api/accounts/${CO}/proposals`, {
      proposal: f,
      tx: tx('propose', f.chainId),
      version: DEVICE_RAISE_VERSION,
      salt: SALT
    });
    expect(r.status).toBe(200);
    holding([ADA.seat, BO.seat, AGAIN.seat]);
  });

  it('a relay that carries no filing key is refused at its shape, and nothing is sent', async () => {
    open.set(CHAIN, 2);
    for (const [path, body] of [
      [`/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN) }],
      [`/api/accounts/${CO}/proposals/${P}/cancel`, { tx: tx('cancel', CHAIN) }],
      [`/api/accounts/${CO}/proposals/${P}/send`, { tx: tx('propose', CHAIN), version: DEVICE_RAISE_VERSION }],
      [`/api/accounts/${CO}/proposals/${P}/carry`, { tx: tx('setThreshold', CHAIN), circuit: 'setThreshold' }],
      [`/api/accounts/${CO}/proposals/${P}/charge`, { tx: tx('clearRun', CHAIN) }]
    ] as const) {
      /* RED WHEN a relay is paid for with no filing key, so its seat is found by person alone. */
      const r = await post('ada', path, { ...body, filer: undefined });
      expect(r.status, path).toBe(400);
      expect(bodyField(r.body, 'nothingWasSent'), path).toBe(true);
    }
    expect(sent).toEqual([]);
  });

  it("a filing key that is not one of that person's entries is refused, and nothing is sent", async () => {
    open.set(CHAIN, 0);
    /* RED WHEN the relay pays for a person under another person's filing key, or under a key no entry names. */
    for (const filer of [BO.statement.signingKey, 'cc'.repeat(32)]) {
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/approve`, { tx: tx('approve', CHAIN), filer });
      expect(r.status, filer).toBe(422);
      expect(bodyField(r.body, 'error'), filer).toMatch(/you hold no seat on this company/u);
    }
    expect(sent).toEqual([]);
  });
});

describe('THE SEAT AN INVITATION BY ADDRESS OFFERED IS TAKEN THROUGH THE SAME RELAY, BY ITS INVITEE, WITH NO SEAT AND NO MEMBERSHIP', () => {
  const ACCEPTANCE = '7a'.repeat(32);
  const anInvitation = async (id: string, over: Partial<Invite> = {}) => {
    await keptNow.invite({
      token: id,
      accountId: CO,
      kind: 'signer',
      createdAt: '2026-10-27T00:00:00.000Z',
      acceptanceHash: acceptanceHashOf(ACCEPTANCE as Hex),
      ...over
    });
    return id;
  };

  it("the invitee's own seatInvited is relayed for whoever holds the acceptance, signed in and seated nowhere", async () => {
    const id = await anInvitation('ab'.repeat(32));
    const r = await post('zed', `/api/invites/${id}/seat`, { acceptance: ACCEPTANCE, tx: tx('seatInvited', CHAIN) });
    /* RED WHEN: the invitee, who holds no seat and is no member, cannot take the seat their invitation offered. */
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ accountId: CO, circuit: 'seatInvited', proposal: CHAIN }]);
  });

  it('RED WHEN: anything but seatInvited is relayed through it', async () => {
    const id = await anInvitation('ac'.repeat(32));
    const r = await post('zed', `/api/invites/${id}/seat`, { acceptance: ACCEPTANCE, tx: tx('setThreshold', CHAIN) });
    expect(r.status).toBe(422);
    expect(sent).toEqual([]);
  });

  it("RED WHEN: it is relayed without the invitation's acceptance, for an invitation that offers no seat, or for one taken back", async () => {
    const id = await anInvitation('ad'.repeat(32));
    expect(
      (await post('zed', `/api/invites/${id}/seat`, { acceptance: '00'.repeat(32), tx: tx('seatInvited', CHAIN) }))
        .status
    ).toBe(422);
    const pay = await anInvitation('ae'.repeat(32), { kind: 'employee' });
    expect(
      (await post('zed', `/api/invites/${pay}/seat`, { acceptance: ACCEPTANCE, tx: tx('seatInvited', CHAIN) })).status
    ).toBe(422);
    const back = await anInvitation('af'.repeat(32), { revokedAt: '2026-10-27T01:00:00.000Z' });
    expect(
      (await post('zed', `/api/invites/${back}/seat`, { acceptance: ACCEPTANCE, tx: tx('seatInvited', CHAIN) })).status
    ).toBe(422);
    expect(sent).toEqual([]);
  });

  it("an invitation taken back between its read and its seat's claim is refused in the claim's transaction, and nothing is sent", async () => {
    const back = await anInvitation('b0'.repeat(32), { revokedAt: '2026-10-27T01:00:00.000Z' });
    const opened = (await store().openInvitation(back))!;
    const { revokedAt: _takenBack, ...notYetTakenBack } = opened.invite;
    const readBefore = vi
      .spyOn(store(), 'openInvitation')
      .mockResolvedValueOnce({ ...opened, invite: notYetTakenBack });
    try {
      /* RED WHEN: the seat's claim is taken on the invitation as read before it, so a taking back meanwhile is not seen. */
      const r = await post('zed', `/api/invites/${back}/seat`, {
        acceptance: ACCEPTANCE,
        tx: tx('seatInvited', CHAIN)
      });
      expect(r.status).toBe(422);
      expect(bodyField(r.body, 'error')).toMatch(/taken back/u);
    } finally {
      readBefore.mockRestore();
    }
    expect(sent).toEqual([]);
  });

  it('RED WHEN: carrying out any other change no longer needs a seat that may act', async () => {
    open.set(CHAIN, 2);
    const r = await post('cy', `/api/accounts/${CO}/proposals/${P}/carry`, {
      circuit: 'setThreshold',
      tx: tx('setThreshold', CHAIN)
    });
    expect(r.status).not.toBe(200);
    expect(sent).toEqual([]);
  });
});
