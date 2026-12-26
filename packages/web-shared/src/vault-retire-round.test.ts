/** A vault's retire raised, approved and carried out from a device, over records sealed as the service keeps them; the
 * chain is a map of where each proposal stands and what the vault holds. */
import { pureCircuits } from 'vaults-contracts/account';
import type { Hex } from 'vaults-core/core/crypto.js';
import { sealTransferProposal, signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { adoptionRoundOf } from 'vaults-core/midnight/vault-start.js';
import { describe, expect, it } from 'vitest';

import { proposalsKeptInATest } from './a-vaults-start-proposals.test-support.js';
import { identityOfAChange, type RoundOnChain } from './governed-call-builder.js';
import { aWorkerAnswering } from './testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import {
  datedAt,
  eventsOfAPayment,
  inFlightInMemory,
  ownOnChain,
  paymentEvents,
  standIn,
  view
} from './vault-operation.test-support.js';
import { payPrivatelyFromCompanyVault } from './vault-pay-privately-and-merge.js';
import { aPrivatePaymentWithMerges } from './vault-pay-privately-and-merge.test-support.js';
import type { PaymentInFlight } from './vault-payment-in-flight.js';
import {
  approveRetireHere,
  carryRetireHere,
  retiredBy,
  type RetireDoors,
  retireFoundHere,
  retireGivesUpHere,
  retireRaisedHere
} from './vault-retire-round.js';

const VAULT = 'ab'.repeat(32) as Hex;
const OTHER_VAULT = 'cd'.repeat(32) as Hex;
const ACCOUNT = 'ac'.repeat(32);
const SEAT = '0b'.repeat(32) as Hex;

const TOKEN = '01'.repeat(32);

/** A one-off's record as the raising seat files it, naming the vault it pays from, under its identity on the chain. */
const aRunRecord = (vault: Hex, chainId: string, n: number, viewingKey = '44'.repeat(32) as Hex): SealedProposal => {
  const sealed = sealTransferProposal({
    accountId: 'acc_1',
    viewingKey,
    vault,
    summary: 'Pay once',
    oneOff: { id: `one_${n}`, version: 1 },
    change: { asset: '00'.repeat(32), amount: 1n, batchDigest: '00'.repeat(32) as Hex, salt: '11'.repeat(32) as Hex },
    proposedBy: 'ada'
  });
  const filed = signProposalFiling(
    'acc_1',
    {
      id: `prp_run${String(n).padStart(9, '0')}`,
      digest: 'dd'.repeat(32) as Hex,
      chainId: chainId as Hex,
      keyEpoch: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
      sealed
    },
    SEAT
  );
  return { ...filed, accountId: 'acc_1', status: 'open', approvalCount: 0 } as SealedProposal;
};

const aCompany = (
  over: {
    readonly needed?: number;
    readonly notes?: string[];
    readonly publicMoney?: boolean;
    readonly depositOnItsWay?: boolean;
    readonly readFails?: boolean;
    readonly proves?: (circuit: string) => boolean;
  } = {}
) => {
  const rounds = new Map<string, RoundOnChain>();
  const sent: string[] = [];
  const chain = {
    notes: over.notes ?? [],
    publicBalances: over.publicMoney === true ? [{ token: TOKEN, amount: '5' }] : [{ token: TOKEN, amount: '0' }],
    readFails: over.readFails === true,
    openRuns: [] as string[]
  };
  const kept = proposalsKeptInATest({
    signingSecret: SEAT,
    onRaise: (chainId) => {
      rounds.set(chainId, { held: 'open', approvals: 1, needed: over.needed ?? 2, approvedHere: true });
    }
  });
  const last: { tx?: string } = {};
  const made = { salt: (s: string) => s };
  const builder = aWorkerAnswering({
    proposalIdentity: async (change, salt) => identityOfAChange({ accountPure: pureCircuits }, change, made.salt(salt)),
    roundsOnChain: async (i) =>
      Object.fromEntries(i.chainIds.map((id) => [id, rounds.get(id) ?? { held: 'never', approvals: 0 }])),
    runsOutrun: async () => {
      if (chain.readFails) throw new Error('the indexer did not answer');
      return Object.fromEntries(chain.openRuns.map((id) => [id, 0]));
    },
    vaultOnChain: async () => {
      if (chain.readFails) throw new Error('the indexer did not answer');
      return {
        onChain: true,
        state: 's',
        notes: chain.notes,
        publicBalances: chain.publicBalances,
        notesFromThisBuild: true,
        everCreated: [],
        account: ACCOUNT,
        started: true,
        retired: false
      };
    },
    governedCall: async (i) => {
      sent.push(`build ${i.order.circuit}`);
      return { tx: i.order.circuit.toUpperCase() };
    },
    chainAtOneBlock: async () => ({
      blockHash: 'bh',
      vaultState: 'vs',
      zswapState: 'zs',
      parameters: 'pp',
      accountState: 'as'
    }),
    retire: async (i) => {
      sent.push(`build retire ${i.vault === VAULT && i.account === ACCOUNT}`);
      return { tx: `RETIRE ${i.proposal} ${i.salt}` };
    }
  });
  const toChain = async (tx: string, call: { kind: string; contract: string; circuit: string }) => {
    if (call.circuit === 'propose') return kept.takesRaise(tx);
    sent.push(`to the chain ${call.kind} ${call.contract === VAULT} ${call.circuit}`);
    if (call.circuit === 'approve') {
      for (const [chainId, r] of rounds)
        if (r.held === 'open') rounds.set(chainId, { ...r, approvals: r.approvals + 1, approvedHere: true });
      return;
    }
    const [, id] = tx.split(' ');
    rounds.set(id!, { ...rounds.get(id!)!, held: 'closed', closedBy: ['vaultGovernance'] });
    last.tx = tx;
  };
  const doors = standIn<RetireDoors>({
    ...(over.proves === undefined ? {} : { proves: over.proves }),
    sleep: async () => undefined,
    waitMs: 3,
    everyMs: 1,
    account: ACCOUNT,
    builder,
    proposals: kept.doors,
    me: { signerId: 'ada' },
    material: { signingSecret: SEAT },
    indexer: async () => ({ indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }),
    handOver: { path: 'chain', toChain },
    closedSent: async (id: string) => {
      sent.push(`written down ${id}`);
    },
    inFlight: {
      deposits: { get: async () => (over.depositOnItsWay === true ? {} : null) },
      payments: inFlightInMemory<PaymentInFlight>(),
      seatHere: async () => null
    }
  });
  return { doors, last, rounds, sent, kept, chain, made };
};

const NOTHING = { notes: 'none', public: 'none' };

describe('A VAULT RETIRED FROM THE DEVICE', () => {
  it('a vault holding money is raised and carried all the same', async () => {
    const cases: { notes?: string[]; publicMoney?: boolean }[] = [
      { notes: ['n1'] },
      { publicMoney: true },
      { notes: ['n1'], publicMoney: true }
    ];
    for (const over of cases) {
      const c = aCompany({ ...over, needed: 1 });
      /* RED WHEN: a retire is refused for money the vault holds, so anyone who pays a vault one token can block its retirement. */
      const { found } = await retireRaisedHere(c.doors, VAULT);
      /* RED WHEN: the carrying out refuses on holdings. */
      expect(await carryRetireHere(c.doors, { vault: VAULT, proposal: found.rec.id })).toEqual({
        state: 'carried-out',
        said: null
      });
      expect(c.sent.filter((x) => x.startsWith('to the chain'))).toEqual(['to the chain vault-retire true retire']);
    }
  });

  it("an approver is shown what the retire gives up, read on their own device: the vault's holdings and the runs open on it", async () => {
    const c = aCompany({ notes: ['n1'] });
    c.kept.kept.push(
      aRunRecord(VAULT, '0a'.repeat(32), 1),
      aRunRecord(VAULT, '0b'.repeat(32), 2),
      aRunRecord(OTHER_VAULT, '0c'.repeat(32), 3)
    );
    c.chain.openRuns = ['0a'.repeat(32), '0c'.repeat(32)];
    /* RED WHEN: a run closed on the chain, or a run of another vault, is counted among this vault's, or an open one of this vault is not. */
    expect(await retireGivesUpHere(c.doors, VAULT)).toEqual({ money: { notes: 'holds', public: 'none' }, openRuns: 1 });
    c.chain.notes = [];
    c.chain.openRuns = [];
    expect(await retireGivesUpHere(c.doors, VAULT)).toEqual({ money: NOTHING, openRuns: 0 });
    /* A run open on the chain whose record this device cannot open may be a run of this vault: not read, never counted as none. */
    const sealedElsewhere = aRunRecord(VAULT, '0d'.repeat(32), 4, '55'.repeat(32) as Hex);
    c.kept.kept.push(sealedElsewhere);
    c.chain.openRuns = ['0d'.repeat(32)];
    /* RED WHEN: a run whose record this device cannot open is passed over, so an approver is told no run is open on the vault. */
    expect((await retireGivesUpHere(c.doors, VAULT)).openRuns).toBeNull();
    c.chain.openRuns = ['0e'.repeat(32)];
    /* RED WHEN: a run open on the chain that no record here names is counted as another vault's. */
    expect((await retireGivesUpHere(c.doors, VAULT)).openRuns).toBeNull();
    c.chain.readFails = true;
    /* RED WHEN: holdings or runs that could not be read are shown as none, so an approver gives up money they were told was not there. */
    expect(await retireGivesUpHere(c.doors, VAULT)).toEqual({
      money: { notes: 'unread', public: 'unread' },
      openRuns: null
    });
  });

  it('a deposit kept on its way holds the retire back, and the refusal says what the press it names does', async () => {
    /* RED WHEN: a vault is retired while this device still has a deposit on its way, which would land in a retired vault. */
    await expect(retireRaisedHere(aCompany({ depositOnItsWay: true }).doors, VAULT)).rejects.toThrow(
      /Press Deposit on this vault: your wallet first says how that one ended/u
    );
  });

  describe('a payment this device sent and never saw end is settled by the retire itself', () => {
    const { order, setUp, heldChange, CHANGE, NOTE, PAID_IN, NOW } = aPrivatePaymentWithMerges();
    /** A payment handed over whose answer was lost, kept, and a retire of its vault on a chain that shows `seen` of it. */
    const kept = async (
      seen: {
        readonly refusedIn?: string;
        readonly landed?: boolean;
        readonly later?: number;
        readonly down?: boolean;
      },
      refusedWrite = false
    ) => {
      const t = await setUp();
      const lost = async () => {
        throw new Error('the connection dropped');
      };
      await payPrivatelyFromCompanyVault(t.doors({ payout: lost }), order()).catch(() => undefined);
      expect(t.kept.size).toBe(1);
      if (seen.landed === true) paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, CHANGE));
      if (seen.refusedIn !== undefined) ownOnChain.set('O', { of: 'refused', transactionHash: seen.refusedIn });
      const notes = seen.landed === true ? [heldChange] : [`h${NOTE.nonce.slice(1)}`];
      const at = NOW.getTime() + (seen.later ?? 0);
      const d = t.doors({}, datedAt(at, view({ heldByCommittee: true, started: true, notes })));
      const c = aCompany({ needed: 1 });
      const vaultOnChain: RetireDoors['builder']['vaultOnChain'] = async (i) => {
        if (seen.down === true) throw new Error('the indexer did not answer');
        return d.builder.vaultOnChain(i);
      };
      const { proposalIdentity, roundsOnChain, governedCall, chainAtOneBlock, retire, runsOutrun } = c.doors.builder;
      const doors: RetireDoors = {
        ...c.doors,
        me: d.me,
        signers: d.signers,
        records: (r) => {
          const store = d.records(r);
          if (!refusedWrite || r !== 'pool') return store;
          return new Proxy(store, {
            get: (of, key) =>
              key === 'put'
                ? async () => {
                    throw new Error('the service answered 500');
                  }
                : Reflect.get(of, key).bind(of)
          });
        },
        indexer: d.indexer,
        onChain: standIn<RetireDoors['onChain']>(d.onChain),
        builder: {
          ...c.doors.builder,
          ...d.builder,
          vaultOnChain,
          proposalIdentity,
          roundsOnChain,
          governedCall,
          chainAtOneBlock,
          runsOutrun,
          ...(retire === undefined ? {} : { retire })
        },
        inFlight: { deposits: { get: async () => null }, payments: d.inFlight, seatHere: d.seatHere }
      };
      return { t, c, doors };
    };
    const HOUR = 60 * 60_000;

    it('landed, it is written in the record and the vault is retired; refused, or past its end, it is let go and the vault is retired', async () => {
      for (const [seen, notes] of [
        [{ landed: true }, [{ ...CHANGE, createdIn: PAID_IN }]],
        [{ refusedIn: PAID_IN }, [NOTE]],
        [{ later: 3 * HOUR }, [NOTE]]
      ] as const) {
        const { t, c, doors } = await kept(seen);
        const { found } = await retireRaisedHere(doors, VAULT);
        /* RED WHEN: a payment whose end the chain shows holds the retire of its vault back, though no other press settles it. */
        expect(await carryRetireHere(doors, { vault: VAULT, proposal: found.rec.id })).toMatchObject({
          state: 'carried-out'
        });
        expect(c.sent).toContain('to the chain vault-retire true retire');
        /* RED WHEN: the payment is let go without what the chain shows of it written in the vault's record. */
        expect(await t.notesNow()).toEqual(notes);
        expect(t.kept.size).toBe(0);
      }
    });

    it('one that may still land, or that cannot be read or written down, holds the retire back, and no press of Pay is asked for', async () => {
      const cases: [Parameters<typeof kept>[0], boolean, RegExp][] = [
        [{}, false, /may still land until .*Press again in a minute.*After .*the retire goes on then\.$/su],
        [{ down: true }, false, /could not be read from the network or written.*Press again in a minute/su],
        [{ landed: true }, true, /could not be read from the network or written.*Press again in a minute/su]
      ];
      for (const [seen, refusedWrite, says] of cases) {
        const { t, c, doors } = await kept(seen, refusedWrite);
        const e: unknown = await retireRaisedHere(doors, VAULT).catch((x: unknown) => x);
        /* RED WHEN: a vault is retired while a payment out of it may still land, or its landing is not written down. */
        expect(String(e)).toMatch(says);
        /* RED WHEN: the person is sent to press Pay, which answers that the payment was made and settles nothing. */
        expect(String(e)).not.toMatch(/press pay/iu);
        expect(String(e)).not.toMatch(/answered 500|did not answer/u);
        expect([c.sent, t.kept.size]).toEqual([[], 1]);
      }
    });
  });

  it("is raised once, with the raiser's approval counted, waits for the rest, and is carried by the vault's own retire under the approved proposal and its salt", async () => {
    const c = aCompany({ needed: 2 });
    const { found } = await retireRaisedHere(c.doors, VAULT);
    expect(found.onChain).toMatchObject({ held: 'open', approvals: 1 });
    /* RED WHEN: pressing again raises a second retire beside the first. */
    const again = await retireRaisedHere(c.doors, VAULT);
    expect(again.found.rec.id).toBe(found.rec.id);
    expect(c.kept.kept).toHaveLength(1);
    const named = { vault: VAULT, proposal: found.rec.id };
    /* RED WHEN: a retire short of its approvals is sent, or anything at all is built for it. */
    c.sent.length = 0;
    expect(await carryRetireHere(c.doors, named)).toEqual({ state: 'waiting', said: null });
    expect(c.sent).toEqual([]);
    c.rounds.set(found.round.chainId, { ...c.rounds.get(found.round.chainId)!, approvals: 2 });
    expect(await carryRetireHere(c.doors, named)).toEqual({ state: 'carried-out', said: null });
    /* RED WHEN: the retire is sent another way than the vault's own call, through another contract, or under another proposal or salt. */
    expect(c.sent).toEqual([
      'build retire true',
      'to the chain vault-retire true retire',
      `written down ${found.rec.id}`
    ]);
    expect(c.last.tx).toBe(`RETIRE ${found.round.chainId} ${found.salt}`);
  });

  it("a seat's approval is sent once, and not again once the chain counts it", async () => {
    const c = aCompany({ needed: 3 });
    const { found } = await retireRaisedHere(c.doors, VAULT);
    const named = { vault: VAULT, proposal: found.rec.id };
    /* RED WHEN: a seat whose approval the chain already counts sends another, which the account refuses after its fee. */
    expect(await approveRetireHere(c.doors, named)).toBe('counted');
    c.rounds.set(found.round.chainId, { ...c.rounds.get(found.round.chainId)!, approvedHere: false });
    c.sent.length = 0;
    expect(await approveRetireHere(c.doors, named)).toBe('approved');
    expect(c.sent).toEqual(['build approve', 'to the chain account-call false approve']);
  });

  it('a record whose identity is not the retire this device makes from its vault and salt is never acted on', async () => {
    const c = aCompany();
    const { found } = await retireRaisedHere(c.doors, VAULT);
    /* The record's salt now makes another identity than the one the record was filed under. */
    c.made.salt = () => '99'.repeat(32);
    /* RED WHEN: a record's own identity is trusted instead of the one its vault and salt make, so a seat approves another proposal. */
    await expect(retireFoundHere(c.doors, { vault: VAULT, proposal: found.rec.id })).rejects.toThrow(
      /Do not approve it\./u
    );
  });

  it('a retired vault is adopted again only under a retire the chain shows carried out, never one open or withdrawn', async () => {
    const c = aCompany({ needed: 1 });
    const { found } = await retireRaisedHere(c.doors, VAULT);
    const named = { vault: VAULT, proposal: found.rec.id };
    /* RED WHEN: a vault is adopted again under a retire still open, whose adoption the account then makes from a proposal never carried. */
    await expect(retiredBy(c.doors, named)).rejects.toThrow(/does not show this retire carried out/u);
    c.rounds.set(found.round.chainId, { ...c.rounds.get(found.round.chainId)!, held: 'closed', closedBy: ['cancel'] });
    await expect(retiredBy(c.doors, named)).rejects.toThrow(/does not show this retire carried out/u);
    for (const closedBy of [['closeDeadProposal'], ['closeDeadProposal', 'vaultGovernance'], []]) {
      c.rounds.set(found.round.chainId, { ...c.rounds.get(found.round.chainId)!, held: 'closed', closedBy });
      /* RED WHEN: a retire closed because its time passed is taken as carried out: said done, or adopted again under. */
      await expect(retiredBy(c.doors, named)).rejects.toThrow(/does not show this retire carried out/u);
      await expect(carryRetireHere(c.doors, named)).rejects.toThrow(/closed this retire and does not show it carried/u);
      await expect(approveRetireHere(c.doors, named)).rejects.toThrow(
        /closed this retire and does not show it carried/u
      );
    }
    c.sent.length = 0;
    const next = await retireRaisedHere(c.doors, VAULT);
    /* RED WHEN: a retire the chain closed uncarried is carried on for good, so the vault can never be retired. */
    expect(next.found.rec.id).not.toBe(found.rec.id);
    /* RED WHEN: the service is not told the chain holds the raise, so it cannot write the retire down as carried out. */
    expect(c.kept.log).toContain(`told ${next.found.rec.id}`);
    c.rounds.set(found.round.chainId, {
      ...c.rounds.get(found.round.chainId)!,
      held: 'closed',
      closedBy: ['vaultGovernance']
    });
    expect(await retiredBy(c.doors, named)).toBe(found.round.chainId);
  });

  it('a vault is not adopted again under a retire whose adoption again the chain already closed, since the vault was retired again after it', async () => {
    const c = aCompany({ needed: 1 });
    const { found } = await retireRaisedHere(c.doors, VAULT);
    const named = { vault: VAULT, proposal: found.rec.id };
    c.rounds.set(found.round.chainId, {
      ...c.rounds.get(found.round.chainId)!,
      held: 'closed',
      closedBy: ['vaultGovernance']
    });
    const adoption = adoptionRoundOf(pureCircuits, VAULT, found.round.chainId).proposal.toLowerCase();
    c.rounds.set(adoption, { held: 'closed', approvals: 1, needed: 1, closedBy: ['adopt'] });
    /* RED WHEN: an adoption the account already carried out and closed is made again under an older retire, whose approvals the account never forgets. */
    await expect(retiredBy(c.doors, named)).rejects.toThrow(/retired again since this retire/u);
    c.rounds.set(adoption, { held: 'never', approvals: 0 });
    expect(await retiredBy(c.doors, named)).toBe(found.round.chainId);
  });

  it("a wallet that cannot yet send the vault's retire stops before anything is raised or sent, and says what clears it", async () => {
    const retire = aCompany({ proves: (circuit) => circuit !== 'retire' });
    /* RED WHEN: a retire is raised, and its approvals spent, from a wallet that can never prove the vault's retire that carries it out. */
    await expect(retireRaisedHere(retire.doors, VAULT)).rejects.toThrow(
      /^This wallet cannot retire this vault yet\. It needs an update first\. Nothing was sent\.$/u
    );
    expect([retire.sent, retire.kept.log]).toEqual([[], []]);
  });
});
