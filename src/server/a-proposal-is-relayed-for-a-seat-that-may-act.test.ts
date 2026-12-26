// A proposal, its withdrawal and its close are written down with no key, only for a seat that may act,
// over real HTTP and a stand-in chain: Ada holds a seat, Bo an approver's, Eve another company's, Cy no seat.
import { pureCircuits } from 'vaults-contracts/account';
import { pureCircuits as vaultPure } from 'vaults-contracts/vault';
import type { Hex } from 'vaults-core/core/crypto.js';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import {
  batchDigestOf,
  type ProposalFiling,
  raiseByOf,
  sealTransferProposal,
  type SignedProposalFiling,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { proposalEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { secretRunWindowFrom } from 'vaults-core/midnight/secret-run-window.js';
import { adoptionRoundOf, firstSecretRunCarriedOf, secretRunOf } from 'vaults-core/midnight/vault-start.js';
import { aSeat } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ADA, BO, chains, CO, keptNow, OTHER, seatOf, sendAs } from './a-company-of-two-seats.test-support.js';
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
  started
} from './a-proposal-relayed-on-a-stand-in-chain.test-support.js';

/* The last moment a raise of the record every case starts with may land: its governance deadline, by the chain's time. */
const RAISE_BY_MS = Number(raiseByOf(proposal().createdAt, 'governance')) * 1000;
const RAISE_BY = new Date(RAISE_BY_MS).toISOString();

describe('A PROPOSAL IS WRITTEN DOWN AND CLOSED WITH NO KEY, FOR A SEAT THAT MAY ACT', () => {
  it("AN APPROVAL A SEAT'S WALLET SENT IS WRITTEN DOWN AS THE CHAIN COUNTS IT, AND NOTHING IS SENT", async () => {
    open.set(CHAIN, 1);
    const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/standing`, {});
    /* RED WHEN the count is not read off the chain, or the proposal is not marked seen. */
    expect(r.body).toMatchObject({ id: P, chainId: CHAIN, approvalCount: 1, status: 'open' });
    expect(typeof bodyField(r.body, 'raisedAt')).toBe('string');
    expect((await keptNow.at(CO).read((reads) => reads.getProposal(P)))!.approvalCount).toBe(1);
  });

  it('NO ROUTE SENDS A RAISE, AN APPROVAL, A CARRYING OUT, A CHARGE OR AN INVITED SEAT', async () => {
    open.set(CHAIN, 2);
    for (const path of [
      ...['send', 'approve', 'carry', 'charge'].map((r) => `/api/accounts/${CO}/proposals/${P}/${r}`),
      `/api/invites/${'ab'.repeat(32)}/seat`
    ]) {
      /* RED WHEN: a route that sends one of a signer's own calls is served again. */
      expect((await post('ada', path, { tx: 'AAAA' })).status, path).toBe(404);
    }
  });

  it('NO ROUTE TAKES A KEY: A BODY THAT CARRIES ONE IS REFUSED, AND NOTHING IS SENT', async () => {
    open.set(CHAIN, 0);
    const key = 'ab'.repeat(32);
    /* RED WHEN a route's schema stops being strict, so a viewing key or a signing secret is carried past it. */
    for (const carried of [{ viewingKey: key }, { signingSecret: key }]) {
      for (const [path, body] of [
        [`/api/accounts/${CO}/proposals/${P}/standing`, carried],
        [`/api/accounts/${CO}/proposals/${P}/cancel`, carried]
      ] as const) {
        const r = await post('ada', path, body);
        expect(r.status, path).toBe(400);
        expect(bodyField(r.body, 'nothingWasSent'), path).toBe(true);
      }
    }
  });

  it("ONLY A MEMBER OF THE PROPOSAL'S COMPANY REACHES ANY OF ITS ROUTES, AND ONLY ITS SEATS ARE RELAYED FOR", async () => {
    open.set(CHAIN, 0);
    const calls = [
      [`/api/accounts/${CO}/proposals/${P}/standing`, {}],
      [`/api/accounts/${CO}/proposals/${P}/cancel`, {}]
    ] as const;
    const gatedOnly = ['carried', 'closed'].map((r) => [`/api/accounts/${CO}/proposals/${P}/${r}`, {}] as const);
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
    /* And the other way: another company's member cannot reach Ada's company's proposal list to write one down. */
    expect((await post('eve', `/api/accounts/${CO}/proposals`, { proposal: {} })).status).toBe(404);
    expect((await post('ada', `/api/accounts/${OTHER}/proposals`, { proposal: {} })).status).toBe(404);
  });

  it("A PROPOSAL SENT AND NEVER SEEN IS WITHDRAWN WITH NO CALL ONLY ONCE THE CHAIN'S OWN TIME IS PAST ITS DEADLINE AND THE CHAIN NEVER HELD IT", async () => {
    /* A raise of the proposal lands only in a block before the deadline its governance life gives it. */
    const DEADLINE = RAISE_BY_MS;
    await keptNow.proposal(proposal());
    const cancel = (body: object = {}) => post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, body);

    /* Inside the deadline it may still land. RED WHEN it is closed here, or the refusal does not say until when. */
    chain.chainTime = DEADLINE - 1_000;
    let r = await cancel();
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'error')).toContain(`may still arrive until ${RAISE_BY}, by the chain's time`);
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
  });

  it('A RECORD THE CHAIN DOES NOT HOLD AND NO RAISE WAS RELAYED FOR IS WITHDRAWN ONLY BY ITS WRITER, ONLY ONCE NO RAISE OF IT CAN LAND, AND ONE STOPPED BY POLICY IS READ ON THE CHAIN', async () => {
    /* A signer's wallet may send its raise straight to the chain, leaving nothing here; it lands only before its deadline. */
    const DEADLINE = RAISE_BY_MS;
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
    expect(bodyField(r.body, 'error')).toContain(
      `a raise of it may still arrive until ${RAISE_BY}, by the chain's time`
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
  });

  it('A WITHDRAWAL OF A PROPOSAL CARRIED OUT WHILE THE CHAIN WAS READ IS REFUSED IN ITS OWN WRITE, AND IS SAID AS NOTHING SENT', async () => {
    chain.chainTime = RAISE_BY_MS;
    const status = ledger.status;
    const carriedMeanwhile = vi.spyOn(ledger, 'status').mockImplementationOnce(async () => {
      await keptNow.proposal(proposal({ status: 'executed' }));
      return status();
    });
    try {
      /* RED WHEN: the record is closed on the status read before the chain was asked, or the refusal reads as perhaps sent. */
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, {});
      expect(r).toMatchObject({ status: 422, body: { nothingWasSent: true } });
      expect(bodyField(r.body, 'error')).toMatch(/carried out, so there is nothing to withdraw/u);
    } finally {
      carriedMeanwhile.mockRestore();
    }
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
    });

    it('one this service never saw raised is written down once the history shows that very adoption carried out', async () => {
      adopted.add(V);
      await keptNow.proposal(adoption({ raisedAt: undefined }));
      for (const [history, status] of [
        ['never', 409],
        ['withdrawn', 409],
        ['unknown', 503]
      ] as const) {
        chain.history = history;
        /* RED WHEN: a vault adopted under another proposal marks this one done, or a history not read does. */
        expect((await carried('ada')).status, history).toBe(status);
      }
      chain.history = 'carried';
      /* RED WHEN: a vault stays unfinished in the company's records for good because one message to this service was lost. */
      expect((await carried('ada')).body).toMatchObject({ status: 'executed' });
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
        readers: [aSeat(1)]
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
    });

    it("writes down a run that replaced the vault's secret from its parts with the commitment it replaced, a value the chain disclosed", async () => {
      const held = '9c'.repeat(32);
      const next = secretRunOf(
        { vault: vaultPure, account: pureCircuits },
        {
          vault: V,
          secret: `${'6e'.repeat(31)}00`,
          readers: [aSeat(1)],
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
});

/** A filing as its device sends it: with its entry, signed by the seat that signed it. */
const withItsEntry = (filed: SignedProposalFiling, by: { readonly signingSecret: string } = ADA) => ({
  proposal: filed,
  entries: [signManifestEntry(CO, proposalEntry(CO, filed), by.signingSecret as Hex)]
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

  it("FILED WHEN SIGNED BY THE SIGNED-IN PERSON'S OWN DIRECTORY KEY", async () => {
    const f = signProposalFiling(CO, filing('prp_filedByAdaAA'), ADA.signingSecret as Hex);
    const r = await post('ada', `/api/accounts/${CO}/proposals`, {
      ...withItsEntry(f),
      salt: SALT
    });
    expect(r.status).toBe(200);
    /* RED WHEN the filer's signature is not kept with the proposal, for every device to check. */
    expect(await keptNow.at(CO).read((reads) => reads.getProposal('prp_filedByAdaAA'))).toMatchObject({
      accountId: CO,
      status: 'open',
      approvalCount: 0,
      filedBy: f.filedBy
    });
  });

  it("REFUSED WHEN SIGNED BY ANOTHER SEAT'S KEY, CHANGED AFTER SIGNING, OR BESIDE AN OPEN ONE FOR THE SAME CHANGE, AND FILED AT ANY KEY EPOCH", async () => {
    const send = (who: string, p: SignedProposalFiling) =>
      post(who, `/api/accounts/${CO}/proposals`, { ...withItsEntry(p), salt: SALT });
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
  });

  it('A CHANGE RAISED AGAIN AFTER THE CHAIN CLOSED ITS OPEN COPY GOES THROUGH, THE COPY CLOSED AS THE CHAIN CLOSED IT; ONE THE CHAIN HOLDS, OR WHOSE CLOSE CANNOT BE READ, STILL STOPS IT', async () => {
    const statusOf = async (id: string) => (await keptNow.at(CO).read((reads) => reads.getProposal(id)))?.status;
    /* A copy of one change left open here, the chain's history answering `how` of it, and the change raised again. */
    const raisedAgain = async (n: number, how: typeof chain.history) => {
      const [copy, again] = [`prp_copy${n}AAAAAAA`, `prp_again${n}AAAAAA`];
      const digest = `c${n}`.repeat(32);
      await keptNow.proposal(proposal({ id: copy, digest: digest as Hex, chainId: `d${n}`.repeat(32) as Hex }));
      chain.history = how;
      const answered = await post('ada', `/api/accounts/${CO}/proposals`, {
        ...withItsEntry(signProposalFiling(CO, filing(again, digest), ADA.signingSecret as Hex)),
        salt: SALT
      });
      return { answered, stand: [await statusOf(copy), await statusOf(again)] };
    };
    for (const [n, how, standing] of [
      [1, 'carried', 'executed'],
      [2, 'withdrawn', 'cancelled']
    ] as const) {
      const r = await raisedAgain(n, how);
      /* RED WHEN: a message lost after a change closed stops the same change from ever being raised again. */
      expect(r.answered.status, how).toBe(200);
      /* RED WHEN: the old copy is left open beside the new one, or closed as anything but what the chain shows. */
      expect(r.stand, how).toEqual([standing, 'open']);
    }
    for (const [n, how] of [
      [3, 'open'],
      [4, 'never'],
      [5, 'unknown']
    ] as const) {
      const r = await raisedAgain(n, how);
      /* RED WHEN: a copy the chain still holds, never held, or could not be read for is closed on a guess. */
      expect(r.answered, how).toMatchObject({ status: 422, body: { nothingWasSent: true } });
      expect(r.stand, how).toEqual(['open', undefined]);
    }
  });

  it('A PROPOSAL THAT COMMITS TO WHAT IT PAYS IS NOT FILED WITHOUT THE RUN IT RAISES, ONE WHOSE IDENTITY ITS PARTS DO NOT MAKE IS NOT FILED, AND A BODY NAMING WHAT IT PAYS IS NOT TAKEN', async () => {
    const send = (p: SignedProposalFiling, more: Record<string, unknown> = {}) =>
      post('ada', `/api/accounts/${CO}/proposals`, {
        ...withItsEntry(p),
        salt: SALT,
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
  });

  it('A RUN NAMED FOR A VAULT THAT PAYS NOBODY IS WRITTEN DOWN ONLY WHEN ITS IDENTITY NAMES THAT VAULT', async () => {
    const send = (p: SignedProposalFiling, more: Record<string, unknown>) =>
      post('ada', `/api/accounts/${CO}/proposals`, { ...withItsEntry(p), salt: SALT, ...more });
    const raised = (id: string, digest: string) =>
      signProposalFiling(CO, filing(id, digest, 0, VAULT), ADA.signingSecret as Hex);
    /* RED WHEN: a new vault's first secret run, named for its vault and paying nobody, cannot be written down. */
    const first = raised('prp_firstSecretA', '7b'.repeat(32));
    const ok = await send(first, { vault: VAULT });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await keptNow.at(CO).read((reads) => reads.getProposal('prp_firstSecretA'))).toMatchObject({
      chainId: first.chainId,
      status: 'open',
      filedBy: first.filedBy
    });
    /* RED WHEN: the vault beside the filing is not held to the identity the filing signs. */
    const other = await send(raised('prp_otherVaultAA', '7c'.repeat(32)), {
      vault: 'c6'.repeat(32)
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
  });

  it('A ONE-OFF PAYMENT IS WRITTEN DOWN WITH ITS VAULT AND NO RUN, AND THE SERVICE KEEPS NOTHING OF WHAT IT PAYS', async () => {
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
      ...withItsEntry(oneOff),
      salt: SALT,
      vault: VAULT
    };
    /* RED WHEN: a one-off payment, a run of one payee raised for its vault with no run record and no payments named, cannot be written down. */
    const ok = await post('ada', `/api/accounts/${CO}/proposals`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const kept = (await keptNow.at(CO).read((reads) => reads.getProposal('prp_oneOffAAAAAA')))!;
    expect(kept).toMatchObject({ chainId: oneOff.chainId, status: 'open', filedBy: oneOff.filedBy });
    /* RED WHEN: the service keeps, or is sent, anything about what the one-off pays in the clear. */
    expect(kept.pays).toBeUndefined();
    expect(JSON.stringify([body, kept]).includes('31415926')).toBe(false);
  });
});

describe('A CHANGE OF THE RECORDS IS MADE FOR THE SEAT WHOSE FILING KEY THE DEVICE SENDS, AMONG EVERY ENTRY ITS PERSON FILED', () => {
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
    /* The chain no longer holds Ada's first seat, and holds her second. */
    holding([BO.seat, AGAIN.seat]);
    chain.chainTime = RAISE_BY_MS;
    const cancelledUnder = async (filer: string): Promise<number> => {
      await keptNow.proposal(proposal());
      return (await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, { filer })).status;
    };
    /* RED WHEN the person's first entry is taken whatever key the device sends: its seat is not held, and nothing is written. */
    expect(await cancelledUnder(againKey)).toBe(200);
    /* And under the first entry's key, its seat not held, nothing is written. */
    expect(await cancelledUnder(ADA.statement.signingKey)).toBe(422);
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
      ...withItsEntry(f, AGAIN),
      salt: SALT
    });
    expect(r.status).toBe(200);
    holding([ADA.seat, BO.seat, AGAIN.seat]);
  });

  it('a withdrawal that carries no filing key is refused at its shape', async () => {
    open.set(CHAIN, 2);
    /* RED WHEN a withdrawal is written with no filing key, so its seat is found by person alone. */
    const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, { filer: undefined });
    expect(r).toMatchObject({ status: 400, body: { nothingWasSent: true } });
  });

  it("a filing key that is not one of that person's entries is refused, and nothing is sent", async () => {
    open.set(CHAIN, 0);
    /* RED WHEN the relay pays for a person under another person's filing key, or under a key no entry names. */
    for (const filer of [BO.statement.signingKey, 'cc'.repeat(32)]) {
      const r = await post('ada', `/api/accounts/${CO}/proposals/${P}/cancel`, { filer });
      expect(r.status, filer).toBe(422);
      expect(bodyField(r.body, 'error'), filer).toMatch(/you hold no seat on this company/u);
    }
  });
});
