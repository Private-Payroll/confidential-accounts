/** The one route that adds a fee to a finished transaction: what each kind is held to, who may ask, and how long one fee holds a person. */
import * as L from '@midnightntwrk/ledger-v9';
import { acceptanceHashOf } from 'vaults-core/core/invitation.js';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { FeeMayBeSetAside, FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import {
  aPersonsCoinSpent,
  callsIn,
  noIntent,
  type Unproven,
  updateIn
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { FEE_KINDS, type FeeKind } from 'vaults-core/wiring/paid-for-kinds.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { A_DEPLOY, hex, theVaultRoutes, VAULT } from './company-vaults.test-support.js';

const w = theVaultRoutes();
const ACCOUNT = hex(0xc0);
const TX = Buffer.from([1]).toString('base64');
const PAID = { tx: Buffer.from([7, 7]).toString('base64'), submitBy: expect.any(Number) };

const fee = (kind: string, as = 'ada', more: Record<string, unknown> = {}, company = 'acc_1') =>
  w.call(`/api/accounts/${company}/fee`, as, 'POST', { kind, tx: TX, ...more });
const refusedBeforeAnyFee = (status: number, error: RegExp) => ({
  status,
  body: { nothingWasSent: true, error: expect.stringMatching(error) }
});

const retireOf = (vault: string, account = ACCOUNT) =>
  callsIn([
    [vault, 'retire'],
    [account, 'vaultGovernance']
  ]);
const founders = [L.sampleSigningKey(), L.sampleSigningKey()];
const committee = founders.map((secret) => L.signatureVerifyingKey(secret));

/** A change of who holds `address`, signed by each founder in `signers`, by their place. */
const aChangeOf = (address: string, signers: readonly number[], badly = false): Unproven => {
  const to = new L.ContractMaintenanceAuthority([L.signatureVerifyingKey(L.sampleSigningKey())], 1, 1n);
  let update = new L.MaintenanceUpdate(address, [new L.ReplaceAuthority(to)], 0n);
  for (const place of signers) {
    const secret = founders[place];
    if (secret === undefined) throw new Error('no founder sits there');
    update = update.addSignature(BigInt(place), L.signData(secret, badly ? new Uint8Array([1]) : update.dataToSign));
  }
  return updateIn(update);
};

beforeEach(() => {
  w.finishedShape = callsIn([[ACCOUNT, 'approve']]);
});

describe('WHAT IS PAID FOR, AND WHAT IS NOT', () => {
  it("one call to the company's own account comes back finished with its fee, unsent", async () => {
    /* RED WHEN: the route stops handing the paid call back, or names no time it can land until. */
    expect(await fee('account-call')).toEqual({ status: 200, body: PAID });
    expect(w.sent).toEqual(['fee for a transaction whose fee alone is paid here']);
  });

  it("every kind refuses another company's transaction before any payer is asked", async () => {
    const theirs = hex(0xc1);
    const key = committee[0];
    if (key === undefined) throw new Error('the founders have no keys');
    const shapes: Record<Exclude<FeeKind, 'seat'>, Unproven> = {
      'account-call': callsIn([[theirs, 'approve']]),
      'registry-put': callsIn([[theirs, 'put']]),
      'vault-secret': callsIn([[hex(0x99), 'setNonceSecret']]),
      'vault-copy': callsIn([[hex(0x99), 'writeSecretCopy']]),
      'vault-retire': retireOf(hex(0x99)),
      payout: callsIn([[hex(0x99), 'payout']]),
      merge: callsIn([[hex(0x99), 'merge']]),
      'public-payout': callsIn([[hex(0x99), 'payoutUnshielded']]),
      deposit: callsIn([[hex(0x99), 'deposit']]),
      'public-deposit': callsIn([[hex(0x99), 'depositUnshielded']]),
      'vault-deploy': callsIn([], { deploy: true }),
      'account-deploy': A_DEPLOY,
      'creation-step': aChangeOf(theirs, [0]),
      'committee-change': aChangeOf(theirs, [0, 1])
    };
    for (const kind of FEE_KINDS) {
      if (kind === 'seat') continue;
      w.finishedShape = shapes[kind];
      const said = await fee(kind);
      /* RED WHEN: a kind's row reads a contract of another company as this one's, or pays for a kind it does not check. */
      expect([kind, said.status >= 400, said.body.nothingWasSent]).toEqual([kind, true, true]);
    }
    expect(w.sent).toEqual([]);
  });

  it('two calls in one transaction are refused, and so is anything beyond the transaction and its kind', async () => {
    w.finishedShape = callsIn([
      [ACCOUNT, 'approve'],
      [ACCOUNT, 'propose']
    ]);
    /* RED WHEN: a second call rides on the fee of the first. */
    expect(await fee('account-call')).toMatchObject(refusedBeforeAnyFee(422, /not the one call/u));
    /* RED WHEN: a field the route does not know is taken silently. */
    expect((await fee('account-call', 'ada', { pays: '1' })).status).toBe(400);
    expect((await fee('another-kind')).status).toBe(400);
    expect(w.sent).toEqual([]);
  });

  it('contracts running circuits this product has not published are not paid for', async () => {
    w.published = (contract) => contract === 'vault';
    /* RED WHEN: a company's own circuits on its account are run at the fee payer's cost. */
    expect(await fee('account-call')).toMatchObject(refusedBeforeAnyFee(422, /has published/u));
    w.published = (contract) => contract === 'account';
    w.finishedShape = retireOf(VAULT);
    expect(await fee('vault-retire')).toMatchObject(refusedBeforeAnyFee(422, /has published/u));
    w.published = () => true;
    expect(await fee('vault-retire')).toEqual({ status: 200, body: PAID });
  });

  it('a vault is the one the account lists on the chain, and an unread chain is never "no vaults"', async () => {
    w.finishedShape = retireOf(VAULT);
    w.listedNow = [];
    expect(await fee('vault-retire')).toMatchObject(refusedBeforeAnyFee(422, /does not list a vault/u));
    w.accountUnreachable = true;
    /* RED WHEN: a chain that did not answer is told as a transaction refused. */
    expect(await fee('vault-retire')).toMatchObject(refusedBeforeAnyFee(503, /could not be asked/u));
    expect(w.sent).toEqual([]);
  });

  it('a private deposit that shows which token it moves and how much is refused before the fee payer sees it', async () => {
    /* One call to this vault's deposit, nothing public and no fee of its own, whose offer states 500 of one token. */
    w.finishedShape = callsIn([[VAULT, 'deposit']], { guaranteedOffer: aPersonsCoinSpent(500n) });
    /* RED WHEN: a payer, ours or an outside one behind this route, is handed a deposit that states its token and amount. */
    expect(await fee('deposit')).toMatchObject(refusedBeforeAnyFee(422, /which token it moves and how much/u));
    expect(w.sent).toEqual([]);
  });

  it('no money goes into a retired vault, though it still pays out', async () => {
    w.retiredNow = [VAULT];
    w.finishedShape = callsIn([[VAULT, 'deposit']]);
    /* RED WHEN: a deposit into a retired vault is paid for. */
    expect(await fee('deposit')).toMatchObject(refusedBeforeAnyFee(422, /is retired/u));
    w.finishedShape = retireOf(VAULT);
    expect((await fee('vault-retire')).status).toBe(200);
  });

  it('a creation is paid for only for a company whose creation is recorded', async () => {
    w.finishedShape = A_DEPLOY;
    /* RED WHEN: any account's deploy is paid for on a company's name. */
    expect(await fee('account-deploy')).toMatchObject(refusedBeforeAnyFee(409, /no creation/u));
  });
});

describe('A CHANGE OF WHO HOLDS A CONTRACT', () => {
  beforeEach(() => {
    w.accountAuthority = new L.ContractMaintenanceAuthority(committee, 2, 0n);
  });

  it('is paid for once enough of the committee holding it signed, and every signature is good', async () => {
    w.finishedShape = aChangeOf(ACCOUNT, [0]);
    /* RED WHEN: a change the chain would refuse for its signatures is paid for. */
    expect(await fee('committee-change')).toMatchObject(refusedBeforeAnyFee(422, /fewer signatures than the 2/u));
    w.finishedShape = aChangeOf(ACCOUNT, [0, 1], true);
    expect(await fee('committee-change')).toMatchObject(refusedBeforeAnyFee(422, /0 of its 2 signatures/u));
    w.finishedShape = aChangeOf(ACCOUNT, [0, 1]);
    expect(await fee('committee-change')).toEqual({ status: 200, body: PAID });
    w.finishedShape = aChangeOf(VAULT, [0, 1]);
    w.accountUnreachable = true;
    /* RED WHEN: an unread chain is told as a contract that is not the company's. */
    expect(await fee('committee-change', 'bo')).toMatchObject({ status: 503 });
  });
});

describe('WHO MAY ASK', () => {
  const TOKEN = hex(0x31);
  const ACCEPTANCE = hex(0x32);
  const invited = async (over: { revokedAt?: string; acceptedAt?: string; expiresAt?: string } = {}) =>
    w.keep.at('acc_1').write((ops) =>
      ops.putInvite(
        {
          token: TOKEN,
          accountId: 'acc_1',
          kind: 'signer',
          createdAt: '',
          acceptanceHash: acceptanceHashOf(ACCEPTANCE),
          expiresAt: new Date(w.at + 60_000).toISOString(),
          ...over
        },
        0
      )
    );
  const seat = (acceptance = ACCEPTANCE) => fee('seat', 'carol', { invitation: { id: TOKEN, acceptance } });

  it("someone who is no member of the company is refused, for every kind but an invited seat's", async () => {
    for (const kind of FEE_KINDS) {
      if (kind === 'seat') continue;
      /* RED WHEN: a kind is let past the company's own check. */
      expect([kind, (await fee(kind, 'carol')).status]).toEqual([kind, 404]);
    }
    /* RED WHEN: a seat is asked for with no invitation, or an invitation opens another kind. */
    expect((await fee('seat', 'carol')).status).toBe(400);
    const with_ = { invitation: { id: TOKEN, acceptance: ACCEPTANCE } };
    expect((await fee('account-call', 'ada', with_)).status).toBe(400);
  });

  it('an invitation taken back, used, expired or answered wrongly pays for no seat', async () => {
    w.finishedShape = callsIn([[ACCOUNT, 'seatInvited']]);
    expect(await seat()).toMatchObject(refusedBeforeAnyFee(422, /no invitation/u));
    await invited({ revokedAt: 'then' });
    expect(await seat()).toMatchObject(refusedBeforeAnyFee(409, /withdrawn/u));
    expect(w.sent).toEqual([]);
  });

  it('an invitation that was used, or has run out, pays for no seat', async () => {
    w.finishedShape = callsIn([[ACCOUNT, 'seatInvited']]);
    await invited({ expiresAt: new Date(w.at - 1).toISOString() });
    /* RED WHEN: an expired invitation still has a fee paid for it. */
    expect(await seat()).toMatchObject(refusedBeforeAnyFee(409, /expired/u));
    expect(await seat(hex(0x33))).toMatchObject(refusedBeforeAnyFee(422, /no invitation/u));
  });

  it('a call that takes no seat an open proposal invites to is refused, whoever holds an invitation', async () => {
    await invited();
    w.finishedShape = callsIn([[ACCOUNT, 'approve']]);
    expect(await seat()).toMatchObject(refusedBeforeAnyFee(422, /not the one call/u));
    w.finishedShape = callsIn([[ACCOUNT, 'seatInvited']]);
    w.openNow = [hex(0x44)];
    /* RED WHEN: the fee is paid for a seat call that closes no proposal open on this account. */
    expect(await seat()).toMatchObject(refusedBeforeAnyFee(422, /takes no seat/u));
    expect(w.sent).toEqual([]);
  });
});

describe('ONE OPEN FEE FOR EACH PERSON', () => {
  it('two signers of one company are paid for at once', async () => {
    /* RED WHEN: one member's open fee holds up another's. */
    expect((await fee('account-call')).status).toBe(200);
    expect((await fee('account-call', 'bo')).status).toBe(200);
  });

  it('a second fee is refused with the time the first ends, and given once the first is on the chain', async () => {
    const first = w.finishedShape;
    const until = w.at + 4 * 60_000;
    await fee('account-call');
    w.finishedShape = callsIn([[ACCOUNT, 'propose']]);
    /* RED WHEN: the refusal does not say when to come back. */
    expect(await fee('account-call')).toMatchObject({ status: 503, body: { nothingWasSent: true, until } });
    w.landedNow = new Set([first.identifiers()[0] ?? '']);
    /* RED WHEN: a payment that landed still holds back the next one of a payday. */
    expect((await fee('account-call')).status).toBe(200);
  });

  it('a fee is held until its own deadline while the chain does not show it, and no longer', async () => {
    await fee('account-call');
    expect((await fee('account-call')).status).toBe(503);
    w.at += 4 * 60_000;
    /* RED WHEN: a person is held past the time their last transaction could land. */
    expect((await fee('account-call')).status).toBe(200);
  });

  it('two requests at once from one person get one fee', async () => {
    let go = (): void => undefined;
    const paying = new Promise<void>((resolve) => {
      go = resolve;
    });
    const pay = w.feeAddedTo;
    w.feeAddedTo = async (...asked) => {
      await paying;
      if (pay === undefined) throw new Error('no fee is paid here');
      return pay(...asked);
    };
    const both = [fee('account-call'), fee('account-call')];
    /* RED WHEN: a request still being paid for does not hold its person's place. */
    expect((await Promise.race(both)).status).toBe(503);
    go();
    expect((await Promise.all(both)).map((r) => r.status).sort()).toEqual([200, 503]);
  });

  it('a payer that was late holds its person until its fee could no longer land, and nobody else', async () => {
    const pay = w.feeAddedTo;
    const until = w.at + 4 * 60_000;
    w.feeAddedTo = async () => Promise.reject(new FeeMayBeSetAside('no answer in time', undefined, until));
    expect(await fee('account-call')).toMatchObject({ status: 503, body: { until } });
    w.feeAddedTo = pay;
    /* RED WHEN: a slow payer sets DUST aside again and again for one person who keeps asking. */
    expect(await fee('account-call')).toMatchObject({ status: 503, body: { until } });
    expect((await fee('account-call', 'bo')).status).toBe(200);
    w.at = until;
    expect((await fee('account-call')).status).toBe(200);
  });

  it('a call the chain holds already gets no fee, however often it is asked for', async () => {
    w.landedNow = new Set(w.finishedShape.identifiers());
    /* RED WHEN: one member empties the payer by asking again and again for a call that landed. */
    expect(await fee('account-call')).toMatchObject(refusedBeforeAnyFee(409, /holds this transaction already/u));
    w.landedNow = null;
    expect(await fee('account-call')).toMatchObject(refusedBeforeAnyFee(503, /could not be asked/u));
    expect(w.sent).toEqual([]);
  });

  it('a payer that is busy or refuses holds nobody, and its words and its time come through', async () => {
    const pay = w.feeAddedTo;
    w.feeAddedTo = async () => Promise.reject(new FeeNotPaid('the fee payer is busy', undefined, 99));
    /* RED WHEN: a payer that cannot pay now is told as one that refuses this transaction. */
    expect(await fee('account-call')).toEqual({
      status: 503,
      body: { nothingWasSent: true, error: 'the fee payer is busy', until: 99 }
    });
    w.feeAddedTo = async () => Promise.reject(new NothingWasSent('not this one'));
    expect(await fee('account-call')).toEqual({ status: 422, body: { nothingWasSent: true, error: 'not this one' } });
    w.feeAddedTo = pay;
    /* RED WHEN: a fee that was never paid holds its person. */
    expect((await fee('account-call')).status).toBe(200);
  });

  it('a deployment that pays no fees says so, and a transaction it cannot read is refused', async () => {
    w.finishedShape = noIntent();
    expect((await fee('account-call')).status).toBe(422);
    w.feeAddedTo = undefined;
    expect(await fee('account-call')).toMatchObject(refusedBeforeAnyFee(503, /pays no fees/u));
  });
});
