/** A vault's record at the service is written on what the chain shows of it, asked by any member, and sends nothing. */
import { describe, expect, it } from 'vitest';

import { CIRCUITS, hex, key, theVaultRoutes, VAULT, vkOf } from './company-vaults.test-support.js';

const w = theVaultRoutes();
const record = (vault: unknown = VAULT, as: string | null = 'ada') =>
  w.call('/api/accounts/acc_1/vaults', as, 'POST', { vault });
const recorded = () => w.keep.at('acc_1').read((reads) => reads.listCompanyVaults());
const SUPER_ADMINS = { committee: [key(1), key(2)], threshold: 2 };

/** The chain with a vault nobody adopted yet, as its deploy left it: held by today's super admins, nothing written. */
const newOnTheChain = (): void => {
  w.listedNow = [];
  w.authority = { ...SUPER_ADMINS, counter: 0n };
  w.startedNow = false;
};

describe("A VAULT IS RECORDED ON THE CHAIN'S WORD ALONE", () => {
  it("one the company's account lists is recorded for any member, once, and nothing is sent", async () => {
    w.accountAuthority = { ...SUPER_ADMINS, counter: 1n };
    /* RED WHEN: a member who is no super admin cannot have the company's own vault recorded. */
    expect(await record(VAULT, 'bo')).toEqual({ status: 201, body: { vault: VAULT } });
    /* RED WHEN: the row says anything of the vault beside when it was recorded, which nothing here checked. */
    expect(await recorded()).toEqual([{ accountId: 'acc_1', vault: VAULT, recordedAt: expect.any(String) }]);
    /* RED WHEN: asking again is refused, or writes the vault a second time. */
    expect(await record()).toEqual({ status: 200, body: { vault: VAULT } });
    expect(await recorded()).toHaveLength(1);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
      expect.objectContaining({ vault: VAULT })
    ]);
    /* RED WHEN: the route that records a vault sends anything. */
    expect(w.sent).toEqual([]);
  });

  it("one new on the chain is recorded only as today's super admins hold it, untouched and pinned to this account", async () => {
    const refusals: readonly (readonly [string, () => void, RegExp])[] = [
      ['other keys', () => (w.authority = { committee: [key(9)], threshold: 1, counter: 0n }), /held by other keys/u],
      ['changed since', () => (w.authority = { ...SUPER_ADMINS, counter: 1n }), /was changed/u],
      ['another account', () => (w.pinnedNow = hex(0xc1)), /pinned to a different company's account/u],
      ["not this build's", () => (w.circuitKeys = (c) => vkOf(c === CIRCUITS[0] ? 'another' : c)), /circuit/u]
    ];
    for (const [name, change, says] of refusals) {
      const before = { keys: w.circuitKeys, pinned: w.pinnedNow };
      newOnTheChain();
      change();
      const r = await record();
      /* RED WHEN: a vault the chain does not show as the company's is recorded on the member's word. */
      expect(r.status, name).toBe(409);
      expect(r.body.error, name).toMatch(says);
      expect(r.body.error, name).toMatch(/Nothing was recorded\.$/u);
      w.circuitKeys = before.keys;
      w.pinnedNow = before.pinned;
    }
    expect(await recorded()).toEqual([]);
    newOnTheChain();
    expect(await record()).toEqual({ status: 201, body: { vault: VAULT } });
  });

  it('a chain that does not answer, or does not show the vault yet, records nothing and says to ask again', async () => {
    w.accountUnreachable = true;
    /* RED WHEN: a chain that did not answer is taken as a chain that says no, so the wallet stops asking. */
    expect(await record()).toMatchObject({ status: 503 });
    w.accountUnreachable = false;
    newOnTheChain();
    w.vaultReadFails = () => true;
    expect(await record()).toMatchObject({ status: 503 });
    w.vaultReadFails = () => false;
    w.otherStates.set(VAULT, null);
    const absent = await record();
    expect(absent.status).toBe(503);
    expect(absent.body.error).toMatch(/does not show this vault yet/u);
    expect(await recorded()).toEqual([]);
  });

  it("another company's vault, somebody who is no member, and a request that names no vault are refused", async () => {
    await w.keep.companyVault({
      accountId: 'acc_2',
      vault: VAULT,
      recordedAt: ''
    });
    /* RED WHEN: a vault kept for one company is recorded for another. */
    expect(await record()).toMatchObject({ status: 409 });
    expect((await record(VAULT, 'carol')).status).toBe(404);
    expect((await record('not a vault')).status).toBe(400);
    expect((await record(null)).status).toBe(400);
    expect(await recorded()).toEqual([]);
  });
});
