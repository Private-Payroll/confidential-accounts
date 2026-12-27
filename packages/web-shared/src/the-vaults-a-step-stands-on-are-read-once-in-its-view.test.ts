import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { companyViewFor, viewHeldOver } from './company-view.js';
import { aService, aView, COMPANY, holdersOf, NO_HELD, reasonOf, seated } from './company-view.test-support.js';
import { ViewEnded } from './company-view-probe.js';
import { serviceSource } from './records-source.js';
import { vaultStandingHere } from './vault-read-here.js';
import type { VaultOnChainOnTheWire } from './vault-worker-client.js';
import { vaultsReadInTheView, withoutTheAccount } from './vaults-read-in-the-view.js';

const nothingElseRead = (): never => {
  throw new Error('this test reads no vault but through its builder');
};

describe('THE VAULTS A STEP STANDS ON ARE READ ONCE FOR IT, IN ITS VIEW', () => {
  const INDEXER = { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' };
  const ACCOUNT = accountAddressFrom('c0'.repeat(32));
  const aVault = (vault: string): VaultOnChainOnTheWire => ({
    onChain: true,
    state: vault,
    notesFromThisBuild: true,
    everCreated: [],
    account: 'c0'.repeat(32),
    started: true,
    circuits: null,
    accountCircuits: null
  });
  /*
   * The builder standing in: each ask of many vaults named in `asked`, and whether it named the account in `named`;
   * `leave` drops the last vault from the next answer, `fail` refuses it, and an ask naming a vault in `unreadable` fails.
   */
  const aBuilder = () => {
    const b = {
      asked: [] as string[][],
      named: [] as boolean[],
      leave: false,
      fail: false,
      unreadable: new Set<string>()
    };
    return Object.assign(b, {
      vaultsOnChain: async (i: { vaults: readonly string[]; account?: string }) => {
        b.asked.push([...i.vaults]);
        b.named.push(i.account !== undefined);
        if (b.fail) {
          b.fail = false;
          throw new Error('the indexer did not answer');
        }
        if (i.vaults.some((v) => b.unreadable.has(v)))
          throw new Error(`vault ${i.vaults.find((v) => b.unreadable.has(v))} could not be read`);
        const answer = i.vaults.map(aVault);
        if (b.leave) {
          b.leave = false;
          answer.pop();
        }
        return answer;
      }
    });
  };

  it('READS EVERY VAULT ASKED IN ONE TURN AND EVERY VAULT DECLARED IN ONE ASK, AND ASKS NONE OF THEM AGAIN UNTIL THE VIEW SENDS TO THE CHAIN', async () => {
    const { view } = aView();
    const b = aBuilder();
    const vaults = vaultsReadInTheView(() => view, b);
    vaults.declare(['V3']);
    const [one, two] = await Promise.all([vaults.read('v1', INDEXER, ACCOUNT), vaults.read('v2', INDEXER, ACCOUNT)]);
    /* RED WHEN: each vault is asked on its own, or a declared vault is left to an ask of its own. */
    expect(b.asked).toEqual([['v1', 'v3', 'v2']]);
    expect([one!.onChain && one.state, two!.onChain && two.state]).toEqual(['v1', 'v2']);
    await vaults.read('v3', INDEXER, ACCOUNT);
    await vaults.read('v1', INDEXER, ACCOUNT);
    /* RED WHEN: a vault already read in this view is asked again before anything is written. */
    expect(b.asked).toHaveLength(1);
    await view.write([{ to: 'vault-record', vault: 'v1', record: 'pool', version: 1, body: {} }]);
    await vaults.read('v1', INDEXER, ACCOUNT);
    /* RED WHEN: a write that sends nothing to the chain makes a vault already read in this view be asked again. */
    expect(b.asked).toHaveLength(1);
    await view.write([{ to: 'committee-change', body: { u: 1 } }]);
    await vaults.read('v1', INDEXER, ACCOUNT);
    /* RED WHEN: a read kept from before a call of the view's own reached the chain is served after it. */
    expect(b.asked).toEqual([
      ['v1', 'v3', 'v2'],
      ['v1', 'v3']
    ]);
  });

  it('A VAULT THAT CANNOT BE READ FAILS ONLY ITSELF: EVERY OTHER VAULT OF THE STEP, AND OF THE SCREEN, IS READ', async () => {
    const { view } = aView();
    const b = aBuilder();
    b.unreadable.add('v2');
    const vaults = vaultsReadInTheView(() => view, b);
    vaults.declare(['v1', 'v2', 'v3']);
    const read = await Promise.allSettled(['v1', 'v2', 'v3'].map((v) => vaults.read(v, INDEXER, ACCOUNT)));
    /* RED WHEN: one vault that cannot be read fails every vault's read in the step, or is read as absent rather than refused. */
    expect(read.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(reasonOf(read[1]!)).toEqual(new Error('vault v2 could not be read'));
    /* RED WHEN: the vaults are read one by one when nothing failed. */
    expect(b.asked).toEqual([['v1', 'v2', 'v3'], ['v1'], ['v2'], ['v3']]);
    await expect(vaults.read('v2', INDEXER, ACCOUNT)).rejects.toThrow(/v2 could not be read/u);
    /* RED WHEN: a failed vault read is answered again from the view's reads without asking the chain, or is asked with the others. */
    expect(b.asked).toEqual([['v1', 'v2', 'v3'], ['v1'], ['v2'], ['v3'], ['v2']]);
    const page = aBuilder();
    page.unreadable.add('v1');
    const shown = await Promise.allSettled(
      ['v1', 'v2'].map((v) => vaultsReadInTheView(() => aView().view, page).read(v, INDEXER))
    );
    /* RED WHEN: one vault a screen cannot read leaves every vault of the screen unread. */
    expect(shown.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  });

  it('A BUILDER THAT FAILS EVERY ASK IS ASKED ONCE FOR THE VIEW, THEN ONLY FOR EACH VAULT READ, ALONE', async () => {
    const { view } = aView();
    const b = aBuilder();
    for (const v of ['v1', 'v2', 'v3']) b.unreadable.add(v);
    const vaults = vaultsReadInTheView(() => view, b);
    vaults.declare(['v1', 'v2', 'v3']);
    await expect(vaults.read('v1', INDEXER, ACCOUNT)).rejects.toThrow(/v1 could not be read/u);
    await expect(vaults.read('v2', INDEXER, ACCOUNT)).rejects.toThrow(/v2 could not be read/u);
    /* RED WHEN: a read after a failure asks every vault again, or joins the vaults that failed, where only the vault read is asked. */
    expect(b.asked).toEqual([['v1', 'v2', 'v3'], ['v1'], ['v2'], ['v3'], ['v2']]);
  });

  it("A HEALTHY VAULT'S READ DOES NOT WAIT ON A VAULT THAT FAILED", async () => {
    const { view } = aView();
    const b = aBuilder();
    b.unreadable.add('v2');
    let asksOfV2 = 0;
    const builder = {
      vaultsOnChain: (i: { vaults: readonly string[]; account?: string }) => {
        if (i.vaults.length === 1 && i.vaults[0] === 'v2' && ++asksOfV2 > 1) return new Promise<never>(() => undefined);
        return b.vaultsOnChain(i);
      }
    };
    const vaults = vaultsReadInTheView(() => view, builder);
    vaults.declare(['v1', 'v2', 'v3']);
    await vaults.read('v1', INDEXER, ACCOUNT);
    const late = new Promise((r) => {
      setTimeout(() => r('still waiting'), 50);
    });
    /* RED WHEN: a read of a vault already kept waits for the failed vault to be asked again, here an ask that never answers. */
    expect(await Promise.race([vaults.read('v3', INDEXER, ACCOUNT).then((r) => r.onChain && r.state), late])).toBe(
      'v3'
    );
    expect(asksOfV2).toBe(1);
  });

  it("A VAULT THAT DOES NOT ANSWER HOLDS UP NO HEALTHY VAULT'S READ, BEFORE OR AFTER THE VIEW SENDS TO THE CHAIN", async () => {
    const { view } = aView();
    const b = aBuilder();
    /* Every ask naming 'v2' waits until the test runs out its bound, as an indexer that never answers does. */
    const waiting: (() => void)[] = [];
    const builder = {
      vaultsOnChain: (i: { vaults: readonly string[]; account?: string }) =>
        i.vaults.includes('v2')
          ? new Promise<never>((_r, no) => {
              b.asked.push([...i.vaults]);
              waiting.push(() => no(new Error('the read ran out of time')));
            })
          : b.vaultsOnChain(i)
    };
    const settledSoon = <T>(p: Promise<T>) =>
      Promise.race([
        p.then(
          () => 'settled',
          () => 'settled'
        ),
        new Promise((r) => {
          setTimeout(() => r('waiting'), 30);
        })
      ]);
    const tick = () =>
      new Promise((r) => {
        setTimeout(r, 10);
      });
    const vaults = vaultsReadInTheView(() => view, builder);
    vaults.declare(['v1', 'v2', 'v3']);
    const one = vaults.read('v1', INDEXER, ACCOUNT);
    await tick();
    waiting.shift()!();
    /* RED WHEN: a healthy vault waits for the vault that does not answer to run out its own ask too, or its read waits on another declared vault's. */
    expect(await settledSoon(one)).toBe('settled');
    expect(b.asked).toEqual([['v1', 'v2', 'v3'], ['v1'], ['v2'], ['v3']]);
    waiting.shift()!();
    const second = vaults.read('v2', INDEXER, ACCOUNT);
    await tick();
    waiting.shift()!();
    await expect(second).rejects.toThrow(/ran out of time/u);
    await view.write([{ to: 'committee-change', body: { u: 1 } }]);
    const again = vaults.read('v2', INDEXER, ACCOUNT);
    /* RED WHEN: after a call reached the chain the vault that did not answer is joined with the healthy vaults again, so each of their reads waits out its bound once more. */
    expect(await settledSoon(vaults.read('v3', INDEXER, ACCOUNT))).toBe('settled');
    /* RED WHEN: the vault that failed is not asked again after the call reached the chain, or is asked with the others. */
    expect(b.asked.slice(5)).toEqual([['v2'], ['v1', 'v3']]);
    waiting.shift()!();
    await expect(again).rejects.toThrow(/ran out of time/u);
  });

  it('TAKES NO ANSWER THAT LEFT A VAULT OUT, KEEPS NO FAILED READ, AND NOTHING FROM A VIEW THAT ENDED', async () => {
    const { view } = aView();
    const b = aBuilder();
    const vaults = vaultsReadInTheView(() => view, b);
    b.leave = true;
    /* RED WHEN: an answer that leaves a vault out is taken, so that vault reads as whatever comes next: each is read on its own instead. */
    const [one, two] = await Promise.all([vaults.read('v1', INDEXER, ACCOUNT), vaults.read('v2', INDEXER, ACCOUNT)]);
    expect([one.onChain && one.state, two.onChain && two.state]).toEqual(['v1', 'v2']);
    expect(b.asked).toEqual([['v1', 'v2'], ['v1'], ['v2']]);
    b.asked.length = 0;
    b.fail = true;
    await expect(vaults.read('v3', INDEXER, ACCOUNT)).rejects.toThrow(/did not answer/u);
    /* RED WHEN: a failed read is kept as the vault's answer, so the chain answering again is never seen. */
    expect((await vaults.read('v3', INDEXER, ACCOUNT)).onChain).toBe(true);
    expect(b.asked).toEqual([['v3'], ['v3']]);
    await vaults.read('v3', INDEXER, ACCOUNT);
    /* RED WHEN: a vault read alone after its failure is asked of the chain again, though its good answer is kept in the view. */
    expect(b.asked).toEqual([['v3'], ['v3']]);
    const next = vaultsReadInTheView(() => aView().view, b);
    expect((await next.read('v3', INDEXER, ACCOUNT)).onChain).toBe(true);
    expect(b.asked).toEqual([['v3'], ['v3'], ['v3']]);
    view.end('a reload');
    await expect(vaults.read('v1', INDEXER, ACCOUNT)).rejects.toBeInstanceOf(ViewEnded);
  });

  it('A READ THAT NAMES NO ACCOUNT ASKS NO ACCOUNT, AND IS KEPT APART FROM ONE THAT DOES', async () => {
    const { view } = aView();
    const b = aBuilder();
    const vaults = vaultsReadInTheView(() => view, b);
    const [one, two] = await Promise.all([vaults.read('V1', INDEXER), vaults.read('v2', INDEXER)]);
    /* RED WHEN: a page's read of its vaults asks the account's circuits it never shows, or each vault is asked on its own. */
    expect([b.asked, b.named]).toEqual([[['v1', 'v2']], [false]]);
    expect([one.onChain && one.state, two.onChain && two.state]).toEqual(['v1', 'v2']);
    await vaults.read('v1', INDEXER, ACCOUNT);
    /* RED WHEN: a read without the account's circuits answers one that asked for them. */
    expect([b.asked, b.named]).toEqual([
      [['v1', 'v2'], ['v1']],
      [false, true]
    ]);
  });

  it("A STANDING READ MADE AFTER THE STEP'S VIEW ENDED SAYS THE VIEW ENDED, NOT THAT THE CHAIN COULD NOT BE READ", async () => {
    const { view } = aView();
    const vaults = vaultsReadInTheView(() => view, aBuilder());
    view.end('changed');
    /* RED WHEN: the ended view is worded as a chain that could not be read, so the stop names the wrong remedy. */
    await expect(
      vaultStandingHere(
        {
          indexer: async () => INDEXER,
          account: ACCOUNT,
          vaultsHere: vaults,
          onChain: async () => nothingElseRead(),
          builder: { vaultOnChain: async () => nothingElseRead() }
        },
        'v1'
      )
    ).rejects.toBeInstanceOf(ViewEnded);
  });

  it('A SEND THAT OPENS THE VIEW AGAIN READS THE VAULTS AGAIN, WHATEVER IT WAS SENT THROUGH', async () => {
    const service = aService();
    const held = viewHeldOver((from) =>
      companyViewFor(serviceSource(service.call, COMPANY), holdersOf(seated('a', 'b')), NO_HELD, from)
    );
    const b = aBuilder();
    const vaults = vaultsReadInTheView(() => held.current(), b);
    await vaults.read('v1', INDEXER, ACCOUNT);
    held.current().end('a vault send through the chain', 'sent');
    await vaults.read('v1', INDEXER, ACCOUNT);
    /* RED WHEN: a vault read before a send made outside the view's own writes is served after it. */
    expect(b.asked).toEqual([['v1'], ['v1']]);
  });

  it('A READ THAT DID NOT NAME THE ACCOUNT IS SERVED WITHOUT WHAT IT SAYS OF THE ACCOUNT', () => {
    expect(withoutTheAccount(aVault('v1'))).not.toHaveProperty('accountCircuits');
    expect(withoutTheAccount(aVault('v1'))).toMatchObject({ state: 'v1', circuits: null });
    expect(withoutTheAccount({ onChain: false })).toEqual({ onChain: false });
  });
});
