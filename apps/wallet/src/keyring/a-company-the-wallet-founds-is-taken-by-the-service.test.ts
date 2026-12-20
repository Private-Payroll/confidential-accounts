import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor, withTheFounding, withTheKeysRead } from 'midnight-identity/profile/keyring-answer';
import { type KeyringRequest, parseAsk } from 'midnight-identity/profile/request';
import { afterEach, describe, expect, it } from 'vitest';

import * as creation from '../../../../packages/web-shared/src/company-creation.js';
import * as keyring from '../../../../packages/web-shared/src/keyring.js';
import { openKeyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import type { Openable, WalletWindow } from '../../../../packages/web-shared/src/wallet-sign-in.js';
import type { Sealed } from '../../../../src/core/crypto.js';
import { PostgresStore } from '../../../../src/db/postgres-store.js';
import { PostgresCompanyRecords } from '../../../../src/db/vault-records.js';
import { aCompanyCreatedOnTheLedger } from '../../../../src/server/company-made-on-the-device.js';
import { savedKeysSealKey } from '../../../../src/testing/a-wallet-founds-a-company.js';
import { freshDatabase } from '../../../../src/testing/fresh-store.js';
import { aSignInIssued, theMembersScope } from '../../../../src/testing/scopes-through-their-checks.js';
import { foundTheCompanyInTheWallet } from './found-company.js';
import type { KeyringMark, KeyringMarks } from './held-keyring.js';
import { refuseIfItCarriesASecret } from './nothing-secret-crosses.js';
import { keysReadForThePage } from './read-for-the-page.js';

// A company created from the page is one the service takes: the wallet answers the page, and the route's own handler
// takes the body sent, on a chain wiring, with no stand-in between.
const PAGE = 'https://payroll.example';
const WALLET = 'https://wallet.example';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const PERSON = { id: 'usr_a', email: null, name: 'Priya' };
const identity = identityFromWords(TEST_MNEMONIC);

/** A wallet tab that answers each keyring ask with the wallet's own code, as its approve screen composes it. */
class WalletAsItAnswers implements Openable {
  private readonly seen = new Map<string, KeyringMark>();
  private readonly marks: KeyringMarks = {
    markOf: (p) => this.seen.get(p) ?? null,
    raise: (p, m) => {
      this.seen.set(p, m);
    }
  };
  private handler: ((event: MessageEvent) => void) | null = null;
  private readonly tab = {
    postMessage: (m: unknown) => {
      void this.onAsk(m);
    }
  };
  open(): WalletWindow | null {
    return this.tab;
  }
  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
    queueMicrotask(() => this.deliver({ schema: READY_PING }));
  }
  removeEventListener(): void {
    this.handler = null;
  }
  setTimeout(): number {
    return 0;
  }
  clearTimeout(): void {
    /* nothing to clear */
  }
  private deliver(data: unknown): void {
    this.handler?.(
      Object.defineProperty(new MessageEvent('message', { origin: WALLET, data }), 'source', { value: this.tab })
    );
  }
  private async onAsk(message: unknown): Promise<void> {
    let answer: unknown;
    try {
      const ask = parseAsk(message, PAGE, Date.now());
      if (ask.kind !== 'keyring') throw new Error('only the saved keys are asked for here');
      const request = ask as KeyringRequest;
      const at = Date.now();
      const holds = (a: string): boolean => a === ADDRESS;
      if (request.drawLabel) {
        const label = drawCompanyLabel();
        const founded = await foundTheCompanyInTheWallet({ identity, request, label, marks: this.marks });
        answer = withTheKeysRead(
          withTheFounding(
            keyringReleaseFor(identity, request, at, holds, () => label),
            { founded: founded.founded, sealed: founded.sealed, ifVersion: founded.ifVersion }
          ),
          founded.read
        );
      } else {
        const released = keyringReleaseFor(identity, request, at, holds);
        const here = keysReadForThePage({ identity, request, marks: this.marks });
        answer = here === null ? released : withTheKeysRead(released, here.read);
      }
      refuseIfItCarriesASecret(answer);
    } catch {
      answer = { schema: 'nothing-given' };
    }
    queueMicrotask(() => this.deliver(answer));
  }
}

/** The service: the saved keys as PUT /api/me/keys keeps them, and POST /api/accounts answered by its own route handler. */
async function theService() {
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const records = await PostgresCompanyRecords.open(sql);
  const answered: { status: number; body: Record<string, unknown> }[] = [];
  const sent: unknown[] = [];
  let saved: { bundle: unknown; version: number } = { bundle: null, version: 0 };
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const route = `${String(init?.method ?? 'GET')} ${String(input)}`;
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const as = new Headers(init?.headers).get('x-signed-in-as') ?? '';
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
    switch (route) {
      case 'GET /api/me/keys':
        return json(200, { keyBundle: saved.bundle, version: saved.version });
      case 'PUT /api/me/keys':
        if (saved.bundle !== null && body.ifVersion !== saved.version)
          return json(409, { error: 'your saved keys changed since they were read' });
        saved = { bundle: body.keyBundle, version: saved.version + 1 };
        return json(200, { version: saved.version });
      case 'POST /api/accounts': {
        sent.push(body);
        const answer = await aCompanyCreatedOnTheLedger(
          {
            store,
            ledger: { wiring: 'chain', takesCompaniesFromTheirFoundingSigner: true },
            records
          },
          async () => (await aSignInIssued(sql, store, as)).signed,
          body
        );
        answered.push(answer!);
        return json(answer!.status, answer!.body);
      }
      default:
        return json(404, { error: `no route for ${route}` });
    }
  };
  return { sql, store, answered, sent, saved: () => saved };
}

/** The saved keys as kept, refused unless sealed. */
const sealedOf = (v: unknown): Sealed => {
  if (typeof v !== 'object' || v === null || !('iv' in v) || !('tag' in v) || !('body' in v))
    throw new Error('not sealed');
  const { iv, tag, body } = v;
  if (typeof iv !== 'string' || typeof tag !== 'string' || typeof body !== 'string') throw new Error('not sealed');
  return { iv, tag, body };
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
});

describe('A COMPANY CREATED FROM THE PAGE', () => {
  it("is founded in the wallet and taken by the service as one its founding signer's device made", async () => {
    const service = await theService();
    keyring.signedInByAnotherScreen({ user: PERSON, address: ADDRESS, created: true, session: {} });

    const started = await creation.startCompanyHeldFromTheStart(
      { name: 'Acme Ltd', signers: [{ name: 'Priya', role: 'admin' }], threshold: 1 },
      WALLET,
      new WalletAsItAnswers(),
      PAGE
    );

    /* RED WHEN: the founding the page reads back from the wallet's release loses a field the service requires of a company made on the device (its address source or wiring), so Create a company is refused at step 1. */
    expect(service.answered).toEqual([{ status: 201, body: { account: { id: started.accountId }, state: 'made' } }]);
    /* RED WHEN: the service records a company other than the one the wallet founded under the label it drew. */
    const madeHere = service.store.at(await theMembersScope(service.sql, PERSON.id, started.accountId));
    expect(await madeHere.read((reads) => reads.getAccount())).toMatchObject({
      id: started.accountId,
      companyLabel: started.label,
      contractAddress: null,
      addressSource: null,
      wiring: 'chain'
    });
    const kept = openKeyring(
      sealedOf(service.saved().bundle),
      savedKeysSealKey(identity, { requester: { origin: PAGE, name: 'x', rdns: 'x' }, person: PERSON.id })
    ).keyring.creations![started.accountId]!;
    /* RED WHEN: the page sends the service a company other than the one the wallet founded and kept in the saved keys, field for field. */
    expect(service.sent).toEqual([kept.request]);
  });
});
