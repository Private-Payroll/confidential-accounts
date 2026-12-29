import { intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { HEX64, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { openNonceSecrets, startNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { MemorySealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { aDirectorySeat, aDirectoryWith } from './a-company-reach.test-support.js';
import {
  ACCOUNT,
  anchorDoorsIn,
  ANCHORS_AT_THE_WALLETS_INDEXER,
  CHAIN_STATE,
  company,
  ctxWith,
  givingReach,
  holdersOf,
  JOINER,
  LABEL,
  LEAF,
  reachWith,
  rebuildDoorsIn,
  resetTheSteps,
  SEAT,
  t,
  THE_WALLETS_BUILDER,
  UPKEEP,
  upkeepSteps,
  VAULTS,
  withItsView
} from './a-seat-action-over-its-shared-steps.test-support.js';

beforeEach(resetTheSteps);

describe('the tail files each vault again with this seat, then anchors what the action filed', () => {
  it('files again every vault the chain names, with this seat and the coins this wallet kept', async () => {
    const { ctx, told } = ctxWith('private-deposit');
    const r = reachWith();
    const coin = { nonce: '0c'.repeat(32), token: '0d'.repeat(32), value: '7' };
    await coinsKeptOnThisDevice(r.onDevice, openerFrom(r.companyKey)).keep(VAULTS[0]!, [coin]);
    await upkeepSteps(company([r]).doors, {}).last.run(ctx);
    /* RED WHEN: a signer seated after a vault's last write reaches none of its notes, because only the vault the action is on is filed again. */
    expect(t.rebuilt.map((x) => x.vault)).toEqual(VAULTS);
    for (const { doors } of t.rebuilt) {
      /* RED WHEN: the vault is read without this seat, so what it owes (a new signer's copy, a leaver's pool, a deposit not yet named) is never filed. */
      expect(typeof doors.seatHere).toBe('function');
      /* RED WHEN: a deposit whose records the service withheld is known only in this wallet and never named in the vault's record. */
      expect((await doors.kept!.coins(VAULTS[0]!)).coins).toEqual([coin]);
      expect(doors.builder).toBe(THE_WALLETS_BUILDER);
    }
    expect(t.order.at(-1)).toBe('anchor');
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
  });

  it("anchors the action's own filings even when the company was anchored within the day", async () => {
    t.onTheWayIn = { waits: 'anchored-within-a-day' };
    const { ctx, told } = ctxWith('create-vault');
    await upkeepSteps(company().doors, {}).last.run(ctx);
    /* RED WHEN: what the action just filed waits a day for its anchor, believed by no other device. */
    expect(t.order.slice(-2)).toEqual(['anchor', 'anchor now']);
    expect(told).toMatchObject({ anchored: 3 });
  });

  it('builds the anchor on the account state this wallet read, and sends it through a listed call', async () => {
    const { ctx } = ctxWith('private-deposit');
    const doors = await anchorDoorsIn(withItsView(reachWith(), ctx));
    /* RED WHEN: the anchor is proved on an account state the page or the service handed over. */
    expect(await doors.service.callState('acc_1')).toEqual({ ...CHAIN_STATE, account: ACCOUNT });
    /* RED WHEN: the anchor is made with material other than the seat the saved keys hold. */
    expect(doors.material).toEqual({ signingSecret: SEAT.signingSecret, blinding: SEAT.blinding, scope: SEAT.scope });
    /* RED WHEN: the anchors on the chain are read through anything but this wallet's own indexer. */
    expect(await doors.onChain()).toBe(ANCHORS_AT_THE_WALLETS_INDEXER);
    expect(doors.builder).toBe(THE_WALLETS_BUILDER);
    for (const name of ['create-vault', 'give-vault-keys', 'private-deposit']) {
      const shape = intentShapeOf(name)!;
      /* RED WHEN: an act may hand the service an anchor to send, in place of the person's own wallet. */
      expect(routeOf(shape, 'POST', '/api/accounts/acc_1/proven'), name).toBeNull();
      for (const [m, p] of [
        ['POST', '/api/accounts/acc_1/manifest/tree/headers'],
        ['GET', '/api/accounts/acc_1/people'],
        ['GET', '/api/accounts/acc_1/employees/emp_1/handover'],
        ['PUT', '/api/accounts/acc_1/directory/4'],
        ['POST', '/api/accounts/acc_1/roster'],
        ['GET', `/api/accounts/acc_1/vaults/${VAULTS[0]}/records/pool/versions`],
        ['PUT', `/api/accounts/acc_1/vaults/${VAULTS[0]}/records/pool/3`]
      ] as const) {
        /* RED WHEN: the upkeep asks the page for a call its action does not list, and the wallet stops the action there. */
        expect(routeOf(shape, m, p), `${name} ${m} ${p}`).not.toBeNull();
      }
      /* RED WHEN: the upkeep can read the account's state through the page. */
      expect(routeOf(shape, 'GET', '/api/accounts/acc_1/call-state'), name).toBeNull();
    }
  });

  it("gives each vault's secret to every other seat the chain holds, one vault at a time, before the anchor", async () => {
    let reads = 0;
    const base = givingReach();
    const r = reachWith({
      holders: async () => holdersOf([LEAF, JOINER.toUpperCase()], VAULTS),
      judges: {
        ...base.judges,
        directoryHereFor:
          (...asked) =>
          async () => {
            reads += 1;
            return base.judges.directoryHereFor(...asked)();
          }
      }
    });
    t.give = async (input) => ({ given: input.vaultIds, had: [], skipped: [] });
    const { ctx, told } = ctxWith('give-vault-keys');
    await upkeepSteps(company([r]).doors, {}).last.run(ctx);
    /* RED WHEN: the vaults' secrets are not given in the action's last step, are given after the anchor so a copy is filed and never anchored, or this seat gives one to itself. */
    expect(t.gives.map((g) => g.seats)).toEqual([[JOINER], [JOINER]]);
    expect(t.order).toEqual([
      `refile d1d1`,
      `refile d2d2`,
      `finish`,
      `give bbbb d1d1`,
      `give bbbb d2d2`,
      'pay key',
      'reseal',
      'anchor'
    ]);
    for (const g of t.gives) {
      expect(g.me.signerId).toBe(LEAF);
      expect(typeof g.records).toBe('function');
    }
    /* RED WHEN: the directory is read again for every vault instead of once for the gives, and once more for the recovery window the step keeps. */
    expect(reads).toBe(2);
    expect(told).toEqual({ upkeep: UPKEEP.done, anchored: 2 });
  });

  it('leaves for the next action, never refuses, a seat the give skipped because it has published no sealing key yet', async () => {
    const r = givingReach();
    t.give = async (input) => ({
      given: [],
      had: input.vaultIds,
      skipped: [{ seat: JOINER, why: "their seat has published no sealing key on the company's account" }]
    });
    const { ctx, told } = ctxWith('admit-signer');
    /* RED WHEN: a joiner who has not published their key yet makes the action fail after what it sent, or the act says it did everything. */
    await expect(upkeepSteps(company([r]).doors, {}).last.run(ctx)).resolves.toBeUndefined();
    expect(t.order.at(-1)).toBe('anchor');
    expect(told).toEqual({ upkeep: UPKEEP.partial, anchored: 2 });
  });

  it('tries each vault alone, so one this seat cannot give does not keep the next from being given', async () => {
    const r = givingReach();
    t.give = async (input) => {
      if (input.vaultIds[0] === VAULTS[0]) throw new Error("no copy is sealed to this signer's seat");
      return { given: input.vaultIds, had: [], skipped: [] };
    };
    const { ctx, told } = ctxWith('approve-proposal');
    await upkeepSteps(company([r]).doors, {}).last.run(ctx);
    /* RED WHEN: the vaults are given as one batch that stops at the first it cannot give. */
    expect(t.gives.map((g) => g.vaultIds)).toEqual([[VAULTS[0]], [VAULTS[1]]]);
    expect(told).toMatchObject({ upkeep: UPKEEP.partial });
  });

  it("files one version per vault for every other seat that lacks its secret, through the real give, finding each seat by the chain's spelling", async () => {
    const SECOND = 'cc'.repeat(32);
    /* Each seat with the sealing key it published on the account; this wallet's seat opens its own copies. */
    const [mine, joiner, second] = [aSeat(1, LEAF), aSeat(2, JOINER), aSeat(3, SECOND)];
    const UNENTERED = 'dd'.repeat(32);
    const cases = [
      {
        what: 'every other seat believed',
        chain: [LEAF, JOINER.toUpperCase(), SECOND.toUpperCase()],
        unattested: [] as string[],
        skipped: [] as string[]
      },
      {
        what: 'the joiner unattested, and a seat with no entry that published no sealing key',
        chain: [LEAF, JOINER.toUpperCase(), SECOND, UNENTERED],
        unattested: [JOINER],
        skipped: [UNENTERED]
      }
    ];
    for (const c of cases) {
      const pools = new MemorySealedPoolStore();
      for (const v of VAULTS) await pools.put(v, startNonceSecret(v, [readerOf(mine)]));
      const puts: string[] = [];
      t.order = [];
      t.gives = [];
      t.givenOut = [];
      t.give = 'real';
      t.store = () =>
        Object.assign(Object.create(pools), {
          put: async (v: string, rec: Parameters<typeof pools.put>[1]) => {
            puts.push(v);
            return pools.put(v, rec);
          }
        });
      const entry = (seat: string, role: 'admin' | 'approver') =>
        aDirectorySeat(seat, { signingKey: seat, wrappingKey: '00'.repeat(32), role });
      const here: DirectoryHere = {
        ...(await aDirectoryWith(LABEL, [
          { ...entry(LEAF, 'admin'), signingKey: signingPublicKeyOf(SEAT.signingSecret).toLowerCase() },
          entry(JOINER, 'approver'),
          entry(SECOND, 'approver')
        ])),
        another: new Set(c.unattested),
        holders: holdersOf(c.chain.map((s) => s.toLowerCase()))
      };
      const r = reachWith({
        holders: async () => holdersOf(c.chain, VAULTS),
        judges: { ...reachWith().judges, directoryHereFor: () => async () => here },
        ownCopy: mine.open,
        builder: {
          ...THE_WALLETS_BUILDER,
          chainAtOneBlock: async () => ({ ...CHAIN_STATE, vaultState: 'V', zswapState: 'Z' }),
          sealingKeys: async (_state, seats) =>
            seats.map((s) => {
              const k = [mine, joiner, second].find((x) => x.seat === s.toLowerCase());
              return k === undefined ? null : toHex(k.sealingKey);
            })
        }
      });
      const { ctx, told } = ctxWith('give-vault-keys');
      await upkeepSteps(company([r]).doors, {}).last.run(ctx);
      /* RED WHEN: this seat is handed to the give as a seat to be given its own vault's secret. */
      for (const g of t.gives) expect(g.seats, c.what).not.toContain(LEAF);
      /* RED WHEN: each seat lacking a vault's secret is given it in a version of its own, so two seats file two versions of each vault. */
      expect(puts, c.what).toEqual(VAULTS);
      expect(t.order.at(-1), c.what).toBe('anchor');
      for (const v of VAULTS) {
        const rec = (await pools.get(v))!;
        const secrets = openNonceSecrets(rec, v, mine).secrets;
        /* RED WHEN: a seat the chain names in upper case is not found by its lower-case directory entry, or a copy opens to another secret. */
        expect(openNonceSecrets(rec, v, second).secrets, c.what).toEqual(secrets);
        /* RED WHEN: a seat that published its sealing key waits on this wallet believing its directory entry for a copy. */
        expect(openNonceSecrets(rec, v, joiner).secrets, c.what).toEqual(secrets);
      }
      /* RED WHEN: a seat the give skipped is not named with why, so nothing says who still lacks a copy. */
      expect(t.givenOut.length, c.what).toBe(VAULTS.length);
      for (const out of t.givenOut) {
        expect(
          out.skipped.map((s) => s.seat),
          c.what
        ).toEqual(c.skipped);
        for (const s of out.skipped) expect(s.why, c.what).toMatch(/published no sealing key/u);
      }
      /* RED WHEN: a seat the give skipped is not left for the next action, so the act says it gave every copy. */
      expect(told, c.what).toEqual({ upkeep: c.skipped.length === 0 ? UPKEEP.done : UPKEEP.partial, anchored: 2 });
    }
  });

  it("asks for a vault's secret by the vault's lower-case name when the chain names the vault in upper case", async () => {
    const r = givingReach('admin', {
      holders: async () =>
        holdersOf(
          [LEAF, JOINER],
          VAULTS.map((v) => v.toUpperCase())
        )
    });
    const { ctx } = ctxWith('give-vault-keys');
    await upkeepSteps(company([r]).doors, {}).last.run(ctx);
    /* RED WHEN: a vault the chain names in upper case is asked for under that name, which the pool does not hold, and the act ends partial with no word of why. */
    expect(t.gives.map((g) => g.vaultIds)).toEqual([[VAULTS[0]], [VAULTS[1]]]);
  });

  it("gives nothing from a seat whose role may not file a vault's secret, or that this wallet does not believe, and says so", async () => {
    for (const role of ['limited', null] as const) {
      t.order = [];
      t.gives = [];
      const { ctx, told } = ctxWith('give-vault-keys');
      await upkeepSteps(company([givingReach(role)]).doors, {}).last.run(ctx);
      /* RED WHEN: a limited seat, or a seat this wallet does not believe, files a version of a vault's secret that every device then refuses. */
      expect(t.gives, String(role)).toEqual([]);
      expect(t.order.at(-1), String(role)).toBe('anchor');
      expect(told, String(role)).toEqual({ upkeep: UPKEEP.partial, anchored: 2 });
    }
  });

  it("reads a vault's records again with this seat's own signer and the coins of this wallet", () => {
    const { ctx } = ctxWith('private-deposit');
    const doors = rebuildDoorsIn(ctx, reachWith());
    /* RED WHEN: a vault is filed again without this seat, so it files nothing. */
    expect(typeof doors.seatHere).toBe('function');
    expect(doors.me.wrappingSecret).toMatch(HEX64);
  });
});
