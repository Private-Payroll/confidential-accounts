import { ACT_INTENTS } from 'midnight-identity/profile/act-intents';
import { assets } from 'vaults-core/core/assets.js';
import { describe, expect, it, vi } from 'vitest';

import { intent, WORDS } from './a-company-reach.test-support.js';

const VAULT = 'ab'.repeat(32);
/** Whatever else an act's window reads before the passkey, given as an ask that names every field it takes. */
const FIELD: Readonly<Record<string, string>> = {
  vault: VAULT,
  called: 'Payroll',
  token: String(assets.all()[0]?.code),
  amount: '5',
  threshold: '2',
  count: '2',
  bands: '100:1,500:2,900:2,1000:3',
  periodLimit: '1000',
  periodStart: '0',
  periodLength: '2592000'
};

/** Every act whose ask names a vault, but the approval, whose window is its kind's. */
const NAMING = [
  'create-vault',
  'private-deposit',
  'public-deposit',
  'one-off-payment',
  'retire-vault',
  'change-threshold',
  'set-spending-policy',
  'raise-run',
  'pay-run',
  'rotate-vault-secrets'
] as const;

describe('a window names a vault by its name', () => {
  it('no words of the wallet take a vault in its own place', () => {
    /* RED WHEN: a line of any window prints the vault it is handed, which has only ever been its address. */
    expect(Object.entries(WORDS).filter(([, words]) => words.includes('{vault}'))).toEqual([]);
  });

  it('every act that names a vault may carry the name the page gives it, and shows that and no address before the passkey', async () => {
    vi.stubGlobal('window', { location: { hostname: 'localhost', origin: 'http://localhost' } });
    const { ACTIONS } = await import('./registry.js').finally(() => vi.unstubAllGlobals());
    const named = Object.entries(ACT_INTENTS).filter(([, shape]) => 'vault' in shape.fields);
    /* RED WHEN: an act that names a vault is not one whose window is read here. */
    expect(named.map(([name]) => name).sort()).toEqual([...NAMING, 'approve-proposal'].sort());
    /* RED WHEN: an act names a vault and its window has no name to show for it. */
    expect(named.filter(([, shape]) => !('called' in shape.fields)).map(([name]) => name)).toEqual([]);
    for (const name of NAMING) {
      const fields = Object.fromEntries(
        Object.entries(ACT_INTENTS[name].fields).map(([k, kind]) => [k, FIELD[k] ?? FIELD[kind] ?? 'x'])
      );
      const said = JSON.stringify(await ACTIONS[name].shown(intent(name, fields)));
      /* RED WHEN: a window shows the address of the vault it is asked about, or not the name the page gives it. */
      expect(said, name).not.toContain(VAULT);
      expect(said, name).toContain('Payroll');
    }
  });
});
