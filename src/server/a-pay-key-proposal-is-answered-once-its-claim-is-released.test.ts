/** The pay-record key's proposal is answered only once its claim is released, so a request right after it is never told another holds it. */
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonical, type Hex, newSigningKeypair, seal } from '../core/crypto.js';
import { signProposalFiling } from '../core/proposal-filing.js';
import type { AccountDeploy } from '../core/types.js';
import { CompanyWritesAt } from '../db/company-at.js';
import { PostgresStore } from '../db/postgres-store.js';
import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import { aSealedAccount } from '../testing/a-sealed-account-of-members.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { portOf } from '../testing/port-of.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { payKeyRoutes } from './company-pay-key-routes.js';
import { companyCheck } from './readers-route.js';

const SEAT = newSigningKeypair();
const CHAIN_ID = 'cd'.repeat(32) as Hex;
const ACCOUNT = aSealedAccount('acc_1', ['ada']);
const RECORDED: AccountDeploy = {
  accountId: 'acc_1',
  address: 'ab'.repeat(32) as Hex,
  foundingKey: { tag: 'schnorr', value: 'ef'.repeat(32) },
  deploy: 'AA==',
  insert: 'AA==',
  recordedAt: new Date().toISOString()
};
/** The company's first state, signed by its founding seat: the seat the proposal must be signed by. */
const FIRST_STATE: SealedCompanyRecord = {
  company: 'acc_1',
  kind: 'state',
  id: '0',
  version: 1,
  keyEpoch: 0,
  sealed: { iv: '00', tag: '11', body: '22' },
  wrapped: [],
  filedBy: { publicKey: SEAT.publicKey, signature: '00'.repeat(64) }
};
const FILING = signProposalFiling(
  'acc_1',
  {
    id: 'prp_PayKeyRecord',
    digest: '12'.repeat(32) as Hex,
    chainId: CHAIN_ID,
    keyEpoch: 0,
    createdAt: new Date().toISOString(),
    sealed: seal(canonical({ kind: 'pay-key' }), '11'.repeat(32))
  },
  SEAT.secret
);

let server: ReturnType<express.Express['listen']>;
let base: string;
/** Steps the chain was asked to send, in order. */
let sent: string[];

beforeEach(async () => {
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const scope = await aCompanyMade(store, ACCOUNT);
  await store.at(scope).write((ops) => ops.recordAccountDeploy(RECORDED));
  sent = [];
  const app = express();
  app.use(express.json());
  const r = express.Router();
  payKeyRoutes(
    r,
    {
      store,
      ledger: { wiring: 'simulated' },
      records: {
        under: () => ({ get: async (kind, id) => (kind === 'state' && id === '0' ? FIRST_STATE : null) })
      },
      proposalIdOf: () => CHAIN_ID
    },
    {
      guard: [signedInByTheTestHeader(() => sql), companyCheck],
      accountOf: async () => ACCOUNT,
      standingOf: async () => 'pay-key-owed',
      /* A raise the chain refuses: answered as a refused step is, with nothing sent. */
      send: async (answer, _accountId, what) => {
        sent.push(what);
        await answer(422, { nothingWasSent: true, error: 'the chain refused this raise. Nothing was sent.' });
        return null;
      }
    }
  );
  app.use(r);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const filePayKey = async (tx?: string): Promise<number> =>
  (
    await fetch(`${base}/api/accounts/acc_1/creation/pay-key/proposal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-person': 'ada' },
      body: JSON.stringify({ proposal: FILING, proposalSalt: '34'.repeat(32), ...(tx === undefined ? {} : { tx }) })
    })
  ).status;

/** Every release of a claim made slower than an answer, so an answer written before its release reaches the caller first. */
const releasedSlowly = () => {
  const release = CompanyWritesAt.prototype.releaseClaim;
  return vi.spyOn(CompanyWritesAt.prototype, 'releaseClaim').mockImplementation(async function (
    this: CompanyWritesAt,
    key,
    position
  ) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await release.call(this, key, position);
  });
};

describe("THE PAY-RECORD KEY'S PROPOSAL IS ANSWERED ONCE ITS CLAIM IS RELEASED", () => {
  it('A PROPOSAL WRITTEN DOWN IS ANSWERED AFTER ITS CLAIM IS RELEASED, SO THE SAME PROPOSAL SENT RIGHT AFTER IS NOT HELD', async () => {
    const slow = releasedSlowly();
    try {
      // RED WHEN the proposal's claim is released after its answer has gone, so the next request is told another holds it.
      expect([await filePayKey(), await filePayKey()]).toEqual([201, 200]);
    } finally {
      slow.mockRestore();
    }
  });

  it('A RAISE THE CHAIN REFUSES IS ANSWERED AFTER BOTH ITS STEP AND ITS PROPOSAL ARE RELEASED', async () => {
    const slow = releasedSlowly();
    try {
      // RED WHEN the refused raise is answered while the proposal's own claim is still held.
      expect([await filePayKey('AA=='), await filePayKey('AA==')]).toEqual([422, 422]);
      expect(sent).toHaveLength(2);
    } finally {
      slow.mockRestore();
    }
  });
});
