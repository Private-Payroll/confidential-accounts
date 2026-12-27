/* The company's vault routes through a view: every send into or out of a vault is a write through it, checked just
 * before and sent to the vault's own route; its chain and payout state are read once each until a send. */
import { describe, expect, it } from 'vitest';

import { companyViewFor, viewHeldOver } from './company-view.js';
import { type ServiceCall, serviceSource } from './records-source.js';
import { treeKeptInMemory } from './tree-kept-here.js';
import { vaultServiceThrough } from './vault-service-through-the-view.js';

/** How many records a manifest ask names. */
const recordsIn = (body: unknown): number => {
  const parsed: unknown = JSON.parse(String(body));
  return typeof parsed === 'object' && parsed !== null && 'records' in parsed && Array.isArray(parsed.records)
    ? parsed.records.length
    : 0;
};

const VAULT = 'ab'.repeat(32);
const HOLDERS = {
  seats: ['aa'],
  approvals: 1,
  adoptedVaults: [VAULT],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null
};

const aCompany = () => {
  const asked: string[] = [];
  const state = {
    directory: 0,
    refuse: false,
    unmarked: false,
    down: null as null | { readonly status?: number; readonly code?: string }
  };
  const call: ServiceCall = async (path, init) => {
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${path}`);
    if (path.endsWith('/directory')) return { filings: state.directory === 0 ? [] : [{ version: state.directory }] };
    if (path.endsWith('/manifest/newest')) return { versions: Array.from({ length: recordsIn(init?.body) }, () => 0) };
    if (state.refuse && method === 'POST')
      throw Object.assign(new Error('the fee payer could not pay. Nothing was sent.'), { nothingWasSent: true });
    if (state.unmarked && method === 'POST') throw new Error('the fee payer could not pay. Nothing was sent.');
    if (state.down !== null && method === 'POST')
      throw Object.assign(new Error('our service took nothing. Nothing was sent.'), {
        nothingWasSent: true,
        ...state.down
      });
    if (method === 'POST') return { txRef: `ref ${path.split('/').at(-1)}`, transactionHash: null, vault: VAULT };
    return { vault: VAULT, at: path.split('/').at(-1) };
  };
  const held = viewHeldOver((from) =>
    companyViewFor(
      serviceSource(call, 'acc_1'),
      {
        holders: async () => HOLDERS,
        onChain: async () => {
          throw new Error('no anchors here');
        },
        builder: {
          anchorHeads: async () => {
            throw new Error('no heads here');
          }
        },
        kept: () => treeKeptInMemory()
      },
      async () => {
        throw new Error('no held read here');
      },
      from
    )
  );
  return { asked, state, held, service: vaultServiceThrough(held) };
};

const posts = (asked: readonly string[]) => asked.filter((a) => a.startsWith('POST /api/accounts/acc_1/vaults'));

describe("A VAULT'S ROUTES GO THROUGH THE COMPANY'S VIEW", () => {
  it('has the service record a vault through its one route, the company read again once just before', async () => {
    const c = aCompany();
    await c.service.made(VAULT);
    /* RED WHEN: a vault made is told to another route, or around the view. */
    expect(posts(c.asked)).toEqual(['POST /api/accounts/acc_1/vaults']);
    /* RED WHEN: it is told without the company being read again just before: one read of the directory to begin, and one more. */
    expect(c.asked.filter((a) => a.endsWith('/directory'))).toHaveLength(2);
  });

  it('has nothing recorded when the company changed since the view read it', async () => {
    const c = aCompany();
    await c.held.current().list('vaults');
    c.state.directory = 1;
    /* RED WHEN: a vault is recorded while another signer's change to the company goes unseen. */
    await expect(c.service.made(VAULT)).rejects.toThrow(/Another signer changed the company/u);
    expect(posts(c.asked)).toEqual([]);
  });

  it("keeps the service's mark that nothing was sent on a refused write", async () => {
    const c = aCompany();
    c.state.refuse = true;
    /* RED WHEN: a refusal loses whether anything was sent, so the act cannot say it is safe to try again. */
    await expect(c.service.made(VAULT)).rejects.toMatchObject({ nothingWasSent: true });
  });

  it('reads a refusal as nothing sent by its mark alone, never by its words', async () => {
    const c = aCompany();
    c.state.unmarked = true;
    /* RED WHEN: a refusal whose words say nothing was sent, with no mark, is read as safe to send again. */
    await expect(c.service.made(VAULT)).rejects.toMatchObject({ nothingWasSent: false });
  });

  it("keeps the service's status and code on a write it refused", async () => {
    for (const down of [{ status: 503 }, { status: 502 }, { code: 'fee-not-paid' }]) {
      const c = aCompany();
      c.state.down = down;
      const refused = await c.service.made(VAULT).catch((e: unknown) => e);
      expect(refused).toMatchObject({ nothingWasSent: true, ...down });
    }
  });
});
