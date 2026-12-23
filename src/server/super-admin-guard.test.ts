/**
 * A super admin with no seat is let in by a request its committee key signed, and by nothing else.
 * The gate of the committee-change routes, over real HTTP and the real database, with the ledger's own signatures and a stand-in chain read.
 */

import * as L from '@midnightntwrk/ledger-v9';
import express from 'express';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import {
  SUPER_ADMIN_HEADER,
  superAdminHeaderFor,
  superAdminRequestBytes
} from 'vaults-core/midnight/super-admin-request.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyCheck } from './readers-route.js';
import { companyScopeOf } from './request-scope.js';
import { superAdminOrMember } from './super-admin-guard.js';

const CO = 'acc_super';
const ACCOUNT = 'c0'.repeat(32);
const holder = () => {
  const secret = L.sampleSigningKey();
  return { secret, key: L.signatureVerifyingKey(secret) };
};
const ADMIN = holder();
const JOINING = holder();
const STRANGER = holder();
/* The chain holds the company's account by ADMIN's key alone, at counter 4; a change kept at that counter adds JOINING. */
let chain: AuthorityRead = {
  state: 'read',
  address: ACCOUNT,
  authority: { committee: [ADMIN.key], threshold: 1, counter: 4n, shape: 'one-key', hasDuplicateMembers: false }
};
const headerOf = (who: ReturnType<typeof holder>, company = CO, user = 'sam', account = ACCOUNT) =>
  superAdminHeaderFor({
    key: who.key,
    signature: L.signData(who.secret, superAdminRequestBytes(company, user, account)).value
  });

const db = aDatabaseForThisFile();
let base = '';
let server: ReturnType<express.Express['listen']>;
beforeAll(async () => {
  const scope = await aCompanyMade(db().store, aSealedAccount(CO, ['ada']));
  await db()
    .store.at(scope)
    .write((ops) =>
      ops.putCommitteeSignatures(
        {
          accountId: CO,
          address: ACCOUNT,
          counter: '4',
          proposed: [{ to: { committee: [ADMIN.key, JOINING.key], threshold: 1 }, signatures: [] }],
          sentAt: null
        },
        0
      )
    );
  const app = express();
  const gate = superAdminOrMember({
    member: companyCheck,
    store: db().store,
    companyAddress: async () => ACCOUNT,
    authorityOf: async () => chain
  });
  app.get(
    '/api/accounts/:id/committee-change',
    signedInByTheTestHeader(() => db().sql),
    gate,
    (_req, res) => {
      res.json({ in: companyScopeOf(res).company });
    }
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
const asks = (person: string, header?: string, company = CO) =>
  fetch(`${base}/api/accounts/${company}/committee-change`, {
    headers: { 'x-test-person': person, ...(header === undefined ? {} : { [SUPER_ADMIN_HEADER]: header }) }
  }).then(async (r) => {
    const answered: unknown = await r.json();
    return { status: r.status, body: answered };
  });

describe('THE ROUTES OF A CHANGE OF THE COMMITTEE, FOR A SUPER ADMIN WITH NO SEAT', () => {
  it("a request with no super admin header is judged as a member's", async () => {
    expect(await asks('ada')).toEqual({ status: 200, body: { in: CO } });
    /* RED WHEN: a person who is neither a member nor a signed super admin is let in. */
    expect((await asks('sam')).status).toBe(404);
  });

  it('a key on the committee holding the account on the chain is let in, for the person and company it signed', async () => {
    /* RED WHEN: a super admin with no seat is refused, or let in under no scope of this company. */
    expect(await asks('sam', headerOf(ADMIN))).toEqual({ status: 200, body: { in: CO } });
    /* RED WHEN: a signed request is let in for a person it was not signed for, so a request seen once lets anyone in. */
    expect(await asks('eve', headerOf(ADMIN))).toMatchObject({ status: 403, body: { refused: 'not-signed' } });
    expect(await asks('sam', headerOf(ADMIN, 'acc_other'))).toMatchObject({
      status: 403,
      body: { refused: 'not-signed' }
    });
    /* RED WHEN: a request signed for another account, whose label the wallet checked, is let in for this company's. */
    expect(await asks('sam', headerOf(ADMIN, CO, 'sam', 'c1'.repeat(32)))).toMatchObject({
      status: 403,
      body: { refused: 'not-signed' }
    });
  });

  it("a key off the committee is refused, unless a change kept at the account's counter names it joining", async () => {
    /* RED WHEN: any key that signs its own request is let in, whatever the chain shows holding the account. */
    expect(await asks('sam', headerOf(STRANGER))).toMatchObject({
      status: 403,
      body: { refused: 'not-a-super-admin', nothingWasSent: true }
    });
    /* RED WHEN: a key joining in a kept change cannot read or send the change it must sign. */
    expect((await asks('sam', headerOf(JOINING))).status).toBe(200);
    /* RED WHEN: a change kept at a counter the chain has moved past still lets its joining keys in. */
    chain = {
      state: 'read',
      address: ACCOUNT,
      authority: { committee: [ADMIN.key], threshold: 1, counter: 5n, shape: 'one-key', hasDuplicateMembers: false }
    };
    expect((await asks('sam', headerOf(JOINING))).status).toBe(403);
    expect((await asks('sam', headerOf(ADMIN))).status).toBe(200);
  });

  it('a header in no shape the service reads, or a chain it cannot read, lets nobody in', async () => {
    expect(await asks('sam', '{"key":1}')).toMatchObject({ status: 400, body: { refused: 'not-a-request' } });
    expect((await asks('sam', headerOf(ADMIN), 'acc_none')).status).toBe(404);
    chain = { state: 'unreachable', address: ACCOUNT, why: 'the indexer did not answer' };
    /* RED WHEN: a chain read that failed is taken as the committee, and a key is let in on it. */
    expect(await asks('sam', headerOf(ADMIN))).toMatchObject({ status: 503, body: { refused: 'chain-unread' } });
  });
});
