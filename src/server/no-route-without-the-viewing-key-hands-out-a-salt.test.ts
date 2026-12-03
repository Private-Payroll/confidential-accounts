import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/** No route that does not take the company's viewing key hands out a run's salt or a payee's path. */

const SERVER = join(__dirname);
/** Every file that declares a route, the fee payer's included. */
const FILES = [
  'index.ts',
  'sign-in-routes.ts',
  'account-routes.ts',
  'payslip-routes.ts',
  'vault-creation-and-deposit-routes.ts',
  'vault-start-routes.ts',
  'call-state-routes.ts',
  'fee-routes.ts',
  'vault-payment-out-routes.ts',
  'contract-holders-routes.ts',
  'vault-records-route.ts',
  'vault-artefacts.ts',
  'proposal-approval-routes.ts',
  'proposal-withdrawal-routes.ts',
  'proposal-raise-routes.ts',
  'proposal-chain-call-routes.ts',
  'proposal-closed-routes.ts',
  'signer-routes.ts',
  'run-routes.ts',
  '../fee-payer/service.ts',
  'account-creation.ts',
  'company-pay-key-routes.ts',
  'company-records-route.ts',
  'invitations-route.ts',
  'people-route.ts',
  'readers-route.ts',
  'record-manifest-route.ts',
  'seat-directory-route.ts',
  'super-admin-changes-kept.ts'
];

/** What carries a run's salt or a payee's merkle path, or what either can be rebuilt from. */
const HANDS_OUT = ['assemblePrivatePayments', 'payeeArgs', 'pathFor', 'proposalSalt', '.leaves'];

/** Routes whose text names one of them and that hand none of it out, each with why. */
const NAMES_ONLY: Readonly<Record<string, string>> = {
  'POST /api/accounts/:id/creation/pay-key/proposal':
    'takes the salt in to check the proposal id and answers with neither',
  'POST /api/invites/:id/seats-named': 'its leaves are the seats the asker named, not payee leaves'
};

/** Each route declaration in a file, with the text of its handler up to the next one. */
const routesIn = (file: string) => {
  const text = readFileSync(join(SERVER, file), 'utf8');
  const at = [...text.matchAll(/^\s*(?:app|router|r)\.(get|post|put|patch|delete)\(['`]([^'`]+)['`]/gmu)];
  return at.map((m, i) => ({
    file,
    route: `${m[1]!.toUpperCase()} ${m[2]}`,
    body: text.slice(m.index!, i + 1 < at.length ? at[i + 1]!.index : text.length)
  }));
};

describe('no route that does not take the viewing key returns a salt or a path', () => {
  it('EVERY ROUTE THAT REACHES A SALT OR A PATH IS ONE OF THESE, AND EACH TAKES THE VIEWING KEY', () => {
    const all = FILES.flatMap(routesIn);
    /* RED WHEN the walk stops finding routes: it would then pass by finding none. */
    expect(all.length).toBeGreaterThan(60);
    const named = all.filter((r) => HANDS_OUT.some((f) => r.body.includes(f)));
    /* RED WHEN a route named as handing nothing out stops naming one, so its entry is stale. */
    expect(
      named
        .filter((r) => r.route in NAMES_ONLY)
        .map((r) => r.route)
        .sort()
    ).toEqual(Object.keys(NAMES_ONLY).sort());
    const reaching = named.filter((r) => !(r.route in NAMES_ONLY));
    /* RED WHEN a route is added that reaches one of them, or one of these stops doing so. */
    expect(reaching.map((r) => r.route).sort()).toEqual([]);
    for (const r of reaching) {
      /* RED WHEN any of them reads its viewing key from anywhere but its own body, or not at all. */
      expect(r.body, r.route).toMatch(/viewingKey: z\.string\(\)/u);
      /* RED WHEN the key it reads is not the one it hands on. */
      expect(r.body, r.route).toMatch(/\bb(?:\.data)?\.viewingKey\b/u);
    }
  });
});
