/**
 * Each step hands over how the chain shows what its call does, so nobody pays for it twice. On a company whose calls
 * are taken by a test chain: what each step hands over says no before its call is taken, and yes after.
 */
// First: it registers the mocks, and what is loaded before them keeps the real modules.
import './company-harness.test-support.js';

import type { ActIntent } from 'midnight-identity/profile/request';
import { describe, expect, it, vi } from 'vitest';

import type * as Straight from '../chain/sent-straight-to-the-chain.js';
import { seatTakenIn } from './actions-set-up-first.test-support.js';
import { aCompanyOf, runIntent, STARTS_HELD } from './company-harness.test-support.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { vaultStartsFinished, withVaultStatesOnTheChain } from './vault-starts-finished.test-support.js';

const looked = vi.hoisted(() => new Map<string, (readonly [boolean, boolean])[]>());
vi.mock('../chain/sent-straight-to-the-chain.js', async (real) => {
  const actual = await real<typeof Straight>();
  const straightFromTheOwnWallet: typeof Straight.straightFromTheOwnWallet = (...by) => {
    const send = actual.straightFromTheOwnWallet(...by);
    return async (tx, call, kept, shown) => {
      const before = await shown?.();
      await send(tx, call, kept, shown);
      const after = await shown?.();
      if (before !== undefined && after !== undefined)
        looked.set(call.circuit, [...(looked.get(call.circuit) ?? []), [before, after]]);
    };
  };
  return { ...actual, straightFromTheOwnWallet };
});
const { first, second } = STARTS_HELD;
globalThis.fetch = withVaultStatesOnTheChain(globalThis.fetch.bind(globalThis));

describe('WHAT EACH STEP HANDS OVER TO TELL ITS CALL ON THE CHAIN', { timeout: 160_000 }, () => {
  const company = aCompanyOf({ people: 3, vendors: 2, vaults: 2, proposals: 1 });
  it('says no before its call is taken and yes after: a vault created, started and retired, a payment raised, and a seat taken', async () => {
    const ada = company.wallet(first);
    ada.kept = pinnedIn(ada.kept, company.fields.company, company.fields.account, 'created');
    const act = (name: ActIntent['name'], more: Record<string, string> = {}, person = first) =>
      runIntent(name, { name, fields: { ...company.fields, ...more } }, company, person);
    await act('give-vault-keys');
    const vault = String((await act('create-vault')).told['vault']);
    await vaultStartsFinished(company);
    await act('retire-vault', { vault });
    await act('retire-vault', { vault }, second);
    await company.oneOffRaised();
    await seatTakenIn(company);
    /* RED WHEN: a step stops handing over its read, or a kind of call is no longer sent here. */
    expect([...looked.keys()].sort()).toEqual([
      'adopt',
      'approve',
      'deploy',
      'propose',
      'seatInvited',
      'setNonceSecret',
      'setThreshold',
      'writeSecretCopy'
    ]);
    /* RED WHEN: a read says yes too soon, so a call is never sent, or never says yes, so a person pays for it again. */
    for (const [circuit, each] of looked) expect(each, circuit).toEqual(each.map(() => [false, true]));
  });
});
