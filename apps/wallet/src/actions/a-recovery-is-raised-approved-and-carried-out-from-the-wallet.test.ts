import { readFileSync } from 'node:fs';

import * as ledger from '@midnightntwrk/ledger-v9';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { ACT_INTENTS } from 'midnight-identity/profile/act-intents';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { type ActIntent, routeOf } from 'midnight-identity/profile/request';
import type * as SeatKeys from 'midnight-identity/profile/seat-keys';
import { pureCircuits } from 'vaults-contracts/account';
import { type Hex, HEX64, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { type BatchHolders, type ManifestEntryBody, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { theFeeFor } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import {
  aCoinPaid,
  aPersonsCoinSpent,
  aPublicCoinSpent,
  aPublicCoinToAPerson,
  type Beside,
  type Call,
  callsIn,
  sending
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import {
  type GovernanceOnTheWire,
  identityOfAChange,
  lastRecoveryIn
} from 'vaults-web-shared/governed-call-builder.js';
import { fullCheckHere } from 'vaults-web-shared/records-fully-checked-here.js';
import { approveRecoveryHere, type RecoveryDoors } from 'vaults-web-shared/records-recovered-here.js';
import { recoveryFileOf } from 'vaults-web-shared/recovery-file.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import {
  accountStateReader,
  accountStateServed,
  aGovernedCallInItsOwnWords
} from 'vaults-web-shared/testing/an-account-on-a-test-chain.js';
import {
  ACCOUNT_IN_A_TEST,
  anchorFunctions,
  aTreeCompany,
  headAfterStep,
  headsByTheAccount,
  tagInATest
} from 'vaults-web-shared/testing/record-tree-double.js';
import { type TreeKept, treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import { describe, expect, it, vi } from 'vitest';

import { addedMoreThanTheFeeRefusal } from '../chain/paid-from-own-dust.js';
import { notOneCallRefusal } from '../chain/what-is-sent-straight.js';
import {
  aChainServing,
  anApprovalReach,
  aStepContext,
  HELD as HELD_HERE,
  intent,
  nothingElse,
  refusedAs,
  WORDS
} from './a-company-reach.test-support.js';
import { approveProposalAction } from './approve-proposal.js';
import type { ActionDefinition } from './definition.js';
import { type Over, ownWalletOver } from './own-wallet-double.test-support.js';
import { FILE_FIELDS, recoveryAction, type RecoveryReach } from './recovery.js';
import { madeByTheWords, pinnedIn } from './seats-the-words-make.test-support.js';

/* Each signer's wallet's words make the seat it holds on the company. */
vi.mock('midnight-identity/profile/seat-keys', async (real) => {
  const { seatKeysAsSeated } = await import('./seats-the-words-make.test-support.js');
  const { committeeKeyFor: keyFor } = await import('midnight-identity/profile/committee-key');
  return seatKeysAsSeated(await real<typeof SeatKeys>(), keyFor);
});

/* A recovery of the company's records is raised, approved and carried out from each signer's own wallet, every call from
 * the person's own wallet paying only DUST for its fee; start with "A RECOVERY RAISED IN ONE WALLET". */

const COMPANY = 'acct_recovered';
const ACCOUNT = ACCOUNT_IN_A_TEST;
const LABEL = drawCompanyLabel();
const A = { ...newSigningKeypair(), blinding: '0a'.repeat(32) as Hex };
const B = { ...newSigningKeypair(), blinding: '0b'.repeat(32) as Hex };
const C = { ...newSigningKeypair(), blinding: '0c'.repeat(32) as Hex };
const SCOPE = '5c'.repeat(32) as Hex;
const seats = new Map<Hex, string>([
  [A.publicKey, 'seat-a'],
  [B.publicKey, 'seat-b'],
  [C.publicKey, 'seat-c']
]);
const HELD: BatchHolders = {
  approvals: 2,
  signerRoot: '0e'.repeat(32),
  signers: ['a1'.repeat(32), 'b1'.repeat(32), 'c1'.repeat(32)]
};
const INDEXER = { indexerUri: 'https://indexer.invalid/api', indexerWsUri: 'wss://indexer.invalid/ws' };
const NOW = new Date('2026-10-11T00:00:00Z');
const LATEST_SECONDS = String(new Date('2026-10-12T00:00:00Z').getTime() / 1000);
const b64 = (s: string) => Buffer.from(s).toString('base64');
const person = (id: string, version: number, digest: string): ManifestEntryBody => ({
  store: 'company',
  kind: 'person',
  id,
  version,
  digest: digest.repeat(32)
});

/** The account on a test's chain, as the shared recovery test stands it in: raised, approved by distinct seats, carried out once. */
const aChain = (c: ReturnType<typeof aTreeCompany>) => {
  const proposals = new Map<
    string,
    { held: 'open' | 'closed'; approvals: number; by: Set<string>; outrun?: true; expired?: true }
  >();
  const sent: string[] = [];
  const latest: { recovery: string | null } = { recovery: null };
  const takes = (tx: string): void => {
    const t = JSON.parse(Buffer.from(tx, 'base64').toString());
    sent.push(t.circuit);
    const p = proposals.get(t.proposal);
    if (t.circuit === 'propose') {
      proposals.set(t.proposal, { held: 'open', approvals: 1, by: new Set([t.by]) });
      return;
    }
    if (p === undefined || p.held !== 'open') throw new Error('no such open proposal');
    if (t.circuit === 'approve') {
      p.by.add(t.by);
      p.approvals += 1;
      return;
    }
    const next = headAfterStep({
      previous: t.previous,
      batch: t.batch,
      held: HELD,
      tag: t.tag,
      resumesFrom: t.resumesFrom
    });
    c.landed.push({
      head: next,
      seatBar: seatBarOf(HELD.approvals, null),
      tag: t.tag,
      height: c.landed.length + 1,
      at: 0
    });
    latest.recovery = next;
    p.held = 'closed';
  };
  const state = (): string =>
    accountStateServed(c.landed.length === 0 ? '00'.repeat(32) : c.landed[c.landed.length - 1]!.head, latest.recovery);
  return { proposals, sent, takes, state };
};

/* The account's own reader of a test chain's state. */
const stateReader = accountStateReader();

/** The wallet's builder over the test's chain: each call built by the real builder, its proof stood in for by its own words. */
const builderOver = (c: ReturnType<typeof aTreeCompany>, chain: ReturnType<typeof aChain>, fails = false) => ({
  ownSeat: async (m: { blinding: string }) => m.blinding,
  anchorsOnChain: async () => c.onChain(),
  proposalIdentity: async (change: GovernanceOnTheWire, salt: string) =>
    identityOfAChange({ accountPure: pureCircuits }, change, salt),
  /* This wallet's clock is the test's, which a raise's deadline is judged against. */
  governedCall: aGovernedCallInItsOwnWords(() => NOW.getTime()),
  roundsOnChain: async ({ chainIds, seat }: { chainIds: readonly string[]; seat?: string }) =>
    Object.fromEntries(
      chainIds.map((id) => {
        const p = chain.proposals.get(id.toLowerCase());
        const mine = seat === undefined ? {} : { approvedHere: p?.by.has(seat) ?? false };
        return [
          id.toLowerCase(),
          p === undefined
            ? { held: 'never' as const, approvals: 0, ...mine }
            : {
                held: p.held,
                approvals: p.approvals,
                ...(p.outrun === true ? { outrun: true as const } : {}),
                ...(p.expired === true ? { expired: true as const } : {}),
                ...mine
              }
        ];
      })
    ),
  accountCallChain: async () => ({ blockHash: 'b1'.repeat(32), accountState: chain.state(), parameters: '' }),
  lastRecovery: async ({ accountState }: { accountState: string }) =>
    lastRecoveryIn(stateReader, Buffer.from(accountState, 'base64')),
  recoverAnchor: async (input: Parameters<VaultBuilderClient['recoverAnchor']>[0]) =>
    fails
      ? Promise.reject(new Error('the indexer did not answer'))
      : {
          tx: b64(
            JSON.stringify({
              circuit: 'recoverAnchor',
              ...input,
              material: undefined,
              tag: tagInATest(input.material.signingSecret as Hex, ACCOUNT, input.material.blinding as Hex)
            })
          ),
          placement: 'fallible' as const
        },
  anchorTag: anchorFunctions.anchorTag,
  anchorHeads: anchorFunctions.anchorHeads
});

const aCompany = async () => {
  const c = aTreeCompany(COMPANY, HELD);
  await c.anchor([signManifestEntry(COMPANY, person('p1', 1, '1a'), A.secret)], A.secret);
  return c;
};

/* How each step of the last act run said it ended. */
const ended: string[] = [];

/** One signer's wallet: its saved seat, the heads its device kept from reading the records, the chain and its own wallet. */
const aWallet = async (
  c: Awaited<ReturnType<typeof aCompany>>,
  chain: ReturnType<typeof aChain>,
  who: typeof A,
  log: string[],
  o: Over = {}
) => {
  const kept: TreeKept = treeKeptInMemory();
  await fullCheckHere({
    accountId: COMPANY,
    tree: c.service,
    onChain: c.onChain,
    headsOf: headsByTheAccount,
    seatOf: (k: Hex) => seats.get(k) ?? null,
    checked: kept.checked
  });
  const builder = aWorkerAnswering(builderOver(c, chain, o.carryFails === true));
  const reach: RecoveryReach = {
    chain: () => ({
      holders: async () => ({
        ...holdersAdopting([]),
        seats: [A.blinding, B.blinding, C.blinding],
        approvals: o.approvals ?? HELD.approvals,
        seatBar: o.approvals ?? 2,
        account: accountAddressFrom(ACCOUNT)
      }),
      callState: async () => null,
      indexer: INDEXER
    }),
    builder: () => builder,
    kept: () => kept,
    ownWallet: () => ownWalletOver(chain, log, o),
    now: () => NOW.getTime(),
    pause: async () => undefined,
    watch: { everyMs: 1000, withinMs: 3000 }
  };
  const ctxOf = (asked: ActIntent) => {
    const told: Record<string, string | number> = {};
    /* The signer's own wallet, whose words make the seat it signs with. */
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    madeByTheWords(identity, LABEL, who.secret);
    const ctx = aStepContext({
      intent: asked,
      steps: 3,
      held: { identity, secret, account: 0 },
      call: async () => {
        log.push('call asked');
        throw new Error('the service does not answer');
      },
      tell: (x: Record<string, string | number>) => {
        Object.assign(told, x);
      },
      sentByTheWallet: () => {
        log.push('act told of a send');
      },
      keys: pinnedIn(
        {
          accounts: {
            [COMPANY]: {
              signerId: 's',
              signingSecret: who.secret,
              blinding: who.blinding,
              scope: SCOPE,
              wrappingSecret: '02'.repeat(32)
            }
          }
        },
        LABEL,
        ACCOUNT
      )
    });
    const { fees, ...noPayer } = ctx;
    return { ctx: o.noPayer === true || fees === undefined ? noPayer : ctx, told };
  };
  const run = async (def: ActionDefinition, asked: ActIntent, told: Record<string, string | number> = {}) => {
    const { ctx, told: here } = ctxOf(asked);
    try {
      ended.length = 0;
      for (const step of def.steps(asked)) ended.push((await step.run(ctx)) ?? 'done');
    } finally {
      Object.assign(told, here);
    }
    return told;
  };
  const doors = (): RecoveryDoors => ({
    accountId: COMPANY,
    account: ACCOUNT,
    material: { signingSecret: who.secret, blinding: who.blinding, scope: SCOPE },
    indexer: INDEXER,
    builder,
    onChain: c.onChain,
    checked: kept.checked,
    headers: kept.headers,
    window: () => kept.windows.read(COMPANY),
    send: { ownWallet: { send: async (tx: string) => chain.takes(tx), chosen: async () => true } },
    watch: { everyMs: 1000, withinMs: 3000, sleep: async () => undefined },
    now: () => NOW
  });
  return { reach, run, doors };
};

const BASE = { record: COMPANY, company: LABEL, account: ACCOUNT };
/** A recovery's reach a check alone runs with: it reaches none of it. */
const NEVER_REACHED: RecoveryReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  kept: nothingElse('the heads kept'),
  ownWallet: nothingElse("the person's own wallet"),
  now: () => 0,
  pause: nothingElse('a pause')
};
const raising = (): ActIntent => intent('recovery', { ...BASE, step: 'raise', latest: LATEST_SECONDS });
const fileFields = (told: Record<string, string | number>) =>
  Object.fromEntries(FILE_FIELDS.map((k) => [k, String(told[k])]));
const approving = (told: Record<string, string | number>): ActIntent =>
  intent('approve-proposal', { ...BASE, kind: 'recovery', ...fileFields(told) });
const carrying = (told: Record<string, string | number>): ActIntent =>
  intent('recovery', { ...BASE, step: 'carry', ...fileFields(told) });

/** A company whose records stop at a batch nobody kept, its devices having read the batch before. */
const stopped = async () => {
  const c = await aCompany();
  const chain = aChain(c);
  const log: string[] = [];
  const a = await aWallet(c, chain, A, log);
  const b = await aWallet(c, chain, B, log);
  c.landed.push({
    head: 'ee'.repeat(32),
    seatBar: seatBarOf(HELD.approvals, null),
    tag: tagInATest(C.secret),
    height: c.landed.length + 1,
    at: 0
  });
  return { c, chain, log, a, b };
};

const refusalOf = async (p: Promise<unknown>): Promise<string> => (await refusedAs(p)).words.key;

describe("A RECOVERY RUN FROM EACH SIGNER'S OWN WALLET, ON THE CHAIN ALONE", () => {
  it("A RECOVERY RAISED IN ONE WALLET IS APPROVED IN ANOTHER AND CARRIED OUT IN THE RAISER'S, EVERY CALL FROM THE PERSON'S OWN WALLET", async () => {
    const { c, chain, log, a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    /* RED WHEN: a raise is not sent, or the page is not told where it stands and the parts of its file. */
    expect(raised).toMatchObject({
      state: 'waiting-for-approvals',
      approvals: 1,
      needed: 2,
      seq: 0,
      latest: LATEST_SECONDS,
      resumesFrom: c.checkedAt(0).head
    });
    expect(chain.sent).toEqual(['propose']);
    /* RED WHEN: a recovery short of its approvals is listed as carried out, or as needing nothing. */
    expect(ended).toEqual(['done', 'done', 'needs-approvals']);
    const approved = await b.run(approveProposalAction(anApprovalReach({ recovery: b.reach })), approving(raised));
    /* RED WHEN: the approval of a recovery is not the one approval action's recovery kind, or a wallet that did not raise it carries it out. */
    expect(approved).toEqual({ approvals: 2, needed: 2 });
    /* RED WHEN: a recovery only the wallet that proposed it can carry out is listed as done, or as short of approvals. */
    expect(ended.at(-1)).toBe('waits-for-signer');
    expect(chain.sent).toEqual(['propose', 'approve']);
    /* RED WHEN: the raiser's wallet does not carry out, from the file's parts, a recovery the chain counts at its bar. */
    expect(await a.run(recoveryAction(a.reach), carrying(raised))).toMatchObject({
      state: 'carried-out',
      approvals: 2
    });
    expect(chain.sent).toEqual(['propose', 'approve', 'recoverAnchor']);
    /* RED WHEN: the head the chain moved to is not the recovery's: the batch nobody kept is still the newest. */
    expect(c.landed[c.landed.length - 1]!.head).not.toBe('ee'.repeat(32));
    /* RED WHEN: a recovery's step asks the page to relay, or any call goes but from the person's own wallet. */
    expect(log.filter((l) => l === 'relay asked')).toEqual([]);
    /* RED WHEN: a recovery's fee is never asked of the service first, or a service that does not answer stops the recovery. */
    expect(log.filter((l) => l === 'call asked')).toHaveLength(3);
    expect(log.filter((l) => l === 'own wallet sent')).toHaveLength(3);
    expect(log.filter((l) => l.startsWith('fee in'))).toEqual(['fee in dust', 'fee in dust', 'fee in dust']);
    /* RED WHEN: a recovery's call the person's own wallet sent is not told to the act, so a stop after it says nothing left the wallet. */
    expect(log.filter((l) => l === 'act told of a send')).toHaveLength(3);
  });

  it("A RECOVERY APPROVED ELSEWHERE IS CARRIED OUT FROM ITS FILE IN THE RAISER'S WALLET, AND ONE SHORT OF ITS APPROVALS SENDS NOTHING", async () => {
    const { chain, a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    /* RED WHEN: a carrying out short of its approvals sends a call that could only be refused, its fee paid. */
    expect(await a.run(recoveryAction(a.reach), carrying(raised))).toMatchObject({
      state: 'waiting-for-approvals',
      approvals: 1,
      needed: 2
    });
    expect(chain.sent).toEqual(['propose']);
    await approveRecoveryHere(
      b.doors(),
      recoveryFileOf({
        company: COMPANY,
        account: ACCOUNT,
        chainId: String(raised['proposal']),
        salt: String(raised['salt']),
        latest: String(raised['latest']),
        lastRecovery: String(raised['lastRecovery']),
        batch: String(raised['batch']),
        resumesFrom: { seq: Number(raised['seq']), head: String(raised['resumesFrom']), root: String(raised['root']) },
        raisedAt: String(raised['raisedAt'])
      }),
      { withoutTheService: true }
    );
    /* RED WHEN: a recovery opened from its file's parts is not the one raised, or is not carried out once the chain counts its approvals. */
    expect(await a.run(recoveryAction(a.reach), carrying(raised))).toMatchObject({
      state: 'carried-out',
      approvals: 2,
      needed: 2
    });
    expect(chain.sent).toEqual(['propose', 'approve', 'recoverAnchor']);
    /* RED WHEN: a recovery the chain no longer holds open is carried out again. */
    expect(await refusalOf(a.run(recoveryAction(a.reach), carrying(raised)))).toBe('act.recovery.why.closed');
  });

  it('A CALL THAT MOVES A COIN OR CALLS ANYTHING ELSE IS REFUSED BEFORE ANY FEE IS PAID, AND NOTHING IS SENT', async () => {
    const c = await aCompany();
    const chain = aChain(c);
    const log: string[] = [];
    const coin = await aWallet(c, chain, A, log, {
      call: { beside: { guaranteedOffer: aCoinPaid(1n, 'ff'.repeat(32)) } }
    });
    c.landed.push({
      head: 'ee'.repeat(32),
      seatBar: seatBarOf(HELD.approvals, null),
      tag: tagInATest(C.secret),
      height: c.landed.length + 1,
      at: 0
    });
    /* RED WHEN: a raise whose call also makes a coin has its fee paid or is sent. */
    expect(await refusalOf(coin.run(recoveryAction(coin.reach), raising()))).toBe('act.recovery.why.not-raised-here');
    const other = await aWallet(c, chain, A, log, {
      call: { to: 'ff'.repeat(32) }
    });
    /* RED WHEN: a call to another contract than the company's account has its fee paid or is sent. */
    expect(await refusalOf(other.run(recoveryAction(other.reach), raising()))).toBe('act.recovery.why.not-raised-here');
    const more = await aWallet(c, chain, A, log, {
      adds: { guaranteedOffer: aPersonsCoinSpent(1n) }
    });
    /* RED WHEN: what the wallet adds to pay the fee also spends a coin, and is signed or sent; the fee booked is not undone. */
    /* The service was asked for this fee, so what it was handed may still land: that is what the person is told. */
    expect(await refusalOf(more.run(recoveryAction(more.reach), raising()))).toBe('act.recovery.why.may-be-sent');
    expect(chain.sent).toEqual([]);
    expect(log.filter((l) => l === 'own wallet sent')).toEqual([]);
    expect(log.filter((l) => l === 'fee undone')).toHaveLength(1);
  });

  it('THE ONE CALL A STEP MAKES, AND A FEE THAT SPENDS DUST ALONE, ARE ALL THAT IS EVER PAID FOR', () => {
    const one = (beside: Beside = {}, calls: readonly Call[] = [[ACCOUNT, 'approve']]) => callsIn(calls, beside);
    expect(notOneCallRefusal(one(), ACCOUNT, 'approve')).toBeNull();
    /* RED WHEN: a call to another circuit, a second call, public money, DUST already registered, or a token owed besides the fee is paid for. */
    expect(notOneCallRefusal(one(), ACCOUNT, 'recoverAnchor')).toMatch(/calls "approve"/u);
    expect(
      notOneCallRefusal(
        one({}, [
          [ACCOUNT, 'approve'],
          [ACCOUNT, 'approve']
        ]),
        ACCOUNT,
        'approve'
      )
    ).toMatch(/2 calls/u);
    expect(notOneCallRefusal(one({ guaranteedUnshieldedOffer: aPublicCoinSpent() }), ACCOUNT, 'approve')).toMatch(
      /public money/u
    );
    expect(notOneCallRefusal(one({ dustRegistered: true }), ACCOUNT, 'approve')).toMatch(/DUST/u);
    expect(notOneCallRefusal(one({}, [[ACCOUNT, 'approve', sending(5n)]]), ACCOUNT, 'approve')).toMatch(/not its fee/u);
    const call = one();
    const fee = (balancing: unknown = theFeeFor(call)) => ({
      originalTransaction: call,
      balancingTransaction: balancing
    });
    expect(addedMoreThanTheFeeRefusal(fee(), call)).toBeNull();
    /* RED WHEN: the wallet pays for a call changed as it balanced, or adds a call, public money, a DUST registration, or nothing at all. */
    expect(addedMoreThanTheFeeRefusal({ ...fee(), originalTransaction: one() }, call)).toMatch(/change what it sends/u);
    expect(addedMoreThanTheFeeRefusal(fee(callsIn([[ACCOUNT, 'approve']])), call)).toMatch(/make a call/u);
    expect(
      addedMoreThanTheFeeRefusal(fee(callsIn([], { fallibleUnshieldedOffer: aPublicCoinToAPerson() })), call)
    ).toMatch(/public money/u);
    expect(addedMoreThanTheFeeRefusal(fee(callsIn([], { dustRegistered: true })), call)).toMatch(/register DUST/u);
    expect(addedMoreThanTheFeeRefusal(fee(callsIn([])), call)).toMatch(/nothing to pay the fee/u);
  });

  it('THE WINDOW SHOWS BOTH CHOICES THE PASSKEY APPROVES, AND A RECOVERY LISTS NO CALL AND NO RELAY FOR THE PAGE', async () => {
    const { a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    const keysOf = async (def: ActionDefinition, i: ActIntent) => (await def.shown(i)).map((l) => l.key);
    /* RED WHEN: going on without the service or paying the fee from the person's own wallet is not a line the passkey approves. */
    for (const keys of [
      await keysOf(recoveryAction(a.reach), raising()),
      await keysOf(recoveryAction(a.reach), carrying(raised)),
      await keysOf(approveProposalAction(anApprovalReach({ recovery: b.reach })), approving(raised))
    ]) {
      expect(keys).toEqual(
        expect.arrayContaining(['act.recovery.shown.without-the-service', 'act.recovery.shown.own-wallet'])
      );
      expect(keys.filter((k) => k.startsWith('act.upkeep.'))).toEqual([]);
    }
    /* RED WHEN: a recovery may ask the page to call the service or to relay a transaction. */
    const shape = ACT_INTENTS.recovery;
    expect(shape.calls).toEqual([{ method: 'POST', path: '/api/accounts/:record/fee' }]);
    expect('relays' in shape).toBe(false);
    expect(routeOf(shape, 'POST', '/api/accounts/acc_1/proposals/p/approve')).toBeNull();
    /* RED WHEN: the window or a refusal names words the wallet does not have. */
    const said =
      readFileSync(new URL('./recovery.ts', import.meta.url), 'utf8').match(
        /['`]act\.recovery\.[a-z.-]+['`]|why\('[a-z-]+'/gu
      ) ?? [];
    const keys = said.map((k) => (k.startsWith('why(') ? `act.recovery.why.${k.slice(5, -1)}` : k.slice(1, -1)));
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.filter((k) => WORDS[k] === undefined)).toEqual([]);
  });

  it('A RECOVERY IS REFUSED BEFORE THE WINDOW WITH NO WALLET ACCOUNT TO PAY ITS FEE, AND WITH A FILE NOT WHOLE', async () => {
    const def = recoveryAction(NEVER_REACHED);
    const { account: _none, ...noAccount } = HELD_HERE;
    /* RED WHEN: a recovery opens its window when nothing can pay its fee, or when a part of its file is missing. */
    expect((await def.check(raising(), noAccount))?.key).toBe('act.recovery.why.no-account');
    expect(await def.check(raising(), HELD_HERE)).toBeNull();
    const notWhole = intent('recovery', { ...BASE, step: 'carry', latest: LATEST_SECONDS, proposal: 'aa'.repeat(32) });
    expect((await def.check(notWhole, HELD_HERE))?.key).toBe('act.recovery.why.not-a-recovery');
    const kind = approveProposalAction(anApprovalReach());
    const noFile = intent('approve-proposal', { ...BASE, kind: 'recovery', proposal: 'aa'.repeat(32) });
    expect((await kind.check(noFile, noAccount))?.key).toBe('act.approve-proposal.why.not-a-proposal');
  });
  it("A RECOVERY APPROVED THROUGH THE ONE APPROVAL LISTS ITS OWN CHECKS, AND NO OTHER KIND'S CHECKS CHANGE", async () => {
    const { a } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    const def = approveProposalAction(anApprovalReach({ recovery: a.reach }));
    /* RED WHEN: a recovery's window lists the invitation or upkeep checks it never runs, or not the fee-only check it does run. */
    expect(def.checksFor!(approving(raised)).map((w) => w.key)).toEqual([
      'act.recovery.check.seat',
      'act.recovery.check.standing',
      'act.recovery.check.fee-only'
    ]);
    /* RED WHEN: another kind's window loses or changes its checks. */
    expect(def.checksFor!(intent('approve-proposal', { ...BASE, kind: 'add-signer', proposal: 'p' }))).toBe(def.checks);
    expect(def.checks.map((w) => w.key)).toEqual([
      'act.approve-proposal.check.seat',
      'act.approve-proposal.check.same',
      'act.approve-proposal.check.one-seat',
      'act.approve-proposal.check.chain',
      'act.upkeep.check.worked-out'
    ]);
  });

  it('THE WINDOW SAYS HOW MANY BATCHES THE RECOVERY GIVES UP, READ FROM THE CHAIN, AND THAT THIS WALLET HAS NOT CHECKED THEM', async () => {
    const { a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    /* RED WHEN: the window does not say how many anchored batches the recovery gives up, as this wallet reads the chain. */
    const given = { key: 'act.recovery.shown.given-up', values: { count: 1, seq: 0 }, from: 'wallet' };
    expect(await recoveryAction(a.reach).shown(raising())).toContainEqual(given);
    expect(await approveProposalAction(anApprovalReach({ recovery: b.reach })).shown(approving(raised))).toContainEqual(
      given
    );
    expect(await recoveryAction(a.reach).shown(carrying(raised))).toContainEqual(given);
    /* RED WHEN: a recovery's words claim no signer's device can check what is given up, when only this wallet has not checked it. */
    const words = Object.entries(WORDS)
      .filter(([k]) => k.startsWith('act.recovery.'))
      .map(([, v]) => v)
      .join(' ');
    expect(words).not.toMatch(/no signer's device|no device here|which no/u);
    expect(WORDS['act.recovery.shown.given-up']).toMatch(/this wallet has not checked/u);
  });

  it('A RECOVERY A REMOVAL OUTRAN IS NEITHER APPROVED NOR CARRIED OUT, AND NO FEE IS SPENT ON IT', async () => {
    const { chain, log, a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    chain.proposals.get(String(raised['proposal']))!.outrun = true;
    /* RED WHEN: a signer approves or carries out a recovery raised before a removal, paying a fee for a call the account refuses. */
    expect(
      await refusalOf(b.run(approveProposalAction(anApprovalReach({ recovery: b.reach })), approving(raised)))
    ).toBe('act.recovery.why.outrun');
    expect(await refusalOf(a.run(recoveryAction(a.reach), carrying(raised)))).toBe('act.recovery.why.outrun');
    expect(chain.sent).toEqual(['propose']);
    expect(log.filter((l) => l === 'own wallet sent')).toHaveLength(1);
  });

  it('A RECOVERY PAST ITS LAST TIME IS NEITHER APPROVED NOR CARRIED OUT, AND NO FEE IS SPENT ON IT', async () => {
    const { chain, log, a, b } = await stopped();
    const raised = await a.run(recoveryAction(a.reach), raising());
    chain.proposals.get(String(raised['proposal']))!.expired = true;
    /* RED WHEN: a signer approves or carries out a recovery the chain reads past its deadline, paying a fee for a refused call. */
    expect(
      await refusalOf(b.run(approveProposalAction(anApprovalReach({ recovery: b.reach })), approving(raised)))
    ).toBe('act.recovery.why.expired');
    expect(await refusalOf(a.run(recoveryAction(a.reach), carrying(raised)))).toBe('act.recovery.why.expired');
    expect(chain.sent).toEqual(['propose']);
    expect(log.filter((l) => l === 'own wallet sent')).toHaveLength(1);
  });

  it('A RAISE WHOSE CARRYING OUT IS REFUSED STILL HANDS THE PAGE ITS FILE, SALT AND ALL', async () => {
    const c = await aCompany();
    const chain = aChain(c);
    const log: string[] = [];
    const one = await aWallet(c, chain, A, log, { approvals: 1, carryFails: true });
    c.landed.push({
      head: 'ee'.repeat(32),
      seatBar: seatBarOf(HELD.approvals, null),
      tag: tagInATest(C.secret),
      height: c.landed.length + 1,
      at: 0
    });
    const told: Record<string, string | number> = {};
    expect(await refusalOf(one.run(recoveryAction(one.reach), raising(), told))).toBe('act.recovery.why.not-carried');
    /* RED WHEN: a raise the chain holds loses its salt because the carrying out after it was refused: nobody could then approve or carry it out. */
    expect(chain.sent).toEqual(['propose']);
    expect(String(told['salt'])).toMatch(HEX64);
    expect(told['proposal']).toBe([...chain.proposals.keys()][0]);
  });

  it('A WALLET WITH TOO LITTLE DUST FOR THE FEE IS TOLD SO, UNLESS A PAYER ALREADY HOLDS THE CALL', async () => {
    const c = await aCompany();
    const chain = aChain(c);
    const log: string[] = [];
    const poor = await aWallet(c, chain, A, log, { noDust: true, noPayer: true });
    c.landed.push({
      head: 'ee'.repeat(32),
      seatBar: seatBarOf(HELD.approvals, null),
      tag: tagInATest(C.secret),
      height: c.landed.length + 1,
      at: 0
    });
    /* RED WHEN: a wallet without the DUST for the fee is answered in the network's words, or anything is sent. */
    expect(await refusalOf(poor.run(recoveryAction(poor.reach), raising()))).toBe('act.recovery.why.no-dust');
    const asked = await aWallet(c, chain, A, log, { noDust: true });
    /* RED WHEN: a person whose call a payer was handed is told that nothing was sent, and raises a second one. */
    expect(await refusalOf(asked.run(recoveryAction(asked.reach), raising()))).toBe('act.recovery.why.may-be-sent');
    expect(chain.sent).toEqual([]);
    expect(log.filter((l) => l === 'own wallet sent' || l.startsWith('fee in'))).toEqual([]);
  });

  it("THE CHECKS READ THE LEDGER'S OWN TRANSACTIONS: A PUBLIC OFFER, A COIN OR A DUST REGISTRATION IS REFUSED", () => {
    const op = new ledger.ContractOperation();
    const nothing: ledger.AlignedValue = { value: [], alignment: [] };
    const ttl = new Date(Date.now() + 60_000);
    const oneCall = () =>
      ledger.Intent.new(ttl).addCall(
        new ledger.ContractCallPrototype(
          ACCOUNT,
          'approve',
          op,
          undefined,
          undefined,
          [],
          nothing,
          nothing,
          ledger.communicationCommitmentRandomness(),
          'k'
        )
      );
    const tx = (i: ReturnType<typeof oneCall>, coin?: ledger.UnprovenOffer) =>
      ledger.Transaction.fromParts('undeployed', coin, undefined, i);
    /* RED WHEN: one call to the account, as the ledger itself makes it, is not paid for. */
    expect(notOneCallRefusal(tx(oneCall()), ACCOUNT, 'approve')).toBeNull();
    const pub = oneCall();
    pub.guaranteedUnshieldedOffer = ledger.UnshieldedOffer.new(
      [],
      [{ value: 5n, owner: 'cd'.repeat(32), type: ledger.nativeToken().raw }],
      []
    );
    /* RED WHEN: a call the ledger reads as moving public money is paid for. */
    expect(notOneCallRefusal(tx(pub), ACCOUNT, 'approve')).toMatch(/public money/u);
    const keys = ledger.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(3));
    const coin = ledger.ZswapOffer.fromOutput(
      ledger.ZswapOutput.new(
        ledger.createShieldedCoinInfo(ledger.shieldedToken().raw, 10n),
        0,
        keys.coinPublicKey,
        keys.encryptionPublicKey
      ),
      ledger.shieldedToken().raw,
      10n
    );
    /* RED WHEN: a call the ledger reads as making a coin is paid for. */
    expect(notOneCallRefusal(tx(oneCall(), coin), ACCOUNT, 'approve')).toMatch(/coin/u);
    const reg = oneCall();
    reg.dustActions = new ledger.DustActions(
      'signature',
      'pre-proof',
      new Date(),
      [],
      [new ledger.DustRegistration('signature', ledger.signatureVerifyingKey(ledger.sampleSigningKey()), undefined, 0n)]
    );
    const registered = tx(reg);
    /* RED WHEN: a call or a fee the ledger reads as registering DUST is paid for. */
    expect(notOneCallRefusal(registered, ACCOUNT, 'approve')).toMatch(/DUST/u);
    const call = tx(oneCall());
    expect(addedMoreThanTheFeeRefusal({ originalTransaction: call, balancingTransaction: registered }, call)).toMatch(
      /make a call|register DUST/u
    );
  });
});
