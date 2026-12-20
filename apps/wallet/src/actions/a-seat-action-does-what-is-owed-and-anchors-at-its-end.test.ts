import { intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { beforeEach, describe, expect, it } from 'vitest';

import { aDirectoryFiling } from '../../../../packages/web-shared/src/company-view.test-support.js';
import type { AnsweredCall } from '../../../../packages/web-shared/src/records-source.js';
import { inFlightInMemory } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { DepositInFlight } from '../../../../packages/web-shared/src/vault-private-deposit.js';
import { NOT_SEALED } from '../../../../packages/web-shared/src/vault-records-filed-again-here.js';
import { type Hex, signingPublicKeyOf } from '../../../../src/core/crypto.js';
import { SEALED_KEY_BYTES } from '../../../../src/midnight/on-chain-seal.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import {
  aChainServing,
  aCompanyKeyHere,
  aDirectorySeat,
  aDirectoryWith,
  aSignerAt,
  aSuperAdminWorkerListing,
  intent,
  nothingElse
} from './a-company-reach.test-support.js';
import {
  ACCOUNT,
  type AnchorOnTheWayInDoors,
  anOwedEntry,
  aRotation,
  aVaultOnChain,
  company,
  createVaultAction,
  type CtxOver,
  ctxWith,
  giveVaultKeysAction,
  givingReach,
  holdersOf,
  JOINER,
  KEYS_AFTER_THE_CHANGE,
  LABEL,
  LEAF,
  oneOffPaymentAction,
  privateDepositAction,
  reachWith,
  resetTheSteps,
  ROSTER_READS,
  rotationDoorsIn,
  SEAT,
  t,
  THE_WALLETS_BUILDER,
  theActionsReach,
  UPKEEP,
  upkeepSteps,
  VAULTS,
  viewOfTheStep,
  withItsView
} from './a-seat-action-over-its-shared-steps.test-support.js';
import { type StepContext, StepRefused } from './definition.js';
import { ActionStopped } from './run.js';
import { callOf, NO_VIEW_OPENED } from './step-views.test-support.js';

/**
 * Every seat action first does what the company is owed of its seat (a key change, a roster followed) and ends by
 * filing, giving vault secrets and anchoring; the shared steps are stood in, so their order and arguments are tried.
 */

beforeEach(resetTheSteps);

const whyRefused = (e: unknown): string | null => (e instanceof StepRefused ? e.words.key : null);

const leavingOf = async (doors: AnchorOnTheWayInDoors) => {
  if (doors.leaving === undefined) throw new Error('the anchor was handed no read of who is leaving');
  return doors.leaving();
};

const readsRounds = (records: object): records is { roundsOnChain(chainIds: readonly string[]): Promise<unknown> } =>
  'roundsOnChain' in records && typeof records.roundsOnChain === 'function';

describe('every seat action starts with what the company is owed of its seat and ends by anchoring', () => {
  it('runs the owed upkeep before the action seals anything, and the anchor last', () => {
    const vaults = theActionsReach;
    const titles = (steps: readonly { title: { key: string } }[]) => steps.map((s) => s.title.key);
    /* RED WHEN: a company whose key is owed a change refuses the action at its first seal, before the change is made, so it is never made. */
    expect(titles(giveVaultKeysAction(vaults).steps(intent('give-vault-keys', {})))).toEqual([
      'act.upkeep.step.first',
      'act.give-vault-keys.step.entry',
      'act.give-vault-keys.step.offer',
      'act.upkeep.step.last'
    ]);
    /* RED WHEN: the vault is created without what it filed being anchored at its end. */
    expect(titles(createVaultAction(vaults).steps(intent('create-vault', {})))).toEqual([
      'act.upkeep.step.first',
      'act.create-vault.step.entry',
      'act.create-vault.step.offer',
      'act.create-vault.step.start',
      'act.upkeep.step.last'
    ]);
    expect(
      titles(
        privateDepositAction({ ...vaults, balance: nothingElse('balancing a deposit') }).steps(
          intent('private-deposit', {})
        )
      )
    ).toEqual([
      'act.private-deposit.step.seat',
      'act.upkeep.step.first',
      'act.private-deposit.step.deposit',
      'act.upkeep.step.last'
    ]);
    /* RED WHEN: a one-off payment is raised before the owed upkeep, or ends without what it filed being anchored. */
    expect(titles(oneOffPaymentAction(vaults).steps(intent('one-off-payment', {})))).toEqual([
      'act.one-off-payment.step.seat',
      'act.upkeep.step.first',
      'act.one-off-payment.step.raise',
      'act.one-off-payment.step.charge',
      'act.one-off-payment.step.pay',
      'act.upkeep.step.last'
    ]);
  });

  it("lists, before the passkey, everything the upkeep may do, as the action's own account of it", async () => {
    const vaults = { ...theActionsReach, chain: () => aChainServing({ holders: async () => holdersOf([]) }) };
    const fields = { record: 'acc_1', company: LABEL, account: ACCOUNT };
    for (const action of [giveVaultKeysAction(vaults), createVaultAction(vaults)]) {
      const shown = await action.shown(intent('create-vault', fields));
      /* RED WHEN: a rotation, a roster filing, a vault's records filed again or an anchor is done in the window without being listed before the passkey, or is marked as something this wallet read or only the page says. */
      for (const line of ['may', 'rotation', 'roster', 'vaults', 'secrets', 'policies', 'anchor'])
        expect(shown, line).toContainEqual({ key: `act.upkeep.shown.${line}`, from: 'action' });
      /* RED WHEN: the window says the action is done before the upkeep it also runs is listed. */
      expect(shown.findIndex((l) => l.key === 'act.upkeep.shown.anchor')).toBeLessThan(
        shown.findIndex((l) => l.key.endsWith('.shown.nothing-else'))
      );
      expect(action.checks).toContainEqual({ key: 'act.upkeep.check.worked-out' });
    }
  });
});

describe("the head changes the company's key first, then follows the roster, all on the wallet's own reads", () => {
  it('changes the key before it follows the roster, and reads the company again once the key changed', async () => {
    t.rotated = [{ state: 'rotated', epoch: 1, version: 4 }];
    const followed: { doors?: Parameters<typeof t.roster>[0] } = {};
    t.roster = async (d) => {
      followed.doors = d;
      return 3;
    };
    const after = reachWith({ companyKeys: aCompanyKeyHere() });
    const c = company([reachWith(), after]);
    const { ctx, told } = ctxWith('give-vault-keys');
    await upkeepSteps(c.doors, {}).first.run(ctx);
    /* RED WHEN: the roster is sealed under the key a removed signer held, because it is followed before the key is changed. */
    expect(t.order).toEqual(['rotate', 'roster']);
    /* RED WHEN: the action goes on with the company read before its key changed, so every later seal refuses: it is read again once the key changed, and again for the action's own steps since the roster was filed. */
    expect(c.renewed).toEqual([1, 2]);
    /* RED WHEN: the roster is sealed with the keys read before the change rather than read again after it. */
    expect(followed.doors?.companyKeys).toBe(KEYS_AFTER_THE_CHANGE);
    expect(followed.doors?.reads).toBe(ROSTER_READS);
    expect(told).toEqual({ upkeep: UPKEEP.done });
  });

  /* RED WHEN: an offer of vault keys the fold refused is dropped, so the upkeep says done while that seat can sign for no vault. */
  it('names each offer of vault keys the fold refused, seat and why, and tells the page what is left', async () => {
    t.roster = async () => ({
      changed: false,
      refused: [{ seat: 'cd'.repeat(32), why: 'the offer is refused: it does not open.' }]
    });
    const { ctx, told } = ctxWith('give-vault-keys');
    const shown: unknown[] = [];
    await upkeepSteps(company().doors, {}).first.run(
      Object.assign(ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    expect(told).toEqual({ upkeep: UPKEEP.partial });
    expect(shown).toEqual([
      {
        key: 'act.upkeep.left.vault-keys-refused',
        values: { offers: `seat ${'cd'.repeat(32)}: the offer is refused: it does not open.` }
      }
    ]);
  });

  /* RED WHEN: a seat the account holds whose rights this wallet cannot read is counted on no vault without anybody being told which seat, or how it clears. */
  it('names each seat the account holds whose rights this wallet cannot read yet', async () => {
    const reach = reachWith({
      holders: async () => holdersOf([LEAF, JOINER], VAULTS),
      roster: async () => ({
        ...acmeAccountOf('acc_1', [aSignerAt('s1', LEAF), aSignerAt('s2', JOINER)], ACCOUNT, LABEL),
        notBelieved: [],
        refused: []
      }),
      judges: {
        ...reachWith().judges,
        directoryHereFor: () => async () => aDirectoryWith(LABEL, [aDirectorySeat(LEAF, { rights: { every: true } })])
      }
    });
    const { ctx, told } = ctxWith('give-vault-keys');
    const shown: unknown[] = [];
    await upkeepSteps(company([reach]).doors, {}).first.run(
      Object.assign(ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    expect(shown).toEqual([{ key: 'act.upkeep.left.seat-rights-unread', values: { seats: JOINER } }]);
    expect(told).toEqual({ upkeep: UPKEEP.done });
  });

  it('anchors first a change of the key that waits on its own anchor, then changes it', async () => {
    t.rotated = [
      { state: 'waits', why: "a change of the company's key is filed and not yet anchored" },
      { state: 'not-needed' }
    ];
    const { ctx } = ctxWith('create-vault');
    await upkeepSteps(company().doors, {}).first.run(ctx);
    /* RED WHEN: a company whose last change of its key is filed and never anchored stays paused, since no action anchors it before sealing. */
    expect(t.order).toEqual(['rotate', 'anchor', 'rotate', 'roster']);
  });

  it('reads the company again before the action seals, whenever it anchored or filed, even when the key could not then be changed', async () => {
    t.rotated = [
      { state: 'waits', why: 'the retirement of the leaving seat is filed and not yet anchored' },
      new Error('the service refused the change')
    ];
    const c = company();
    const { ctx, told } = ctxWith('create-vault');
    await upkeepSteps(c.doors, {}).first.run(ctx);
    expect(t.order).toEqual(['rotate', 'anchor', 'rotate', 'roster']);
    /* RED WHEN: a retirement anchored here, with no change of the key after it, leaves the action sealing with the company read before, which is not paused, so a removed signer reads what it seals. */
    expect(c.renewed).toHaveLength(1);
    expect(told).toEqual({ upkeep: UPKEEP.partial });
    t.order = [];
    t.rotated = [
      { state: 'waits', why: 'the retirement of the leaving seat is filed and not yet anchored' },
      { state: 'not-rotated', why: 'this seat could not open its own copy of the new key' }
    ];
    const refused = company();
    await upkeepSteps(refused.doors, {}).first.run(ctxWith('create-vault').ctx);
    /* RED WHEN: the anchor alone, with the change of the key refused for its own reason, does not have the company read again before the action seals. */
    expect(refused.renewed).toHaveLength(1);
    const quiet = company();
    await upkeepSteps(quiet.doors, {}).first.run(ctxWith('create-vault').ctx);
    /* RED WHEN: a step that anchored and filed nothing reads the whole company again for no reason. */
    expect(quiet.renewed).toEqual([]);
  });

  it("makes the change from the seat in the saved keys and the company key this wallet derives, never the page's", async () => {
    const { ctx, calls } = ctxWith('give-vault-keys', {
      answer: (_m, p) =>
        p === '/api/accounts/acc_1/people'
          ? { status: 200, body: { people: [] } }
          : p === '/api/accounts/acc_1'
            ? { status: 200, body: { id: 'acc_1', pendingSigners: [{ sealed: { box: 1 } }] } }
            : undefined
    });
    const seats: (string | undefined)[] = [];
    const opened: string[] = [];
    const reach = withItsView(
      reachWith({
        builder: {
          ...THE_WALLETS_BUILDER,
          roundsOnChain: async (q) => {
            seats.push(q.seat);
            return {};
          }
        },
        ownPayKey: (sealed) => {
          opened.push(sealed);
          return '33'.repeat(32);
        }
      }),
      ctx
    );
    const doors = await rotationDoorsIn(reach);
    /* RED WHEN: the change is signed with material the page handed over rather than the seat the saved keys hold. */
    expect(doors.material).toEqual({ signingSecret: SEAT.signingSecret });
    /* RED WHEN: where a proposal stands is read without this wallet's seat, so whether its approval is already counted is never said. */
    const { records } = doors;
    if (!readsRounds(records)) throw new Error('the doors read no proposal rounds');
    await records.roundsOnChain(['ab'.repeat(32)]);
    expect(seats).toEqual([SEAT.signingSecret]);
    /* RED WHEN: the pay key the change is made under is opened by anything but this wallet's own seat's pay-key opener. */
    const copy = { seat: reach.leaf, sealed: `01${'00'.repeat(SEALED_KEY_BYTES - 1)}` as Hex };
    expect(await doors.payKeyOpened(copy, false)).toBe('33'.repeat(32));
    expect(opened).toEqual([copy.sealed]);
    expect(await doors.served()).toBe('22'.repeat(32));
    expect(await doors.waiting!()).toEqual([{ box: 1 }]);
    const before = calls.filter((c) => c === 'GET /api/accounts/acc_1').length;
    await doors.admitted!();
    await doors.admitted!();
    /* RED WHEN: the step reads the company's account more than once through its one view. */
    expect(calls.filter((c) => c === 'GET /api/accounts/acc_1').length - before).toBe(0);
    reach.stepView.again('the company key was changed');
    await doors.admitted!();
    /* RED WHEN: who the roster admitted is read from before a change of the key rather than afresh through the step's new view. */
    expect(calls.filter((c) => c === 'GET /api/accounts/acc_1').length - before).toBe(1);
    await doors.file(aRotation(), 4);
    expect(t.order).toContain('filed the change 4');
    /* RED WHEN: the waiting answers are read on a route the action does not list, so the page could answer anything. */
    for (const c of calls)
      expect(routeOf(intentShapeOf('give-vault-keys')!, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
  });

  it('files the owed directory entry the saved keys hold before a deposit, and nothing when none is held', async () => {
    const owed = anOwedEntry();
    const held = ctxWith('private-deposit', { owed });
    await upkeepSteps(company().doors, {}, { ownEntry: true }).first.run(held.ctx);
    /* RED WHEN: a seat whose entry the directory never took is left unentered, so no device believes it. */
    expect(t.owedFiled).toEqual([owed]);
    expect(held.keysNow()['directoryEntriesOwed']).toEqual({});
    t.owedFiled = [];
    await upkeepSteps(company().doors, {}, { ownEntry: true }).first.run(ctxWith('private-deposit').ctx);
    expect(t.owedFiled).toEqual([]);
  });
});

describe('a private deposit made after the head filed something', () => {
  it('is made on the company read again after the head, never refused for the read the head let go', async () => {
    t.roster = async () => 3;
    let reads = 0;
    const action = privateDepositAction({
      ...theActionsReach,
      balance: nothingElse('balancing a deposit'),
      kept: () => ({ inFlight: inFlightInMemory<DepositInFlight>() }),
      reachFor: async () => {
        reads += 1;
        return reachWith();
      }
    });
    const { ctx } = ctxWith('private-deposit');
    const fields = {
      record: 'acc_1',
      company: LABEL,
      account: ACCOUNT,
      vault: VAULTS[0]!,
      token: '9b'.repeat(32),
      amount: '5'
    };
    (ctx as { intent: unknown }).intent = { name: 'private-deposit', fields };
    const steps = action.steps(ctx.intent);
    for (const s of steps.slice(0, 3)) await s.run(ctx);
    /* RED WHEN: the deposit step finds the company the head let go of and refuses, so a deposit after any upkeep is never made. */
    expect(t.order).toEqual(['rotate', 'roster', 'deposit']);
    /* RED WHEN: the deposit is made on the company as read before the head filed, not read again after it. */
    expect(reads).toBe(2);
  });
});

describe('the tail finishes a change of a vault secret that stopped part way, and raises, approves and refuses nothing', () => {
  it("finishes each vault's change after filing the vaults again and before giving their secrets, only as a finish", async () => {
    t.change = [
      { vault: VAULTS[0], did: ['copies written'], state: 'rotated' },
      { vault: VAULTS[1], did: [], state: 'not-owed' }
    ];
    const { ctx, told } = ctxWith('private-deposit');
    await upkeepSteps(company().doors, {}).last.run(ctx);
    /* RED WHEN: the upkeep raises or approves a vault secret's run, which only a person's press may do. */
    expect(t.changed.map((x) => x.may)).toEqual(['finish']);
    /* RED WHEN: a change stopped after its secret was set waits for a press, though the upkeep can finish it. */
    const at = t.order.indexOf('finish');
    expect(at).toBeGreaterThan(Math.max(...t.order.map((x, index) => (x.startsWith('refile') ? index : -1))));
    expect(at).toBeLessThan(t.order.indexOf('anchor'));
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
  });

  it('finishes an owed change and gives the secret of a vault the company retired, even with no vault adopted', async () => {
    const RETIRED = 'd9'.repeat(32);
    t.retired = [RETIRED];
    const only = givingReach('admin', {
      holders: async () => holdersOf([LEAF, JOINER], [])
    });
    const { ctx } = ctxWith('private-deposit');
    await upkeepSteps(company([only]).doors, {}).last.run(ctx);
    /*
     * RED WHEN: a company whose only vaults are retired has a secret change left half done, every payout from the vault
     * refused until its copies are written, or its secret never given to the seats that lack it, so a leaver strands it.
     */
    expect(t.changed.map((x) => x.may)).toEqual(['finish']);
    expect(t.gives.map((g) => g.vaultIds)).toEqual([[RETIRED]]);
  });

  it('passes over a retired vault that never held private money, so the upkeep is not left partial for it', async () => {
    const FUNDED = 'd9'.repeat(32);
    const NEVER = 'da'.repeat(32);
    t.retired = [FUNDED, NEVER];
    const held = new Map([
      [FUNDED, ['n1']],
      [NEVER, []]
    ]);
    const base = givingReach('admin', {
      holders: async () => holdersOf([LEAF, JOINER], [])
    });
    const read = (q: { vault: string }) =>
      aVaultOnChain({ notes: held.get(q.vault), publicBalances: [], nonceCommitment: '00'.repeat(32), started: false });
    const only = { ...base, builder: { ...base.builder, vaultOnChain: async (q: { vault: string }) => read(q) } };
    /* The give answers as the real one does for a vault that was never started: no secret is filed, so there is none to give. */
    t.give = async (input) => {
      if (input.vaultIds[0] === NEVER)
        throw new Error(`vault ${NEVER} has no nonce secret filed, so there is no copy to give`);
      return { given: input.vaultIds, had: [], skipped: [] };
    };
    const { ctx, told } = ctxWith('private-deposit');
    await upkeepSteps(company([only]).doors, {}).last.run(ctx);
    /* RED WHEN: every action of a company that once retired a never-started vault is told as partial, for a secret that never was. */
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
    expect(t.gives.map((g) => g.vaultIds)).toEqual([[FUNDED]]);
  });

  it('finishes the half-written secret change of a retired vault holding only public money, and gives its secret', async () => {
    const HALF = 'db'.repeat(32);
    t.retired = [HALF];
    const base = givingReach('admin', {
      holders: async () => holdersOf([LEAF, JOINER], [])
    });
    /* The chain holds the vault's new secret and not yet every sealed copy of it, so the vault is not started. */
    const read = aVaultOnChain({
      notes: [],
      publicBalances: [{ token: '01'.repeat(32), amount: '5' }],
      nonceCommitment: 'ab'.repeat(32),
      started: false
    });
    let reads = 0;
    const only = {
      ...base,
      builder: {
        ...base.builder,
        vaultOnChain: async () => {
          reads += 1;
          return read;
        }
      }
    };
    const { ctx } = ctxWith('private-deposit');
    await upkeepSteps(company([only]).doors, {}).last.run(ctx);
    /*
     * RED WHEN: a vault retired while its secret change was half written, holding public money and no notes, is passed
     * over, so no device writes the copies left and every public payout from it is refused.
     */
    expect(t.changed.map((x) => x.may)).toEqual(['finish']);
    expect(t.gives.map((g) => g.vaultIds)).toEqual([[HALF]]);
    /* RED WHEN: the change of the vault secrets is not handed the step's read of the retired vaults, so it reads them all again. */
    expect(t.changed.map((x) => x.o)).toEqual([{ retired: [HALF] }]);
    expect(reads).toBe(1);
  });

  it("a list of retired vaults that cannot be read leaves the upkeep partial and holds back no adopted vault's change", async () => {
    const unread = reachWith({
      builder: {
        ...THE_WALLETS_BUILDER,
        superAdmins: aSuperAdminWorkerListing(() => {
          throw new Error('the indexer did not answer');
        })
      }
    });
    const { ctx, told } = ctxWith('private-deposit');
    await upkeepSteps(company([unread]).doors, {}).last.run(ctx);
    /* RED WHEN: a retired list that could not be read stops the adopted vaults' owed changes too, or is told as all done. */
    expect(t.changed).toEqual([{ may: 'finish', o: { retired: [] } }]);
    expect(told).toMatchObject({ upkeep: UPKEEP.partial });
  });

  it('a vault still owed its change leaves the upkeep partial and refuses nothing', async () => {
    t.change = [{ vault: VAULTS[0], did: [], state: 'owed', why: 'a signer who stays changes it by pressing' }];
    const { ctx, told } = ctxWith('private-deposit');
    /* RED WHEN: a change the upkeep cannot finish stops the action, or is told as all done. */
    await expect(upkeepSteps(company().doors, {}).last.run(ctx)).resolves.toBeUndefined();
    expect(told).toEqual({ upkeep: UPKEEP.partial, anchored: 2 });
  });
});

describe("the anchor in the wallet is told who is leaving, on the wallet's own reads", () => {
  it('hands the anchor who is leaving, and an unread read leaves the upkeep partial without stopping the anchor', async () => {
    t.onTheWayIn = async (doors) => {
      t.order.push(`leaving ${[...(await leavingOf(doors)).boundaries.keys()].join()}`);
      return { anchored: 2, head: '00' };
    };
    const { ctx, told } = ctxWith('private-deposit');
    await upkeepSteps(company().doors, {}).last.run(ctx);
    /* RED WHEN: the anchor in the wallet is not told of an approved removal, so it anchors what the leaver filed past the boundary. */
    expect(t.order).toContain(`leaving ${'ee'.repeat(32)}`);
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
    t.leavingRead = false;
    const again = ctxWith('private-deposit');
    const shown: unknown[] = [];
    await upkeepSteps(company().doors, {}).last.run(
      Object.assign(again.ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    /* RED WHEN: who is leaving went unread and the upkeep still reads as done in full. */
    expect(again.told).toEqual({ upkeep: UPKEEP.partial, anchored: 2 });
    /* RED WHEN: the person is not told why the upkeep was left partial, or told it once for each read the anchor made. */
    expect(shown).toEqual([
      { key: 'act.upkeep.left.leaving-unread', values: { why: 'the seat bar of the company was not read' } }
    ]);
  });

  it('a read of who is leaving that failed in the head is never said as a refused offer of vault keys', async () => {
    t.rotated = [{ state: 'filed-not-anchored' }];
    t.leavingRead = false;
    t.onTheWayIn = async (doors) => {
      await leavingOf(doors);
      return { anchored: 2, head: '00' };
    };
    const shown: unknown[] = [];
    const { ctx } = ctxWith('create-vault');
    await upkeepSteps(company().doors, {}).first.run(
      Object.assign(ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    /* RED WHEN: a failed read of who is leaving tells the person seats cannot sign for any vault and to give their keys again. */
    expect(shown).not.toContainEqual(expect.objectContaining({ key: 'act.upkeep.left.vault-keys-refused' }));
    expect(shown).toContainEqual({
      key: 'act.upkeep.left.leaving-unread',
      values: { why: 'the seat bar of the company was not read' }
    });
  });
});

describe("the tail seals the company's newest pay key to every seat owed it, before the anchor", () => {
  it("seals after giving the vaults' secrets and before the policies and the anchor, and is done when none is owed", async () => {
    t.payKey = [];
    const { ctx, told } = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach()]).doors, {}).last.run(ctx);
    /* RED WHEN: a signer seated since the last seal never gets the pay key on the chain from a seat's upkeep. */
    const at = t.order.indexOf('pay key');
    expect(at).toBeGreaterThan(Math.max(...t.order.map((x, i) => (x.startsWith('give') ? i : -1))));
    expect(at).toBeLessThan(t.order.indexOf('reseal'));
    expect(told).toStrictEqual({ upkeep: UPKEEP.done, anchored: 2 });
  });

  it("sends each seal from the person's own wallet, its fee only paid, and never through the service", async () => {
    t.payKey = [JOINER];
    const sent: unknown[] = [];
    const { ctx, calls, told } = ctxWith('admit-signer');
    const reach = givingReach('admin', {
      builder: { ...THE_WALLETS_BUILDER, sealToSeat: async () => 'sealed-tx' },
      handOver: {
        path: 'service',
        fallback: {
          toChain: async (tx, call) => {
            sent.push([tx, call]);
          },
          fellBack: () => undefined,
          taken: () => false
        }
      }
    });
    await upkeepSteps(company([withItsView(reach, ctx)]).doors, {}).last.run(ctx);
    /* RED WHEN: a seal of the pay key is handed to the service to send, where only the wallet sends. */
    expect(sent).toStrictEqual([['sealed-tx', { kind: 'account-call', contract: ACCOUNT, circuit: 'sealToSeat' }]]);
    expect(calls.filter((c) => c.endsWith('/proven'))).toStrictEqual([]);
    expect(told.upkeep).toBe(UPKEEP.done);
  });

  it('a seal owed where the wallet reaches no way to send it itself is left, and nothing goes through the service', async () => {
    t.payKey = [JOINER];
    const { ctx, calls, told } = ctxWith('admit-signer');
    const reach = givingReach('admin', { builder: { ...THE_WALLETS_BUILDER, sealToSeat: async () => 'sealed-tx' } });
    await upkeepSteps(company([withItsView(reach, ctx)]).doors, {}).last.run(ctx);
    /* RED WHEN: a seal with no way from the wallet falls back to the service, or reads as done. */
    expect(calls.filter((c) => c.endsWith('/proven'))).toStrictEqual([]);
    expect(told.upkeep).toBe(UPKEEP.partial);
  });

  it('one seal refused leaves the next seat sealed, the upkeep partial, and names the seat whose seal is owed', async () => {
    const OTHER = 'cd'.repeat(32);
    t.payKey = [JOINER, OTHER];
    const sent: unknown[] = [];
    const shown: unknown[] = [];
    const { ctx, told } = ctxWith('admit-signer');
    Object.assign(ctx, {
      show: (w: unknown) => {
        shown.push(w);
      }
    });
    const reach = givingReach('admin', {
      builder: { ...THE_WALLETS_BUILDER, sealToSeat: async ({ wrap }) => `tx-${wrap.recipient}` },
      handOver: {
        path: 'chain',
        toChain: async (tx) => {
          if (tx === `tx-${JOINER}`) throw new Error('the fee was not paid');
          sent.push(tx);
        }
      }
    });
    await upkeepSteps(company([withItsView(reach, ctx)]).doors, {}).last.run(ctx);
    /* RED WHEN: one refused seal stops the seals after it, or the seat still owed its seal is not named. */
    expect(sent).toStrictEqual([`tx-${OTHER}`]);
    expect(shown).toContainEqual({
      key: 'act.upkeep.left.pay-key-not-sealed',
      values: { seats: `${JOINER}: the fee was not paid` }
    });
    expect(told.upkeep).toBe(UPKEEP.partial);
  });

  it('a seat that holds no newest pay key seals nothing, and the upkeep is left partial saying so', async () => {
    t.payKey = 'not-held';
    const shown: unknown[] = [];
    const { ctx, told } = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach()]).doors, {}).last.run(
      Object.assign(ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    /* RED WHEN: an upkeep that sealed nothing for lack of the newest key reads as done. */
    expect(shown).toContainEqual({ key: 'act.upkeep.left.pay-key-not-held' });
    expect(told).toStrictEqual({ upkeep: UPKEEP.partial, anchored: 2 });
  });

  it('a seal that fails leaves the upkeep partial and still anchors', async () => {
    t.payKey = new Error('the seal did not reach the chain');
    const { ctx, told } = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach()]).doors, {}).last.run(ctx);
    /* RED WHEN: a pay key left unsealed reads as done, so the person is not told the upkeep is owed again. */
    expect(t.order.indexOf('anchor')).toBeGreaterThan(t.order.indexOf('pay key'));
    expect(told).toStrictEqual({ upkeep: UPKEEP.partial, anchored: 2 });
  });
});

describe('the tail seals each spending policy in force again to the signers seated since, before the anchor', () => {
  it("seals after giving the vaults' secrets and before the anchor, as this seat, with the company's keys and a filing door", async () => {
    t.resealed = { sealed: ['p1'], refused: [], skipped: [], owed: [], notThisSeat: false };
    const { ctx, told } = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach()]).doors, {}).last.run(ctx);
    /* RED WHEN: a signer admitted by the act is never sealed into the vault's spending policy, so they can never raise or approve a run from it. */
    expect(t.order.indexOf('reseal')).toBeGreaterThan(
      Math.max(...t.order.map((x, at) => (x.startsWith('give') ? at : -1)))
    );
    expect(t.order.indexOf('reseal')).toBeLessThan(t.order.indexOf('anchor'));
    expect(t.resealDoors).toMatchObject({ accountId: 'acc_1', filingKey: signingPublicKeyOf(SEAT.signingSecret) });
    expect(typeof t.resealDoors?.records.spendingPolicies?.file).toBe('function');
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
  });

  it('says each policy it could not seal again and leaves the upkeep partial, refusing nothing', async () => {
    t.resealed = {
      sealed: [],
      refused: [{ id: 'p1', why: 'version 2 is already filed' }],
      skipped: [],
      owed: [],
      notThisSeat: false
    };
    const shown: unknown[] = [];
    const { ctx, told } = ctxWith('admit-signer');
    await expect(
      upkeepSteps(company([givingReach()]).doors, {}).last.run(
        Object.assign(ctx, {
          show: (w: unknown) => {
            shown.push(w);
          }
        })
      )
    ).resolves.toBeUndefined();
    /* RED WHEN: a policy left unsealed to a signer who stays is hidden, or the upkeep reads as all done. */
    expect(shown).toContainEqual({
      key: 'act.upkeep.left.policies-not-sealed',
      values: { policies: 'p1: version 2 is already filed' }
    });
    expect(told).toEqual({ upkeep: UPKEEP.partial, anchored: 2 });
    t.resealed = new Error('the service did not answer');
    shown.length = 0;
    const again = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach()]).doors, {}).last.run(
      Object.assign(again.ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    /* RED WHEN: a re-seal that failed outright is swallowed, so nobody learns a policy was not sealed again. */
    expect(shown).toContainEqual({
      key: 'act.upkeep.left.policies-not-sealed',
      values: { policies: 'the service did not answer' }
    });
    expect(again.told).toMatchObject({ upkeep: UPKEEP.partial });
  });

  it('a seat that may not set a policy seals none, reads as done when nothing is owed, and names each policy owed', async () => {
    const { ctx, told } = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach('approver')]).doors, {}).last.run(ctx);
    /* RED WHEN: every action of a seat that may not set policies reads as left partial for a re-seal nobody owes. */
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
    t.resealed = { sealed: [], refused: [], skipped: [], owed: ['p1'], notThisSeat: true };
    const shown: unknown[] = [];
    const again = ctxWith('admit-signer');
    await upkeepSteps(company([givingReach('approver')]).doors, {}).last.run(
      Object.assign(again.ctx, {
        show: (w: unknown) => {
          shown.push(w);
        }
      })
    );
    /* RED WHEN: a signer seated since cannot read a policy and the seat that cannot seal it again says nothing of it. */
    expect(shown).toContainEqual({ key: 'act.upkeep.left.policies-owed', values: { policies: 'p1' } });
    expect(again.told).toMatchObject({ upkeep: UPKEEP.partial });
  });
});

describe('the upkeep says what it could not do, and stops only for what the page must be told', () => {
  it('says what is still owed when this seat may not anchor, or a vault was not filed again for a signer seated since', async () => {
    const outcomes: unknown[] = [];
    for (const [onTheWayIn, notes] of [
      [{ waits: 'this-seat-does-not-anchor' }, { of: 'as-filed', notes: [], unexplained: 0, said: [] }],
      [
        { anchored: 1, head: '00' },
        {
          of: 'as-filed',
          notes: [],
          unexplained: 0,
          said: ['a record is still sealed to fewer signers than the directory seats'],
          unsealed: [NOT_SEALED.notFiledFailed]
        }
      ],
      [
        { anchored: 1, head: '00' },
        { of: 'not-filed', notes: [], unexplained: 2, said: [] }
      ]
    ] as const) {
      t.onTheWayIn = onTheWayIn;
      t.notes = notes;
      const { ctx, told } = ctxWith('give-vault-keys');
      await upkeepSteps(company().doors, {}).last.run(ctx);
      outcomes.push(told['upkeep']);
    }
    /* RED WHEN: the outcome says the upkeep is done while the action's filings wait unanchored, or a signer seated since still reaches none of a vault's notes. */
    expect(outcomes).toEqual([UPKEEP.partial, UPKEEP.partial, UPKEEP.partial]);
  });

  it('reads that a record is still not sealed to every signer from the code the read carries, never from its wording', async () => {
    const outcomes: unknown[] = [];
    for (const unsealed of [
      [NOT_SEALED.signersNotRead],
      [NOT_SEALED.notFiledHere],
      [NOT_SEALED.notFiledFailed],
      []
    ] as const) {
      t.onTheWayIn = { anchored: 1, head: '00' };
      t.notes = {
        of: 'as-filed',
        notes: [],
        unexplained: 0,
        said: ["this vault's pool was not filed again for a signer who cannot open it yet: refused"],
        unsealed
      };
      const { ctx, told } = ctxWith('give-vault-keys');
      await upkeepSteps(company().doors, {}).last.run(ctx);
      outcomes.push(told['upkeep']);
    }
    /* RED WHEN: the outcome says the upkeep is done while a record is still not sealed to every signer, or says it is partial for a sentence alone when the read carries no code for it. */
    expect(outcomes).toEqual([UPKEEP.partial, UPKEEP.partial, UPKEEP.partial, UPKEEP.done]);
  });

  it('never stops the action for what it could not do, and says so in the outcome', async () => {
    t.rotated = [new Error('the directory could not be read')];
    t.roster = async () => {
      throw new Error('the roster could not be read');
    };
    t.notes = { of: 'not-read', said: ['no'] };
    t.onTheWayIn = { notAnchored: 'the service did not give the entry' };
    const { ctx, told } = ctxWith('private-deposit');
    const u = upkeepSteps(company().doors, {});
    /* RED WHEN: a deposit recorded is reported as failed because what the upkeep owes could not be done, inviting a second deposit. */
    await expect(u.first.run(ctx)).resolves.toBeUndefined();
    await expect(u.last.run(ctx)).resolves.toBeUndefined();
    expect(told).toEqual({ upkeep: UPKEEP.partial, anchored: 0 });
  });

  it('stops at the step when the service did not confirm sending the anchor', async () => {
    /* The anchor's send, as each attempt writes it through the step's view. */
    t.onTheWayIn = async (doors) => {
      try {
        await doors.view.current().write([{ to: 'proven', tx: 'AAAA' }]);
      } catch {
        return { notAnchored: 'not sent' };
      }
      return { anchored: 1, head: '00' };
    };
    const { ctx, calls } = ctxWith('create-vault', {
      answer: (m, p) => (m === 'POST' && p.endsWith('/proven') ? { status: 502, body: { error: 'down' } } : undefined)
    });
    const e = await upkeepSteps(company([withItsView(reachWith(), ctx)]).doors, {})
      .last.run(ctx)
      .catch((x: unknown) => x);
    expect(calls).toContain('POST /api/accounts/acc_1/proven');
    /* RED WHEN: an anchor that may have been sent is swallowed by the upkeep, so the page is told the action is done with nothing unconfirmed. */
    expect(e).toBeInstanceOf(StepRefused);
    expect(whyRefused(e)).toBe('act.upkeep.why.not-confirmed');
  });

  it('does not say an anchor may have been sent when the check before it was refused and nothing left', async () => {
    /* The anchor's send, as each attempt writes it through the step's view. */
    t.onTheWayIn = async (doors) => {
      try {
        await doors.view.current().write([{ to: 'proven', tx: 'AAAA' }]);
      } catch {
        return { notAnchored: 'not sent' };
      }
      return { anchored: 1, head: '00' };
    };
    let newest = 0;
    /* The view's first read of the newest versions is answered; the check before the anchor's send is refused. */
    const { ctx, calls } = ctxWith('create-vault', {
      answer: (m, p) =>
        m === 'POST' && p.endsWith('/manifest/newest') && (newest += 1) > 1
          ? { status: 503, body: { error: 'down' } }
          : undefined
    });
    const e = await upkeepSteps(company([withItsView(reachWith(), ctx)]).doors, {})
      .last.run(ctx)
      .catch((x: unknown) => x);
    expect(calls).not.toContain('POST /api/accounts/acc_1/proven');
    /* RED WHEN: a send the view's check stopped before it left is told to the page as one that may have been sent. */
    expect(whyRefused(e)).not.toBe('act.upkeep.why.not-confirmed');
  });

  it('counts only the write that failed: a refused write that sends nothing, before a send in its batch, is not unconfirmed', async () => {
    t.onTheWayIn = async (doors) => {
      try {
        await doors.view.current().write([
          { to: 'directory', filing: aDirectoryFiling(1) },
          { to: 'proven', tx: 'AAAA' }
        ]);
      } catch {
        return { notAnchored: 'not sent' };
      }
      return { anchored: 1, head: '00' };
    };
    const { ctx, calls } = ctxWith('create-vault', {
      answer: (m, p) =>
        m === 'PUT' && p.endsWith('/directory/1') ? { status: 500, body: { error: 'down' } } : undefined
    });
    const e = await upkeepSteps(company([withItsView(reachWith(), ctx)]).doors, {})
      .last.run(ctx)
      .catch((x: unknown) => x);
    expect(calls).toContain('PUT /api/accounts/acc_1/directory/1');
    expect(calls).not.toContain('POST /api/accounts/acc_1/proven');
    /* RED WHEN: a batch is counted as a send that may be out because a write in it sends, though the write that failed sent nothing. */
    expect(whyRefused(e)).not.toBe('act.upkeep.why.not-confirmed');
  });

  it('counts a proposal call as unconfirmed only when it carried a transaction', async () => {
    const tried = (body: string) => async (d: Parameters<typeof t.roster>[0]) => {
      try {
        await d.view.current().write([{ to: 'proposal-filed', body: JSON.parse(body) }]);
      } catch {
        /* the shared step swallows it */
      }
      return null;
    };
    const refusing: CtxOver = {
      answer: (m, p) =>
        m === 'POST' && p.endsWith('/proposals') ? { status: 500, body: { error: 'down' } } : undefined
    };
    t.roster = tried('{"proposal":{},"salt":"ab"}');
    const bare = ctxWith('create-vault', refusing);
    /* RED WHEN: a proposal written down with nothing for the chain, refused by the service, stops the step as something that may have been sent. */
    await expect(
      upkeepSteps(company([withItsView(reachWith(), bare.ctx)]).doors, {}).first.run(bare.ctx)
    ).resolves.toBeUndefined();
    expect(bare.calls).toContain('POST /api/accounts/acc_1/proposals');
    t.roster = tried('{"proposal":{},"salt":"ab","tx":"AAAA"}');
    const sent = ctxWith('create-vault', refusing);
    const e = await upkeepSteps(company([withItsView(reachWith(), sent.ctx)]).doors, {})
      .first.run(sent.ctx)
      .catch((x: unknown) => x);
    /* RED WHEN: a raise that may have been sent with its transaction is swallowed by the upkeep. */
    expect(whyRefused(e)).toBe('act.upkeep.why.not-confirmed');
  });

  it('never swallows a stop, even where the shared step it calls catches every error', async () => {
    /* The stop reaches only the shared step's own read, which swallows it. */
    const stopping = { on: false };
    t.roster = async (d) => {
      stopping.on = true;
      try {
        await d.view.current().list('vault-key-offers');
      } catch {
        /* the shared step swallows it */
      }
      return null;
    };
    const { ctx } = ctxWith('give-vault-keys');
    const answered = callOf(ctx);
    const stoppable: AnsweredCall = async (method, path, body) => {
      if (stopping.on) throw new ActionStopped('stopped');
      return answered(method, path, body);
    };
    /* RED WHEN: Stop or the deadline reaching a call inside the upkeep is swallowed, and the action runs on after it. */
    await expect(
      upkeepSteps(company([withItsView(reachWith(), ctx, stoppable)]).doors, {}).first.run(ctx)
    ).rejects.toBeInstanceOf(ActionStopped);
  });

  it('never swallows a stop reaching a vault secret being given', async () => {
    const r = givingReach();
    t.give = async (input) => {
      try {
        await input.records('nonce-secret').get(VAULTS[0]!);
      } catch {
        /* the store wraps what reached its call */
      }
      throw new Error("the vault's secret was not given");
    };
    const { ctx } = ctxWith('give-vault-keys');
    const calls = { n: 0 };
    /* The person pressed Stop: the step's signal is aborted, and every call from then on throws. */
    const stop = new AbortController();
    const stopped: AnsweredCall = async () => {
      calls.n += 1;
      stop.abort();
      throw new ActionStopped('stopped');
    };
    (ctx as { signal: unknown }).signal = stop.signal;
    /* RED WHEN: Stop reaching the giving of a vault's secret is swallowed, and the action goes on to anchor. */
    await expect(upkeepSteps(company([withItsView(r, ctx, stopped)]).doors, {}).last.run(ctx)).rejects.toBeInstanceOf(
      ActionStopped
    );
    expect(t.order).not.toContain('anchor');
    expect(calls.n).toBeGreaterThan(0);
  });

  it("never swallows a stop raised by a read outside the step's watched calls while a secret is given", async () => {
    t.give = async () => {
      throw new ActionStopped('stopped');
    };
    const { ctx } = ctxWith('give-vault-keys');
    /* RED WHEN: a stop from the company's own reads (the directory or a record's judge), which the watched calls never see, is taken as a give left for later and the action goes on to anchor. */
    await expect(upkeepSteps(company([givingReach()]).doors, {}).last.run(ctx)).rejects.toBeInstanceOf(ActionStopped);
    expect(t.order).not.toContain('anchor');
  });
});

describe("THE STEP'S VIEW KNOWS THIS SEAT'S FILING KEY ONCE THE REACH HAS FOUND THE SEAT", () => {
  it('hands the view the filing key the reach found, and none before it is found', () => {
    const seen: { doors?: Parameters<StepContext['viewFor']>[1] } = {};
    const ctx: Pick<StepContext, 'viewFor'> = {
      viewFor: (_c, d) => {
        seen.doors = d;
        return NO_VIEW_OPENED;
      }
    };
    const later: { filer?: string } = {};
    viewOfTheStep(
      ctx,
      { accountId: 'acc_1', label: LABEL, account: ACCOUNT, chain: aChainServing({}), builder: THE_WALLETS_BUILDER },
      later
    );
    /* RED WHEN: a view takes a header's carried entries as its own before it knows whose they are. */
    expect(seen.doors?.filer?.()).toBeNull();
    later.filer = 'ab'.repeat(32);
    /* RED WHEN: the view is not told this seat's filing key, so its own lost entries filed again stop its next write. */
    expect(seen.doors?.filer?.()).toBe('ab'.repeat(32));
  });
});
