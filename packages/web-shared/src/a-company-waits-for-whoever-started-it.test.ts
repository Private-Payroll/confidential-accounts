import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import { parseAsk } from 'midnight-identity/profile/request';
import { readSealedKeyring, type SealedKeyring } from 'midnight-identity/profile/unlock';
import { afterEach, describe, expect, it } from 'vitest';

import { seal, unseal } from '../../../src/core/crypto.js';
import { KEYRING_PURPOSE, keyringAsk } from '../../../src/core/wallet-unlock.js';
import {
  foundedAsTheWalletAnswers,
  keyringAsTheWalletAnswers,
  savedKeysSealKey
} from '../../../src/testing/a-wallet-founds-a-company.js';
import { bodyField } from '../../../src/testing/answer-body.js';
import { accountAddressFrom } from '../../../src/testing/branded-ids.js';
import * as creation from './company-creation.js';
import * as keyring from './keyring.js';
import { openKeyring, type SavedCreation } from './keyring-blob.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/* A reloaded tab takes back the address a sign-in was for only for the person the service says is signed in, so their
 * first keys are saved with no second sign-in; the wallet answering is the wallet's own code over the real conversation. */
const US = 'https://payroll.example';
const WALLET = 'https://wallet.example';
const ADDRESS_A = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const ADDRESS_B = 'mn_addr_test1zzzzzzzzzzzzzzzzzzzz';
const A = { id: 'usr_a', email: null, name: 'Priya' };
const B = { id: 'usr_b', email: null, name: 'Sam' };
const identity = identityFromWords(TEST_MNEMONIC);

/** A wallet that gives the keyring key only for the address it holds, and records the address each ask named. */
class WalletAtTheOtherEnd implements Openable {
  readonly askedFor: (string | null)[] = [];
  private handler: ((event: MessageEvent) => void) | null = null;
  private readonly tab = {
    postMessage: (m: unknown) => {
      this.onAsk(m);
    },
    messageSource: new MessageChannel().port1
  };
  constructor(private readonly holds: string) {}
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
    this.handler?.(new MessageEvent('message', { origin: WALLET, source: this.tab.messageSource, data }));
  }
  private onAsk(message: unknown): void {
    let answer: unknown;
    try {
      const ask = parseAsk(message, US, Date.now());
      if (ask.kind !== 'keyring') answer = { schema: 'a-sign-in' };
      else {
        this.askedFor.push(ask.signedInAs ?? null);
        const holds = (address: string) => address === this.holds;
        answer = ask.drawLabel
          ? foundedAsTheWalletAnswers(identity, ask, holds)
          : keyringAsTheWalletAnswers(identity, ask, holds);
      }
    } catch {
      answer = { schema: 'nothing-given' };
    }
    queueMicrotask(() => this.deliver(answer));
  }
}

/** The key the wallet above seals `person`'s saved keys under. */
const keyringHexFor = (person: string) =>
  savedKeysSealKey(identity, { requester: { origin: US, name: 'n', rdns: 'r' }, person });

/* Saved keys as the service keeps them, read in the shape they are kept in. */
const keptSealed = (bundle: unknown): SealedKeyring => {
  const sealed = readSealedKeyring(bundle);
  if (sealed === null) throw new Error('these saved keys are not kept in the shape saved keys are kept in');
  return sealed;
};

/** What `person`'s saved keys in `bundle` hold, opened as the wallet opens them. */
const openedFor = (bundle: unknown, person: string): unknown =>
  JSON.parse(unseal(keptSealed(bundle), keyringHexFor(person)));

const A_COMPANY = { name: 'Acme Ltd', signers: [{ name: 'Priya', role: 'admin' as const }], threshold: 1 };
const answerFor = (user: typeof A, address: string) => ({ user, address, created: true, session: {} });

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
});

/** A service keeping each person's saved keys apart, by who the request says it is for. */
function aService(opts: { signedIn: () => typeof A }) {
  const posted: { route: string; as: string | null; body: unknown }[] = [];
  const saved = new Map<string, { bundle: unknown; version: number }>();
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = `${String(init?.method ?? 'GET')} ${url}`;
    const signedInAs = bodyField(init?.headers, 'x-signed-in-as');
    const as = typeof signedInAs === 'string' ? signedInAs : null;
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    posted.push({ route, as, body });
    const json = (status: number, b: unknown): Response =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const who = opts.signedIn().id;
    const mine = saved.get(who) ?? { bundle: null, version: 0 };
    switch (route) {
      case 'GET /api/me':
        return json(200, { user: opts.signedIn(), accounts: [] });
      case 'GET /api/me/keys':
        return json(200, { keyBundle: mine.bundle, version: mine.version });
      case 'PUT /api/me/keys':
        saved.set(who, { bundle: bodyField(body, 'keyBundle'), version: mine.version + 1 });
        return json(200, { version: mine.version + 1 });
      case 'POST /api/accounts':
        return json(201, {
          account: { id: bodyField(bodyField(bodyField(body, 'founding'), 'account'), 'id') },
          state: 'made'
        });
      default:
        return json(404, { error: `no route for ${route}` });
    }
  };
  return {
    sent: (route: string) => posted.filter((p) => p.route === route),
    savedFor: (person: string) => saved.get(person)?.bundle ?? null,
    replaceSaved: (person: string, bundle: unknown) => {
      saved.set(person, { bundle, version: (saved.get(person)?.version ?? 0) + 1 });
    }
  };
}

/** The companies whose keys are in `bundle`, opened with `person`'s key. */
const companiesIn = (bundle: unknown, person: string): string[] =>
  Object.keys(Object(bodyField(openedFor(bundle, person), 'accounts')));

describe('a sign-in picked up after a reload', () => {
  /* RED WHEN: the address handed back is not taken, so a person with nothing saved must sign in again to create their first company; or it is taken from anywhere but what was handed back. */
  it('carries the address handed back, so a first company needs no second sign-in', async () => {
    const service = aService({ signedIn: () => A });
    expect(await keyring.resumeSession({ personId: A.id, address: ADDRESS_A })).toEqual(A);
    expect(keyring.signedInWallet()).toBe(ADDRESS_A);
    const wallet = new WalletAtTheOtherEnd(ADDRESS_A);
    const started = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    expect(wallet.askedFor).toEqual([ADDRESS_A]);
    expect(companiesIn(service.savedFor(A.id), A.id)).toEqual([started.accountId]);
  });

  /* RED WHEN: an address kept for somebody else is taken for the person signed in now, so their first keys could be saved under an account they did not sign in with. */
  it('takes no address kept for somebody else, and saves nothing', async () => {
    const service = aService({ signedIn: () => A });
    expect(await keyring.resumeSession({ personId: B.id, address: ADDRESS_B })).toEqual(A);
    expect(keyring.signedInWallet()).toBeNull();
    await expect(
      creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new WalletAtTheOtherEnd(ADDRESS_B), US)
    ).rejects.toBeInstanceOf(creation.FirstKeysNeedTheSignIn);
    expect(service.sent('POST /api/accounts')).toEqual([]);
  });

  /* RED WHEN: a wallet that does not hold the address handed back gives the key a person's first keys are saved under. */
  it('saves nothing when the wallet answering does not hold the address handed back', async () => {
    const service = aService({ signedIn: () => A });
    await keyring.resumeSession({ personId: A.id, address: ADDRESS_A });
    const elsewhere = new WalletAtTheOtherEnd(ADDRESS_B);
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, elsewhere, US)).rejects.toThrow();
    expect(elsewhere.askedFor).toEqual([ADDRESS_A]);
    expect(service.sent('POST /api/accounts')).toEqual([]);
    expect(service.sent('PUT /api/me/keys')).toEqual([]);
  });

  /* RED WHEN: picking a sign-in up with nothing handed back, as the legacy page does, starts taking an address from anywhere. */
  it('takes no address when nothing is handed back', async () => {
    aService({ signedIn: () => A });
    expect(await keyring.resumeSession()).toEqual(A);
    expect(keyring.signedInWallet()).toBeNull();
    for (const bad of [
      { personId: A.id, address: '' },
      { personId: '', address: ADDRESS_A }
    ]) {
      keyring.forgetLocally();
      await keyring.resumeSession(bad);
      expect(keyring.signedInWallet()).toBeNull();
    }
  });
});

describe("what a person's devices once kept of each company's roster", () => {
  /* RED WHEN: what devices believed of a roster before is written into the saved keys again - kept where the service can serve it older. */
  it('is not written into their saved keys again: the anchor on chain is what a later read is held to', async () => {
    const service = aService({ signedIn: () => A });
    service.replaceSaved(
      A.id,
      seal(
        JSON.stringify({
          accounts: {},
          rostersBelieved: { acc_old: { version: 3, digest: 'ab'.repeat(32), wallets: {} } }
        }),
        keyringHexFor(A.id)
      )
    );
    keyring.signedInByAnotherScreen(answerFor(A, ADDRESS_A));
    await keyring.openKeysWithWallet(WALLET, new WalletAtTheOtherEnd(ADDRESS_A), US);
    const started = await creation.startCompanyHeldFromTheStart(
      A_COMPANY,
      WALLET,
      new WalletAtTheOtherEnd(ADDRESS_A),
      US
    );
    const written = openedFor(service.savedFor(A.id), A.id);
    expect(companiesIn(service.savedFor(A.id), A.id)).toEqual([started.accountId]);
    expect(written).not.toHaveProperty('rostersBelieved');
  });
});

describe("what a person's devices kept of each company they have not finished", () => {
  /** The creation a founding named `name` keeps, as the wallet keeps it in `A`'s saved keys. */
  const kept = (name: string): SavedCreation => {
    const ask = parseAsk(
      keyringAsk({
        name: 'n',
        rdns: 'r',
        purpose: KEYRING_PURPOSE,
        nonce: 'n',
        expiresAt: Date.now() + 60_000,
        person: A.id,
        signedInAs: null,
        company: null,
        account: null,
        drawLabel: true,
        founding: {
          asked: { name, signer: { name: 'Priya', role: 'admin' } },
          keyring: { sealed: null, version: 0 }
        }
      }),
      US,
      Date.now()
    );
    if (ask.kind !== 'keyring') throw new Error('a founding is asked as a keyring ask');
    const founded = foundedAsTheWalletAnswers(identity, ask, () => true);
    const creations = Object.values(
      openKeyring(keptSealed(founded.sealed), keyringHexFor(A.id)).keyring.creations ?? {}
    );
    if (creations.length !== 1) throw new Error('a founding keeps one creation');
    return { ...creations[0]!, made: true };
  };
  const inKeys = (creations: Record<string, SavedCreation>, setAside?: Record<string, SavedCreation>) =>
    seal(
      JSON.stringify({ accounts: {}, creations, ...(setAside === undefined ? {} : { creationsSetAside: setAside }) }),
      keyringHexFor(A.id)
    );
  const creationsWritten = (bundle: unknown) => bodyField(openedFor(bundle, A.id), 'creations');
  const keysOf = (v: unknown): string[] => (typeof v === 'object' && v !== null ? Object.keys(v) : []);

  /* RED WHEN: a creation kept apart as set aside is lost, or read as one being finished, when saved keys written before every creation was kept in one record are read; or the older field is written again. */
  it('reads the one kept and the one set aside of an older save into one record, losing neither, and writes it so', async () => {
    const service = aService({ signedIn: () => A });
    const [acme, brick] = [kept('Acme Ltd'), kept('Brick Ltd')];
    service.replaceSaved(A.id, inKeys({ [acme.accountId]: acme }, { [brick.accountId]: brick }));
    keyring.signedInByAnotherScreen(answerFor(A, ADDRESS_A));
    await keyring.openKeysWithWallet(WALLET, new WalletAtTheOtherEnd(ADDRESS_A), US);
    expect(creation.companiesBeingCreated()).toEqual([acme.accountId]);
    expect(creation.companyNameKeptHere(acme.accountId)).toBe('Acme Ltd');
    expect(creation.companyNameKeptHere(brick.accountId)).toBe('Brick Ltd');
    const started = await creation.startCompanyHeldFromTheStart(
      { ...A_COMPANY, name: 'Third Ltd' },
      WALLET,
      new WalletAtTheOtherEnd(ADDRESS_A),
      US
    );
    const written = creationsWritten(service.savedFor(A.id));
    expect(keysOf(written).sort()).toEqual([acme.accountId, brick.accountId, started.accountId].sort());
    expect(bodyField(bodyField(written, brick.accountId), 'setAside')).toBe(true);
    expect(bodyField(bodyField(written, acme.accountId), 'setAside')).toBeUndefined();
    expect(openedFor(service.savedFor(A.id), A.id)).not.toHaveProperty('creationsSetAside');
  });

  /* RED WHEN: the same company in both fields of an older save loses the one that is further on. */
  it('keeps the one further on when the same company is in both fields of an older save', () => {
    const acme = kept('Acme Ltd');
    const further: SavedCreation = {
      ...acme,
      recorded: true,
      signed: [{ tx: 'x', signature: { tag: 'schnorr', value: 'y' } }],
      deploy: { account: accountAddressFrom('a'.repeat(64)), tx: 't', insert: [] }
    };
    const both = keyring.creationsInOneRecord({
      accounts: {},
      creations: { [acme.accountId]: acme },
      creationsSetAside: { [acme.accountId]: further }
    });
    expect(both.creations?.[acme.accountId]).toEqual(further);
    expect(both).not.toHaveProperty('creationsSetAside');
  });

  /* RED WHEN: a company started in this tab replaces one another tab kept meanwhile, because the saved keys are not read again before the write. */
  it('reads the saved keys again before a new company is written, so a creation another tab kept is not lost', async () => {
    const service = aService({ signedIn: () => A });
    keyring.signedInByAnotherScreen(answerFor(A, ADDRESS_A));
    const wallet = new WalletAtTheOtherEnd(ADDRESS_A);
    const first = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const mine = openKeyring(keptSealed(service.savedFor(A.id)), keyringHexFor(A.id)).keyring;
    const another = kept('Kept by another tab');
    const otherTabs = { ...mine, creations: { ...mine.creations, [another.accountId]: another } };
    service.replaceSaved(A.id, seal(JSON.stringify(otherTabs), keyringHexFor(A.id)));
    const second = await creation.startCompanyHeldFromTheStart(
      { ...A_COMPANY, name: 'Second Ltd' },
      WALLET,
      wallet,
      US
    );
    expect(keysOf(creationsWritten(service.savedFor(A.id))).sort()).toEqual(
      [first.accountId, another.accountId, second.accountId].sort()
    );
  });
});
