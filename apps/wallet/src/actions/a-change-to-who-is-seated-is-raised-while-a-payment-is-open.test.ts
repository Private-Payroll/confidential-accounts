/* A change to who is seated or to the approvals the company needs is raised from the wallet while a run or a one-off payment is open, and passes it over. */
import type { ActIntent } from 'midnight-identity/profile/request';
import { describe, expect, it } from 'vitest';

import {
  ADA,
  BO,
  CO,
  keptNow
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { setUpRunsOn } from './actions-set-up-first.test-support.js';
import { aCompanyOf, runIntent } from './company-harness.test-support.js';

describe('A CHANGE TO WHO IS SEATED IS RAISED WHILE A RUN OR A ONE-OFF PAYMENT IS OPEN', { timeout: 160_000 }, () => {
  const company = aCompanyOf({ people: 0, vendors: 2, vaults: 2, proposals: 0 });
  it('raises and carries out a change of the approvals the company needs with a payroll run open, and leaves the run open', async () => {
    await setUpRunsOn(company)['raise-run']!(0);
    const open = async () =>
      (await keptNow.at(CO).read((reads) => reads.listProposals()))
        .filter((p) => (p as { readonly status?: string }).status === 'open')
        .map((p) => p.id);
    const before = await open();
    expect(before).toHaveLength(1);
    const changed = await runIntent(
      'change-threshold',
      { name: 'change-threshold', fields: { ...company.fields, threshold: '1' } },
      company,
      ADA.person
    );
    /* RED WHEN: finding whether the change is already open opens the run, whose payments a change to who is seated never reads, and the change is refused. */
    expect(changed.told['state']).toBe('carried-out');
    expect(await open()).toEqual(before);
  });

  it('raises a change of the approvals the company needs with a one-off payment open, carries it out from the second seat, and leaves the payment open', async () => {
    const open = async () =>
      (await keptNow.at(CO).read((reads) => reads.listProposals()))
        .filter((p) => (p as { readonly status?: string }).status === 'open')
        .map((p) => p.id);
    const threshold = (to: string): ActIntent => ({
      name: 'change-threshold',
      fields: { ...company.fields, threshold: to }
    });
    /* Two approvals asked, so the one-off payment raised next is left open, waiting for a second seat. */
    expect((await runIntent('change-threshold', threshold('2'), company, ADA.person)).told['state']).toBe(
      'carried-out'
    );
    const before = await open();
    await company.oneOffRaised();
    const oneOff = (await open()).filter((id) => !before.includes(id));
    expect(oneOff).toHaveLength(1);
    const raised = await runIntent('change-threshold', threshold('1'), company, ADA.person);
    /* RED WHEN: finding whether the change is already open opens the one-off payment, whose payment a change to who is seated never reads, and the change is refused. */
    expect(raised.told['state']).toBe('waiting-for-approvals');
    const change = (await open()).filter((id) => !before.includes(id) && !oneOff.includes(id));
    expect(change).toHaveLength(1);
    const approved = await runIntent(
      'approve-proposal',
      {
        name: 'approve-proposal',
        fields: { ...company.fields, proposal: change[0]!, kind: 'threshold', threshold: '1' }
      },
      company,
      BO.person
    );
    expect(approved.told['state']).toBe('carried-out');
    /* RED WHEN: the change carried out closes or changes the one-off payment it passed over. */
    expect(await open()).toEqual([...before, ...oneOff]);
  });
});
