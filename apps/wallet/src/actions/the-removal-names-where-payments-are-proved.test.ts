/** The line a removal's window shows of the proof server in force: which, who chose it, and whether the removal ends it. */
import type * as ProverHere from 'vaults-web-shared/company-prover-here.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import type { CompanyReach } from './company-reach.js';
import { provedAtSaid } from './proved-at-said.js';

type Read = Awaited<ReturnType<typeof ProverHere.companyProverHere>>;
let read: () => Promise<Partial<Read>>;
vi.mock('vaults-web-shared/company-prover-here.js', async (real) => ({
  ...(await real<typeof ProverHere>()),
  companyProverHere: () => read()
}));

const ADA = 'a1'.repeat(32);
const BO = 'b0'.repeat(32);
const SIGNERS = [{ leafCommitment: ADA.toUpperCase(), name: 'Ada' }];
const AT = 'https://prover.acme.example';
const r = standIn<CompanyReach>({});
const forTheRemovalOf = async (leaf: string, now: Partial<Read>) => {
  read = async () => ({ unread: null, inForce: null, ...now });
  return provedAtSaid(r, leaf, SIGNERS);
};

describe("WHERE THE COMPANY'S PAYMENTS ARE PROVED, IN A REMOVAL'S WINDOW", () => {
  it("the company's own server ends with any removal; a hosted one only with its chooser's", async () => {
    const own = { inForce: { choice: { prover: 'own', at: AT }, seat: ADA } } as const;
    const hosted = { inForce: { choice: { prover: 'hosted', id: 'midnight' }, seat: ADA } } as const;
    const ends = 'act.remove-signer.confirm.proved-at-ends';
    /* RED WHEN: the person who removes a signer is not told which server stops proving, who chose it, or that it stops. */
    expect(await forTheRemovalOf(BO, own)).toEqual([{ key: ends, values: { service: AT, name: 'Ada' } }]);
    expect(await forTheRemovalOf(ADA, hosted)).toEqual([{ key: ends, values: { service: 'Midnight', name: 'Ada' } }]);
    expect(await forTheRemovalOf(BO, hosted)).toEqual([
      { key: 'act.remove-signer.confirm.proved-at-stays', values: { service: 'Midnight', name: 'Ada' } }
    ]);
  });

  it('a chooser the list of signers does not name is said to be unnamed', async () => {
    const at = { inForce: { choice: { prover: 'own', at: AT }, seat: 'ee'.repeat(32) } } as const;
    /* RED WHEN: the sentence runs on into "which a seat the roster does not name chose". */
    expect(await forTheRemovalOf(BO, at)).toEqual([
      { key: 'act.remove-signer.confirm.proved-at-ends-unnamed', values: { service: AT } }
    ]);
  });

  it('nothing is said where payments are proved on the device', async () => {
    expect(await forTheRemovalOf(BO, {})).toEqual([]);
    expect(await forTheRemovalOf(BO, { inForce: { choice: { prover: 'device' }, seat: ADA } })).toEqual([]);
  });

  it('a choice that is withheld, or never answered, is said as not read and holds up no removal', async () => {
    const unread = [{ key: 'act.remove-signer.confirm.proved-at-unread' }];
    expect(await forTheRemovalOf(BO, { unread: 'the service did not give it' })).toEqual(unread);
    read = () => new Promise(() => undefined);
    /* RED WHEN: a service that is silent keeps a signer from being removed. */
    expect(await provedAtSaid(r, BO, SIGNERS, 5)).toEqual(unread);
  });
});
