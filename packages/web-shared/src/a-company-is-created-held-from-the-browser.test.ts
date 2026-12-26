import { afterEach, describe, expect, it, vi } from 'vitest';

/* Lets a test read the saved keys back in the shape an older build wrote them. Nothing is changed unless a test sets `rewrite`. */
const unsealing = vi.hoisted(() => ({ rewrite: null as null | ((plain: string) => string) }));
/* When set, the page is handed the wallet's answer as its reader checked it, with what the wallet founded the company with taken out. */
const answered = vi.hoisted(() => ({ withoutFounding: false }));
vi.mock('./wallet-unlock.js', async (original) => {
  const real = await original<typeof WalletUnlock>();
  return {
    ...real,
    askWalletForKeys: async (...a: Parameters<typeof real.askWalletForKeys>) => {
      const read = await real.askWalletForKeys(...a);
      return answered.withoutFounding ? { ...read, founding: null } : read;
    }
  };
});
vi.mock('vaults-core/core/crypto.js', async (original) => {
  const real = await original<typeof CryptoModule>();
  return {
    ...real,
    unseal: (...a: Parameters<typeof real.unseal>) => {
      const plain = real.unseal(...a);
      return unsealing.rewrite !== null && typeof plain === 'string' ? unsealing.rewrite(plain) : plain;
    }
  };
});
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { x25519 } from '@noble/curves/ed25519.js';
import { identityFromWords } from 'midnight-identity';
import { ACT_CALL_SCHEMA, ACT_CALLED_SCHEMA, ACT_ENDED_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor, withTheKeysRead } from 'midnight-identity/profile/keyring-answer';
import { type AccountHoldersRead, holdersAnswerFor, seatBarOf } from 'midnight-identity/profile/records-key';
import { type Ask, parseAsk } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { readSealedKeyring, type SealedKeyring } from 'midnight-identity/profile/unlock';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import type * as CryptoModule from 'vaults-core/core/crypto.js';
import { parseCanonical, signingPublicKeyOf, toHex, unseal, unwrapKey } from 'vaults-core/core/crypto.js';
import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import { foundingStateRefusal } from 'vaults-core/core/founding-state.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { signCompanyFiling, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import { bodyField, bodyList, bodyString } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import {
  foundedAsTheWalletAnswers,
  keyringAsTheWalletAnswers,
  savedKeysSealKey
} from 'vaults-wallet/testing/a-wallet-founds-a-company';

import { madeOnTheDevice, secretCarried } from '../../../src/server/company-made-on-the-device.js';
import * as creation from './company-creation.js';
import { openAccountWith } from './company-judges.js';
import { companyViewFor } from './company-view.js';
import * as keyring from './keyring.js';
import { openKeyring, sealKeyring, withCreation, withoutCreation } from './keyring-blob.js';
import { serviceSource } from './records-source.js';
import { NO_ROSTER_RECORD } from './roster-here.js';
import * as transport from './service-transport.js';
import { leavesOfTheContract } from './testing/directory-seats.js';
import { anchoredEntering } from './testing/record-tree-double.js';
import * as walletAsks from './wallet-asks.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';
import type * as WalletUnlock from './wallet-unlock.js';

/**
 * A company on a chain is founded in its founding signer's wallet in one press, with no seat secret reaching the page and
 * nothing sent to the chain, and finished there as one action (`finishCompanyInTheWallet`) in another.
 */
const US = 'https://payroll.example';
const WALLET = 'https://wallet.example';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const A = { id: 'usr_a', email: null, name: 'Priya' };
const identity = identityFromWords(TEST_MNEMONIC);
const ACCOUNT = 'c0'.repeat(32);
const A_COMPANY = { name: 'Acme Ltd', signers: [{ name: 'Priya', role: 'admin' as const }], threshold: 1 };
const DEPLOY = 'REVQTE9Z';
const INSERT = 'SU5TRVJU';
const ITS_INDEXER = {
  indexerUri: 'https://indexer.example/api/v4/graphql',
  indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
};

/** The key a person's saved keys at this page are sealed under, as their wallet works it out. */
const savedKeysKey = (person: string): string =>
  savedKeysSealKey(identity, { requester: { origin: US, name: 'x', rdns: 'x' }, person });

class Wallet implements Openable {
  readonly asks: { kind: Ask['kind']; body: Ask }[] = [];
  /** Each ask of `kind` this wallet was sent, as it read them, in order. */
  askedFor<K extends Ask['kind']>(kind: K): Extract<Ask, { kind: K }>[] {
    return this.asks.map((a) => a.body).filter((a): a is Extract<Ask, { kind: K }> => a.kind === kind);
  }
  drew: CompanyLabel | null = null;
  /** The accounts the wallet reads its founding seat sealed on; an account not listed reads not sealed. */
  sealedOn = new Set<string>();
  /** While set, the wallet answers an ask for the account's holders with this refusal instead of a read. */
  refusesHolders: string | null = null;
  /** Whether the wallet's completed answers name the indexer it reads through. */
  namesIndexer = true;
  /** Whether it names that indexer when it opens the saved keys too. */
  namesIndexerWithKeys = false;
  /** While set, it hands nothing back when it is asked to open the saved keys. */
  opensNoKeys = false;
  /* A wallet that starts a company without handing back what it founded it with. */
  givesNoFounding = false;
  /** Run while the wallet founds a company, before it answers. */
  whileFounding: (() => Promise<void>) | null = null;
  /** How an action the page asks for ends. */
  actEnds: Record<string, unknown> = { ended: 'done', step: 3, steps: 3, unconfirmed: 0 };
  /** The calls to the service the wallet asks the page to make during an action, before it ends. */
  actCalls: { method: string; path: string; body?: string }[] = [];
  /** The page's answer to each of those calls, in order. */
  readonly called: unknown[] = [];
  private handler: ((event: MessageEvent) => void) | null = null;
  /* Its messages arrive from a port of their own, as a wallet in a frame's do: the page compares each one's source with it. */
  private readonly tab = {
    postMessage: (m: unknown) => {
      void this.onAsk(m);
    },
    messageSource: new MessageChannel().port1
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
  /** Every message this wallet handed the page, in order. */
  readonly answered: unknown[] = [];
  private deliver(data: unknown): void {
    this.answered.push(data);
    this.handler?.(new MessageEvent('message', { origin: WALLET, source: this.tab.messageSource, data }));
  }
  private async onAsk(message: unknown): Promise<void> {
    let answer: unknown;
    if (bodyField(message, 'schema') === ACT_CALLED_SCHEMA) {
      this.called.push(message);
      return;
    }
    try {
      const ask = parseAsk(message, US, Date.now());
      this.asks.push({ kind: ask.kind, body: ask });
      if (ask.kind === 'keyring') {
        const k = ask;
        if (this.opensNoKeys) throw new Error('closed');
        if (k.drawLabel) {
          if (this.whileFounding !== null) await this.whileFounding();
          const founded = foundedAsTheWalletAnswers(identity, k, (a) => a === ADDRESS);
          this.drew = founded.company;
          answer = this.givesNoFounding
            ? keyringReleaseFor(
                identity,
                k,
                Date.now(),
                (a) => a === ADDRESS,
                () => founded.company!
              )
            : founded;
        } else {
          const read = keyringAsTheWalletAnswers(identity, k, (a) => a === ADDRESS);
          answer =
            this.namesIndexerWithKeys && read.read !== undefined
              ? withTheKeysRead(read, { ...read.read, indexer: ITS_INDEXER })
              : read;
        }
      } else if (ask.kind === 'act') {
        const a = ask;
        for (const [i, c] of this.actCalls.entries()) {
          queueMicrotask(() =>
            this.deliver({ schema: ACT_CALL_SCHEMA, nonce: a.nonce, n: i + 1, step: 3, steps: 3, ...c })
          );
          while (this.called.length <= i) await new Promise((r) => setTimeout(r, 1));
        }
        answer = { schema: ACT_ENDED_SCHEMA, nonce: a.nonce, intent: a.intent.name, ...this.actEnds };
      } else if (ask.kind === 'holders' && this.refusesHolders !== null) {
        answer = { schema: 'midnight-identity/disclosure-refused/v1', reason: this.refusesHolders };
      } else if (ask.kind === 'holders') {
        const h = ask;
        const key = committeeKeyFor(identity, h.company) as { tag: string; value: string };
        answer = holdersAnswerFor(
          h,
          {
            committee: [key],
            threshold: 1,
            seats: ['5e'.repeat(32)],
            approvals: 1,
            adoptedVaults: [],
            vaultThresholds: [],
            policyBar: null,
            seatBar: seatBarOf(1, null),
            founding: '5f'.repeat(32),
            foundingCommittee: [key]
          },
          Date.now(),
          h.foundingSealed === undefined ? undefined : this.sealedOn.has(h.account),
          this.namesIndexer ? ITS_INDEXER : undefined
        );
      } else answer = { schema: 'nothing-given' };
    } catch {
      answer = { schema: 'nothing-given' };
    }
    queueMicrotask(() => this.deliver(answer));
  }
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
  unsealing.rewrite = null;
  answered.withoutFounding = false;
});

const accountIdOf = (made: unknown): string => bodyString(bodyField(bodyField(made, 'founding'), 'account'), 'id');

/* The service the last test set up, so a creation can be put where the wallet would have put it. */
let current: { store: Map<string, { bundle: unknown; version: number }> } | null = null;
function aService(
  opts: {
    creationFails?: () => boolean;
    companyFails?: () => boolean;
    noRecord?: () => boolean;
    states?: Record<string, unknown>;
    /** Run when this route is asked, before it is answered: another person signs in on the same tab here. */
    during?: { route: string; run: () => Promise<void> };
    /** A refusal a route answers with, asked each time it is asked: null answers as usual. */
    refuses?: Record<string, () => { status: number; body: unknown } | null>;
  } = {}
) {
  const posted: { route: string; body: unknown; as: string | null }[] = [];
  /* Every write, in order, so a test can say what was saved before what was sent. */
  const order: string[] = [];
  /* Each person's saved keys apart, by who the request says it is for. */
  const savedBy = new Map<string, { bundle: unknown; version: number }>();
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = `${String(init?.method ?? 'GET')} ${url}`;
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const signedInAs = bodyField(init?.headers, 'x-signed-in-as');
    const as = typeof signedInAs === 'string' ? signedInAs : null;
    posted.push({ route, body, as });
    const saved = savedBy.get(as ?? '') ?? { bundle: null, version: 0 };
    const json = (status: number, b: unknown): Response =>
      new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const generic = route.replace(/acc_[A-Za-z0-9_-]{12}/u, 'acc_X');
    if (route !== 'GET /api/me/keys') order.push(generic);
    if (opts.during?.route === generic) await opts.during.run();
    const refusal = opts.refuses?.[generic]?.() ?? null;
    if (refusal !== null) return json(refusal.status, refusal.body);
    switch (generic) {
      case 'GET /api/me/keys':
        return json(200, { keyBundle: saved.bundle, version: saved.version });
      case 'PUT /api/me/keys':
        /* As the service does: once saved keys exist, a write names the version it is written over. */
        if (saved.bundle !== null && bodyField(body, 'ifVersion') !== saved.version)
          return json(409, { error: 'your saved keys changed since they were read' });
        savedBy.set(as ?? '', { bundle: bodyField(body, 'keyBundle'), version: saved.version + 1 });
        return json(200, { version: saved.version + 1 });
      case 'POST /api/accounts':
        if (opts.companyFails?.()) return json(502, { error: 'the service did not answer' });
        return json(201, { account: { id: accountIdOf(body) }, state: 'made' });
      case 'POST /api/accounts/acc_X/creation':
        if (opts.creationFails?.()) return json(502, { nothingWasSent: false, error: 'the node did not answer' });
        return json(201, { account: ACCOUNT, state: 'deploy-sent' });
      case 'GET /api/accounts/acc_X/creation':
        if (opts.noRecord?.()) return json(404, { error: 'no such company' });
        return json(200, opts.states?.standing ?? { account: ACCOUNT, state: 'finish-owed' });
      case 'POST /api/accounts/acc_X/fee':
        return json(200, { tx: 'UEFJRA==' });
      case 'GET /api/accounts/acc_X/call-state':
        return json(200, {
          account: ACCOUNT,
          blockHash: '00'.repeat(32),
          accountState: 'U1RBVEU=',
          parameters: 'UEFSQU1T'
        });
      case 'GET /api/accounts/acc_X/directory':
        return json(200, { filings: [] });
      case 'POST /api/accounts/acc_X/manifest/newest':
        return json(200, { versions: bodyList(body, 'records').map(() => 0) });
      case 'GET /api/accounts/acc_X/proposals':
        return json(200, []);
      default:
        return json(404, { error: `no route for ${route}` });
    }
  };
  current = { store: savedBy };
  return {
    store: savedBy,
    sent: (route: string) => posted.filter((p) => p.route.replace(/acc_[A-Za-z0-9_-]{12}/u, 'acc_X') === route),
    order,
    /** Every save of keys made on behalf of this person. */
    savesBy: (person: string) => posted.filter((p) => p.route === 'PUT /api/me/keys' && p.as === person)
  };
}

const signIn = () => keyring.signedInByAnotherScreen({ user: A, address: ADDRESS, created: true, session: {} });

/** The company the first press made, as the service was sent it. */
const madeOf = (service: ReturnType<typeof aService>) => {
  const read = madeOnTheDevice(service.sent('POST /api/accounts')[0]?.body);
  if ('status' in read)
    throw new Error(`the first press sent no company the service reads: ${JSON.stringify(read.body)}`);
  const { b, label } = read;
  return { ...b, founding: { ...b.founding, account: { ...b.founding.account, companyLabel: label } } };
};

/* Saved keys as a person's store keeps them, read in the shape they are kept in. */
const keptSealed = (bundle: unknown): SealedKeyring => {
  const sealed = readSealedKeyring(bundle);
  if (sealed === null) throw new Error('these saved keys are not kept in the shape saved keys are kept in');
  return sealed;
};

/** What the wallet's action keeps once it has sent the account, the deploy and its signed second step, as from another
 * tab: what this tab holds is now older than the saved keys. */
const sentElsewhere = (accountId: string, deploy: string, person = A.id): void => {
  const saved = current!.store.get(person)!;
  const key = savedKeysKey(person);
  const held = openKeyring(keptSealed(saved.bundle), key).keyring;
  const c = held.creations![accountId]!;
  const at = Date.now();
  const next = withCreation(held, {
    ...c,
    made: true,
    recorded: true,
    deploy: { account: accountAddressFrom(ACCOUNT), tx: deploy, builtAt: at },
    signed: [{ tx: INSERT, signature: { tag: 'schnorr', value: '5a'.repeat(64) }, builtAt: at }]
  });
  const { sealed } = sealKeyring(next, key);
  current!.store.set(person, { bundle: sealed, version: saved.version + 1 });
};

/** The same, read back in this tab. */
const plantSent = async (accountId: string, person = A.id): Promise<void> => {
  sentElsewhere(accountId, DEPLOY, person);
  /* Read back as this tab reads saved keys: its wallet reads them for it. */
  await keyring.openKeysWithWallet(WALLET, new Wallet(), US);
};

/** The creation the starter's saved keys hold for a company, as only the wallet opens them. */
const creationSavedFor = (accountId: string, person = A.id) => {
  const saved = current!.store.get(person)!;
  return openKeyring(keptSealed(saved.bundle), savedKeysKey(person)).keyring.creations?.[accountId];
};

/** The seat the starter's saved keys hold for a company, as only the wallet opens them; this test holds their key. */
const seatSavedFor = (accountId: string, person = A.id) => {
  const saved = current!.store.get(person)!;
  return openKeyring(keptSealed(saved.bundle), savedKeysKey(person)).keyring.accounts[accountId];
};

const reload = async (wallet: Wallet) => {
  keyring.forgetLocally();
  signIn();
  await keyring.openKeysWithWallet(WALLET, wallet, US);
};

const afterMinutes = (minutes: number): void => {
  const at = Date.now() + minutes * 60_000;
  vi.spyOn(Date, 'now').mockReturnValue(at);
};
afterEach(() => {
  vi.restoreAllMocks();
});

describe('THE FIRST PRESS', () => {
  it('HAS THE WALLET FOUND THE COMPANY FOR THE LABEL IT DREW, HELD BY ITS KEY FOR IT, AND BUILDS AND SENDS NOTHING TO THE CHAIN', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const started = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const made = madeOf(service);
    const drew = wallet.drew!;
    /* RED WHEN: the first press does not hand back the label the wallet drew, so the page cannot show the person the name their wallet gave the company. */
    expect(started).toEqual({ accountId: made.founding.account.id, label: drew });
    const key = { tag: 'schnorr', value: committeeKeyFor(identity, drew).value };
    /* RED WHEN: the service is not told the key that holds the account, or is told another one than the wallet gave for the label it drew. */
    expect(made).toMatchObject({ companyLabel: drew, foundingKey: key, name: 'Acme Ltd', threshold: 1 });
    /* RED WHEN: anything is sent to the chain, or any account is built, before the second press. */
    expect(service.sent('POST /api/accounts/acc_X/creation')).toEqual([]);
    expect(creation.companyAwaitingItsSecondPress(started.accountId)).toEqual({
      accountId: started.accountId,
      account: null
    });
    /* RED WHEN: the press opens more than the one window it always opened. */
    expect(wallet.asks.map((a) => a.kind)).toEqual(['keyring']);
  });

  it("HANDS THE WALLET THE COMPANY'S NAMES AND THE SAVED KEYS, AND THE WALLET'S ANSWER CARRIES NONE OF THE SEAT'S SECRETS", async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const ask = wallet.askedFor('keyring')[0]!;
    /* RED WHEN: the wallet is not told what the company is called and who founds it, or is not handed the saved keys to keep the seat in. */
    expect(ask.founding).toEqual({ name: 'Acme Ltd', signer: { name: 'Priya', role: 'admin' } });
    expect(ask.keyring).toEqual({ sealed: null, version: 0 });
    /* RED WHEN: any part of the founding seat's keys is in anything the wallet handed the page. */
    const words = seatKeysFor(identity, wallet.drew!, 0);
    const handed = JSON.stringify(wallet.answered);
    for (const part of [words.signingSecret, words.wrappingSecret, words.salt]) {
      expect(handed).not.toContain(toHex(part));
      expect(handed).not.toContain(Buffer.from(part).toString('base64url'));
    }
  });

  it('KEEPS THE SAVED KEYS THE WALLET SEALED BEFORE ANYTHING IS SENT, OVER THE VERSION THE WALLET NAMED, AND SENDS NO SECRET', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const made = madeOf(service);
    const id = accountIdOf(made);
    /* RED WHEN: the service is sent any secret, under any name, anywhere in the creation. */
    expect(secretCarried(made)).toBeNull();
    expect(Object.keys(made.founding).sort()).toEqual(['account', 'roster', 'seat', 'start', 'state']);
    /* RED WHEN: the first state is sent as anything but the record the founding seat signed for this company. */
    expect(foundingStateRefusal(made.founding.state, id, made.founding.seat.signingPublicKey)).toBeNull();
    /* RED WHEN: the company is sent before the saved keys holding its seat are kept, or the keys are written over another version. */
    expect(service.order.slice(0, 2)).toEqual(['PUT /api/me/keys', 'POST /api/accounts']);
    expect(bodyField(service.sent('PUT /api/me/keys')[0]?.body, 'ifVersion')).toBe(0);
    /* RED WHEN: the seat kept is not seat 0 of the wallet's words for the label it drew, so the words could not make it again. */
    const words = seatKeysFor(identity, wallet.drew!, 0);
    const mine = seatSavedFor(id)!;
    const scope = mine.scope;
    if (typeof scope !== 'string') throw new Error('the seat kept names no scope');
    expect(mine.signingSecret).toBe(toHex(words.signingSecret));
    expect(made.founding.seat.signingPublicKey).toBe(signingPublicKeyOf(mine.signingSecret));
    expect(made.founding.seat.wrappingPublicKey).toBe(toHex(x25519.getPublicKey(words.wrappingSecret)));
    expect(mine.blinding).toBe(seatBlinding(made.foundingKey, toHex(words.salt)));
    expect(made.founding.seat.leaf).toBe(
      storedSignerLeaf(
        { signingSecret: mine.signingSecret, blinding: mine.blinding, scope },
        MidnightCommitments
      ).toLowerCase()
    );
    /* RED WHEN: the viewing key is wrapped to anybody but this seat, or the signers are sent anywhere but in the first roster, signed by it. */
    const viewingKey = unwrapKey(made.founding.account.wrappedKeys[0]!, mine.wrappingSecret);
    const sentAccount = bodyField(bodyField(service.sent('POST /api/accounts')[0]?.body, 'founding'), 'account');
    expect(bodyField(sentAccount, 'sealedRoster')).toBeUndefined();
    expect(verifiedCompanyFiler(made.founding.roster)).toBe(signingPublicKeyOf(mine.signingSecret));
    const opened = openAccount(made.founding.account, viewingKey, made.founding.roster);
    expect(opened.signers.map((x) => [x.id, x.userId, x.leafCommitment])).toEqual([
      [mine.signerId, A.id, made.founding.seat.leaf]
    ]);
    const state = parseCanonical<{ blinding: Record<string, unknown> }>(unseal(made.founding.state.sealed, viewingKey));
    expect(Object.keys(state.blinding).sort()).toEqual(['assetBlinding', 'payRecordKey']);
  });

  it('A WALLET THAT STARTS A COMPANY WITHOUT WHAT IT FOUNDED IT WITH GETS NO COMPANY, AND THE PERSON IS TOLD TO START AGAIN', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    wallet.givesNoFounding = true;
    /* RED WHEN: the wallet's answer with no founding is taken by the page's reader, so the page goes on without it. */
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US)).rejects.toThrow(
      /did not hand back what it founded the company with, so nothing was created\. Close the wallet's window, reload this page and start the company again\./u
    );
    expect(service.sent('POST /api/accounts')).toEqual([]);
    expect(service.sent('PUT /api/me/keys')).toEqual([]);
  });

  it('A FOUNDING HANDED NOTHING PAST THE READER IS REFUSED BY THE PAGE ITSELF, BEFORE ANYTHING IS KEPT OR SENT', async () => {
    const service = aService();
    signIn();
    answered.withoutFounding = true;
    /* RED WHEN: the page makes a founding of its own, or fails with something other than its own sentence, when it holds none for a new company. */
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toThrow(
      /did not hand back what it founded it with, so nothing was created\. Close the wallet's window, reload this page and start the company again\./u
    );
    expect(service.sent('POST /api/accounts')).toEqual([]);
    expect(service.sent('PUT /api/me/keys')).toEqual([]);
  });

  it('SAVED KEYS THE SERVICE WOULD NOT KEEP MAKE NO COMPANY: NOTHING IS SENT', async () => {
    const service = aService({
      refuses: {
        'PUT /api/me/keys': () => ({ status: 409, body: { error: 'your saved keys changed since they were read' } })
      }
    });
    signIn();
    /* RED WHEN: a company is sent whose founding seat is not in the saved keys the service keeps. */
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toThrow(
      /were not kept by the service: they changed on another device since this page read them, or the service refused them\. Nothing was created/u
    );
    expect(service.sent('POST /api/accounts')).toEqual([]);
  });

  it('A COMPANY THE SERVICE DID NOT TAKE LEAVES ITS SEAT KEPT, AND NOTHING SENT TO THE CHAIN', async () => {
    const service = aService({ companyFails: () => true });
    signIn();
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toThrow(
      'the service did not answer'
    );
    const id = accountIdOf(madeOf(service));
    /* RED WHEN: the seat is kept only once the service has answered. */
    expect(keyring.seatHeldHere(id)).not.toBeNull();
    expect(service.sent('POST /api/accounts/acc_X/creation')).toEqual([]);
  });

  it('A COMPANY IS CREATED WITH ITS FOUNDING SIGNER ONLY: ANOTHER SIGNER OR THRESHOLD IS REFUSED BEFORE THE WALLET OPENS', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    for (const spec of [
      { ...A_COMPANY, signers: [...A_COMPANY.signers, { name: 'Sam', role: 'approver' as const }] },
      { ...A_COMPANY, threshold: 2 }
    ]) {
      /* RED WHEN: a second signer, or a threshold above one, reaches the wallet or the service. */
      await expect(creation.startCompanyHeldFromTheStart(spec, WALLET, wallet, US)).rejects.toThrow(
        /with you as its only signer/
      );
    }
    expect(wallet.asks).toEqual([]);
    expect(service.sent('POST /api/accounts')).toEqual([]);
  });
});

describe('THE SECOND PRESS IS ONE ACTION THE WALLET RUNS WHOLE', () => {
  it("ASKS THE WALLET ONCE, BY INTENT, FOR THE COMPANY'S LABEL, HANDING IT THE PERSON AND THE SAVED KEYS, AND NO BYTES", async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const { accountId, label } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const ended = await creation.finishCompanyInTheWallet(accountId, WALLET, {}, wallet);
    expect(ended).toEqual({ of: 'done', steps: 3 });
    const asks = wallet.askedFor('act');
    /* RED WHEN: the press asks the wallet for more than one action, or names anything but the company's label. */
    expect(asks).toHaveLength(1);
    const ask = asks[0]!;
    expect(ask.intent).toEqual({ name: 'finish-company', fields: { company: label } });
    /* RED WHEN: the wallet is not handed the saved keys the service holds now, so it would act on an older copy. */
    const saved = service.store.get(A.id)!;
    expect(ask.person).toBe(A.id);
    expect(ask.keyring).toEqual({ sealed: saved.bundle, version: saved.version });
    /* RED WHEN: the page builds, proves or sends anything itself. */
    expect(service.sent('POST /api/accounts/acc_X/creation')).toEqual([]);
  });

  it('REFUSES EVERY CALL THE ACTION DOES NOT LIST, AND EVERY CALL FOR ANOTHER COMPANY, SENDING NOTHING', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const body = JSON.stringify({ deploy: DEPLOY, inserts: [INSERT] });
    const at = `/api/accounts/${accountId}`;
    const another = '/api/accounts/acc_BBBBBBBBBBBB';
    wallet.actCalls = [
      `${at}/creation/finish`,
      `${at}/creation/pay-key`,
      `${at}/creation/`,
      `${at}/proposals`,
      `${another}/creation`,
      `${another}/fee`
    ].map((path) => ({ method: 'POST', path, body }));
    await creation.finishCompanyInTheWallet(accountId, WALLET, {}, wallet);
    /* RED WHEN: finishing a company has the page ask the service for another company, or for a route the action does not list. */
    expect(wallet.called.map((c) => bodyField(c, 'outcome'))).toEqual(Array.from({ length: 6 }, () => 'refused'));
    expect(service.order.filter((r) => r.startsWith('POST'))).toEqual(['POST /api/accounts']);
  });

  it('HANDS BACK WHERE THE WALLET STOPPED, FOR THE NEXT PRESS TO CARRY ON FROM', async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    wallet.actEnds = { ended: 'stopped', step: 3, steps: 3, unconfirmed: 2, why: 'stopped' };
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    /* RED WHEN: a stopped action is taken as done, or its step is lost. */
    expect(await creation.finishCompanyInTheWallet(accountId, WALLET, {}, wallet)).toEqual(
      expect.objectContaining({ of: 'stopped', step: 3, steps: 3 })
    );
  });

  it('IS REFUSED BY NAME FOR A COMPANY NOT KEPT HERE, OR ONE SOMEBODY ELSE STARTED', async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    /* RED WHEN: a tab the wallet has not read for asks the wallet about a company the service does not name. */
    await expect(creation.finishCompanyInTheWallet('acc_AAAAAAAAAAAA', WALLET, {}, wallet)).rejects.toThrow();
    expect(wallet.asks).toEqual([]);
    await keyring.openKeysWithWallet(WALLET, wallet, US);
    const asked = wallet.asks.length;
    /* RED WHEN: the wallet is opened for a company a tab it read the saved keys for keeps nothing of. */
    await expect(creation.finishCompanyInTheWallet('acc_AAAAAAAAAAAA', WALLET, {}, wallet)).rejects.toBeInstanceOf(
      creation.NoCreationKeptHere
    );
    expect(wallet.asks).toHaveLength(asked);
  });
});

/** The wallet's record of a creation, and any call after it, made through the page as finishing the company makes them. */
const recordsThroughThePage = async (
  accountId: string,
  made: { deploy: string; inserts: readonly string[] },
  then: readonly { path: string; body: unknown }[] = []
) => {
  const wallet = new Wallet();
  wallet.actCalls = [{ path: `/api/accounts/${accountId}/creation`, body: made }, ...then].map((c) => ({
    method: 'POST',
    path: c.path,
    body: JSON.stringify(c.body)
  }));
  await creation.finishCompanyInTheWallet(accountId, WALLET, {}, wallet);
  return wallet.called.map((c) => [bodyField(c, 'outcome'), bodyField(c, 'status')]);
};

describe('THE PAGE PASSES ON THE RECORD OF THIS CREATION AND ITS FEES, AS THE WALLET GIVES THEM', () => {
  const made = { deploy: DEPLOY, inserts: [INSERT, 'VEhJUkQ='] };

  it("PASSES ON THE DEPLOY WITH EVERY LATER STEP, AND ASKS FOR THIS COMPANY'S OWN FEE", async () => {
    const service = aService();
    signIn();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US);
    const fee = { tx: DEPLOY, kind: 'account-deploy' };
    /* RED WHEN: a creation is not recorded before it is sent, or no fee can be asked for it and the person always pays. */
    expect(
      await recordsThroughThePage(accountId, made, [{ path: `/api/accounts/${accountId}/fee`, body: fee }])
    ).toEqual([
      ['answered', 201],
      ['answered', 200]
    ]);
    expect(service.sent('POST /api/accounts/acc_X/creation').map((p) => p.body)).toEqual([made]);
    expect(service.sent('POST /api/accounts/acc_X/fee').map((p) => p.body)).toEqual([fee]);
  });

  it('TELLS THE SERVICE OF THE COMPANY FIRST WHEN IT NEVER TOOK IT, THEN PASSES ON ITS CREATION', async () => {
    let fail = true;
    let held = false;
    /* As the service answers: no creation route for a company it never took. */
    const service = aService({
      companyFails: () => {
        if (fail) return true;
        held = true;
        return false;
      },
      noRecord: () => !held
    });
    signIn();
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toThrow(
      'the service did not answer'
    );
    const [stuck] = creation.companiesBeingCreated();
    fail = false;
    /* RED WHEN: the creation is recorded for a company the service has no record of, which it refuses. */
    expect(await recordsThroughThePage(stuck!, made)).toEqual([['answered', 201]]);
    expect(service.order.filter((r) => r.startsWith('POST'))).toEqual([
      'POST /api/accounts',
      'POST /api/accounts',
      'POST /api/accounts/acc_X/creation'
    ]);
  });

  it("A SERVICE THAT FAILS IS ANSWERED FOR IN ITS OWN WORDS, NEVER BY THE PAGE'S REFUSAL, WHICH WOULD STOP THE WALLET", async () => {
    aService({ companyFails: () => true, noRecord: () => true, creationFails: () => true });
    signIn();
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toThrow();
    const [stuck] = creation.companiesBeingCreated();
    /* RED WHEN: the service not taking the company makes the page refuse the wallet's record, so a creation already on the chain can never be finished. */
    expect(await recordsThroughThePage(stuck!, made)).toEqual([['answered', 502]]);
  });
});

describe('ANY NUMBER OF COMPANIES ARE KEPT, EACH ON ITS OWN, AND NONE STOPS ANOTHER FROM BEING STARTED', () => {
  const OTHER = { ...A_COMPANY, name: 'Other Ltd' };

  /* RED WHEN: starting another company while this browser keeps one is refused, or replaces the one kept, before or after the keys open. */
  it('KEEPS EVERY ONE WHEN ANOTHER IS STARTED, WITH THE KEYS OPEN AND WITH THEM SHUT', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const first = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const second = await creation.startCompanyHeldFromTheStart(OTHER, WALLET, wallet, US);
    expect(second.accountId).not.toBe(first.accountId);
    expect(creation.companiesBeingCreated()).toEqual([first.accountId, second.accountId]);
    expect(service.sent('POST /api/accounts')).toHaveLength(2);
    keyring.forgetLocally();
    signIn();
    expect(keyring.canOpenCompanies()).toBe(false);
    const third = await creation.startCompanyHeldFromTheStart({ ...A_COMPANY, name: 'Third Ltd' }, WALLET, wallet, US);
    /* RED WHEN: a creation started with the keys shut replaces what the saved keys already hold: the wallet seals over the newest copy. */
    expect(creation.companiesBeingCreated()).toEqual([first.accountId, second.accountId, third.accountId]);
    expect([first, second, third].map((c) => creation.companyNameKeptHere(c.accountId))).toEqual([
      'Acme Ltd',
      'Other Ltd',
      'Third Ltd'
    ]);
    /* RED WHEN: a reload loses a creation, or finds it under another company. */
    await reload(wallet);
    expect(creation.companiesBeingCreated()).toEqual([first.accountId, second.accountId, third.accountId]);
    for (const c of [first, second, third])
      expect(creation.companyAwaitingItsSecondPress(c.accountId)).toEqual({ accountId: c.accountId, account: null });
    for (const c of [first, second, third]) expect(keyring.seatHeldHere(c.accountId)).not.toBeNull();
  });

  /* RED WHEN: starting one creation again drops, changes or sets aside another one, or one from which nothing was sent is not dropped alone. */
  it('STARTING ONE AGAIN LEAVES THE OTHER EXACTLY AS IT WAS', async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    const first = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const second = await creation.startCompanyHeldFromTheStart(OTHER, WALLET, wallet, US);
    await plantSent(second.accountId);
    expect(await creation.startAnUnfinishedCreationAgain(first.accountId, WALLET, null, wallet, US)).toEqual({
      of: 'dropped'
    });
    expect(creation.companiesBeingCreated()).toEqual([second.accountId]);
    expect(creation.companyNameKeptHere(second.accountId)).toBe('Other Ltd');
    expect(creation.companyAwaitingItsSecondPress(second.accountId)).toEqual({
      accountId: second.accountId,
      account: ACCOUNT
    });
    expect(keyring.seatHeldHere(first.accountId)).not.toBeNull();
    expect(keyring.seatHeldHere(second.accountId)).not.toBeNull();
    /* RED WHEN: the sent creation is dropped by the start again of the other, without its own chain read. */
    expect(await creation.startAnUnfinishedCreationAgain(second.accountId, WALLET, null, wallet, US)).not.toEqual({
      of: 'dropped'
    });
    expect(creation.companiesBeingCreated()).toEqual([second.accountId]);
  });

  /* RED WHEN: a creation that fails to send leaves the next company unable to start, or no longer kept beside it. */
  it('KEEPS A CREATION WHOSE SEND FAILED BESIDE THE ONE STARTED AFTER IT', async () => {
    let fail = true;
    aService({ companyFails: () => fail });
    signIn();
    const wallet = new Wallet();
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US)).rejects.toThrow(
      'the service did not answer'
    );
    const [stuck] = creation.companiesBeingCreated();
    fail = false;
    const next = await creation.startCompanyHeldFromTheStart(OTHER, WALLET, wallet, US);
    expect(creation.companiesBeingCreated()).toEqual([stuck, next.accountId]);
  });
});

describe('A CREATION FROM WHICH NOTHING REACHED THE CHAIN CAN BE STARTED AGAIN, AND ONLY SUCH A ONE', () => {
  it("FORGETS A KEPT CREATION NOTHING WAS SENT FOR, SO THE FIRST PRESS MAKES A NEW COMPANY, AND KEEPS THE FORGOTTEN COMPANY'S KEYS", async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const { accountId: id } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    expect(await creation.startAnUnfinishedCreationAgain(id, WALLET, null, wallet, US)).toEqual({ of: 'dropped' });
    /* RED WHEN: the creation is still kept after it is forgotten, so Create stays shut. */
    expect(creation.companiesBeingCreated()).toEqual([]);
    /* RED WHEN: forgetting the creation also drops the seat's keys of a company the service already lists. */
    const secretOfTheFirst = seatSavedFor(id)!.signingSecret;
    const again = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    expect(again.accountId).not.toBe(id);
    expect(service.sent('POST /api/accounts')).toHaveLength(2);
    /* RED WHEN: a new company's seat is sealed over the seats this person already holds instead of beside them. */
    expect(seatSavedFor(id)?.signingSecret).toBe(secretOfTheFirst);
    expect(keyring.seatHeldHere(again.accountId)).not.toBeNull();
    await reload(wallet);
    expect(seatSavedFor(id)?.signingSecret).toBe(secretOfTheFirst);
    expect(keyring.seatHeldHere(again.accountId)).not.toBeNull();
  });

  it('REFUSES TO FORGET ONE WHOSE ACCOUNT WAS SENT, KEEPING IT', async () => {
    aService();
    signIn();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US);
    await plantSent(accountId);
    /* RED WHEN: a creation already sent to the chain is forgotten, so it can never be carried on or finished. */
    expect(await creation.startAnUnfinishedCreationAgain(accountId, WALLET, null, new Wallet(), US)).toEqual({
      of: 'on-the-chain'
    });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('REFUSES A COMPANY THIS TAB KEEPS NO CREATION OF', async () => {
    aService();
    signIn();
    /* RED WHEN: forgetting a company that is not kept here is taken as done. */
    await expect(
      creation.startAnUnfinishedCreationAgain('acc_AAAAAAAAAAAA', WALLET, null, new Wallet(), US)
    ).rejects.toThrow(/keeps no creation/);
  });
});

describe('A COMPANY BEING CREATED IS WRITTEN ONLY INTO THE SAVED KEYS OF WHOEVER STARTED IT', () => {
  const B = { id: 'usr_b', email: null, name: 'Sam' };
  /** Somebody else is signed in on this tab by another screen and opens their own saved keys. */
  const somebodyElseSignsIn = async () => {
    keyring.signedInByAnotherScreen({ user: B, address: ADDRESS, created: true, session: {} });
    await keyring.openKeysWithWallet(WALLET, new Wallet(), US);
  };

  it('KEEPS NONE OF WHAT THE WALLET SEALED FOR THE STARTER IN THE KEYS OF SOMEBODY WHO SIGNS IN WHILE THE WALLET FOUNDS IT', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    wallet.whileFounding = somebodyElseSignsIn;
    /* RED WHEN: the saved keys the wallet sealed for the starter are written as whoever is signed in by then, over their own. */
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US)).rejects.toThrow();
    expect(service.savesBy(B.id)).toEqual([]);
    expect(service.savesBy(A.id)).toEqual([]);
    expect(service.sent('POST /api/accounts')).toEqual([]);
  });

  it('LEAVES THE KEYS OF SOMEBODY WHO SIGNS IN WHILE THE COMPANY IS SENT UNTOUCHED, SO THEY CAN CREATE THEIR OWN', async () => {
    const service = aService({ during: { route: 'POST /api/accounts', run: somebodyElseSignsIn } });
    signIn();
    /* RED WHEN: the kept creation is written after the service answered into whoever's keys the tab holds then, leaving them holding a company that is not theirs. */
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US)).rejects.toBeInstanceOf(
      creation.CompanyStartedBySomebodyElse
    );
    expect(service.savesBy(B.id)).toEqual([]);
    expect(creation.companiesBeingCreated()).toEqual([]);
  });
});

describe('A COMPANY KEPT HERE THAT THE SERVICE NEVER STORED', () => {
  /* RED WHEN: a first press whose send failed reads as no answer, so the second step waits for ever and start again is never
   * offered; or a company this browser keeps nothing of reads as not created. */
  it('READS AS NOT CREATED WHEN THE SERVICE HAS NO RECORD, AND CAN BE DROPPED', async () => {
    aService({ companyFails: () => true, noRecord: () => true });
    signIn();
    const wallet = new Wallet();
    await expect(creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US)).rejects.toThrow(
      'the service did not answer'
    );
    const id = creation.companiesBeingCreated()[0]!;
    expect(await creation.companyCreationStanding(id)).toEqual({ account: null, state: 'not-created' });
    await expect(creation.companyCreationStanding('acc_AAAAAAAAAAAA')).rejects.toBeInstanceOf(
      transport.NotOnTheService
    );
    expect(await creation.startAnUnfinishedCreationAgain(id, WALLET, null, wallet, US)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([]);
  });
});

describe('THE LABEL THE WALLET DREW IS KEPT WITH THE CREATION, FOR THE SCREEN AFTER THE FIRST PRESS', () => {
  it("IS THE KEPT CREATION'S OWN LABEL FOR ITS COMPANY, AND NOBODY'S ELSE", async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    const started = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    /* RED WHEN: the label shown after the first press is not the one the wallet drew and the creation kept. */
    expect(creation.companyBeingCreatedLabel(started.accountId)).toBe(started.label);
    /* RED WHEN: another company's step is shown this company's label. */
    expect(creation.companyBeingCreatedLabel('acc_AAAAAAAAAAAA')).toBeNull();
  });
});

describe('THE NAME THE PERSON GAVE A COMPANY IS KEPT WITH ITS CREATION, FOR EVERY LIST OF COMPANIES', () => {
  it("IS THE KEPT CREATION'S OWN NAME FOR ITS COMPANY, AND NOBODY'S ELSE", async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    expect(creation.companyNameKeptHere('acc_AAAAAAAAAAAA')).toBeNull();
    const started = await creation.startCompanyHeldFromTheStart({ ...A_COMPANY, name: 'Test-001' }, WALLET, wallet, US);
    /* RED WHEN: a company kept here and not finished is not given the name the person typed for it. */
    expect(creation.companyNameKeptHere(started.accountId)).toBe('Test-001');
    /* RED WHEN: another company is given the kept creation's name. */
    expect(creation.companyNameKeptHere('acc_AAAAAAAAAAAA')).toBeNull();
  });
});

describe("A FINISHED COMPANY'S KEPT CREATION IS FORGOTTEN ONLY ON THE WALLET'S OWN READ OF THE KEPT ACCOUNT, AND ITS KEYS KEPT", () => {
  const OTHER_ACCOUNT = '0b'.repeat(32);
  const sentAndKept = async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    await plantSent(creation.companiesBeingCreated()[0]!);
    return { accountId, wallet };
  };
  const holdersAsks = (w: Wallet) => w.askedFor('holders');

  it('DROPS WHAT WAS KEPT ONCE THE WALLET SHOWS THE FOUNDING SEAT SEALED ON THE KEPT ACCOUNT, AND SAYS NOTHING WAS KEPT WHEN IT WAS NOT', async () => {
    const { accountId, wallet } = await sentAndKept();
    wallet.sealedOn.add(ACCOUNT);
    /* RED WHEN: a company the wallet confirms finished stays kept as a creation, so the person is stranded on its step. */
    expect(await creation.forgetAFinishedCreation(accountId, WALLET, wallet, US)).toBe(true);
    expect(creation.companiesBeingCreated()).toEqual([]);
    /* RED WHEN: forgetting the creation drops the company's keys with it. */
    expect(keyring.seatHeldHere(accountId)).not.toBeNull();
    const asked = holdersAsks(wallet);
    /* RED WHEN: the wallet is asked about any label or account but the ones this device kept for the creation. */
    expect(asked).toHaveLength(1);
    expect(asked[0]!.company).toBe(wallet.drew);
    expect(asked[0]!.account).toBe(ACCOUNT);
    /* RED WHEN: the wallet is not asked whether the founding seat has sealed, the one fact that says the company is finished. */
    expect(asked[0]!.foundingSealed).toBe(true);
    const before = holdersAsks(wallet).length;
    /* RED WHEN: the wallet is asked, or an error thrown, for a company nothing is kept for. */
    expect(await creation.forgetAFinishedCreation(accountId, WALLET, wallet, US)).toBe(false);
    expect(holdersAsks(wallet)).toHaveLength(before);
  });

  it('KEEPS THE CREATION WHEN THE WALLET SHOWS ANOTHER ACCOUNT SEALED BUT NOT THE KEPT ONE', async () => {
    const { accountId, wallet } = await sentAndKept();
    wallet.sealedOn.add(OTHER_ACCOUNT);
    /* RED WHEN: a creation is forgotten on the word of anything but the wallet's read of the kept account, so a service that names another finished account strands an unfinished company. */
    await expect(creation.forgetAFinishedCreation(accountId, WALLET, wallet, US)).rejects.toThrow(/does not show/);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    expect(holdersAsks(wallet).map((a) => a.account)).toEqual([ACCOUNT]);
    expect(await creation.keptCreationShowsItsFoundingSealed(accountId, WALLET, wallet, US)).toBe(false);
  });

  it('KEEPS A CREATION THAT BUILT NO DEPLOY WITHOUT ASKING THE WALLET, AND READS NOTHING FOR A COMPANY NOT KEPT', async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    const id = creation.companiesBeingCreated()[0]!;
    /* RED WHEN: a creation with no deploy is read at the wallet on an account the page made up, or counted as sealed. */
    expect(await creation.keptCreationShowsItsFoundingSealed(id, WALLET, wallet, US)).toBe(false);
    await expect(creation.forgetAFinishedCreation(id, WALLET, wallet, US)).rejects.toThrow(/does not show/);
    expect(holdersAsks(wallet)).toEqual([]);
    expect(creation.companiesBeingCreated()).toEqual([id]);
    /* RED WHEN: a company nothing is kept for is taken as read. */
    expect(await creation.keptCreationShowsItsFoundingSealed('acc_AAAAAAAAAAAA', WALLET, wallet, US)).toBeNull();
  });
});

describe('A CREATION IS KEPT, ALSO WHEN THE SAVED KEYS WERE SHUT AT THE NEXT FIRST PRESS', () => {
  /* RED WHEN: a first press with the saved keys shut and a creation kept is refused, or writes over that creation instead of beside it. */
  it('KEEPS THE FIRST CREATION AS IT WAS WHEN A SECOND IS STARTED AFTER THE KEYS OPEN', async () => {
    const service = aService();
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    keyring.forgetLocally();
    signIn();
    expect(keyring.canOpenCompanies()).toBe(false);
    expect(creation.companiesBeingCreated()).toEqual([]);
    const posted = service.sent('POST /api/accounts').length;
    const writes = service.sent('PUT /api/me/keys').length;
    const second = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    expect(service.sent('POST /api/accounts')).toHaveLength(posted + 1);
    expect(service.sent('PUT /api/me/keys').length).toBeGreaterThan(writes);
    expect(creation.companiesBeingCreated()).toEqual([accountId, second.accountId]);
  });
});

describe("THE COMPANY'S SIGNERS ARE READ ON THIS DEVICE FROM ITS ROSTER RECORD ONLY", () => {
  /** The company the first press made, as the service serves it once the account is deployed, with its first roster beside it. */
  const servedAfterTheFirstPress = async () => {
    const service = aService();
    signIn();
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US);
    const made = madeOf(service);
    return { made, served: { ...made.founding.account, contractAddress: ACCOUNT, roster: made.founding.roster } };
  };
  /** Who holds the account, as the founding signer's own wallet reads it: their seat, and the key the deploy held it by. */
  const holders = (leaf: string) => async (): Promise<AccountHoldersRead> => ({
    committee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
    threshold: 1,
    seats: [leaf],
    approvals: 1,
    adoptedVaults: [],
    vaultThresholds: [],
    policyBar: null,
    seatBar: 1,
    founding: leaf,
    foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
    account: accountAddressFrom(ACCOUNT)
  });
  /** The company opened as this device opens it: its roster read through one view of the company over the service. */
  const openedThroughAView = (served: { readonly id: string }, holdersRead: ReturnType<typeof holders>) => {
    const refuse = async (): Promise<never> => {
      throw new Error('this read reaches no chain and no builder');
    };
    const view = companyViewFor(
      serviceSource(transport.serviceCall, served.id),
      { holders: holdersRead, onChain: refuse, builder: { anchorHeads: refuse } },
      refuse
    );
    const doors = { view: () => view, keysFor: keyring.seatHeldHere, servedKeyFor: keyring.viewingKeyFor };
    return (sealed: Parameters<typeof openAccountWith>[1]) =>
      openAccountWith(
        doors,
        sealed,
        holdersRead,
        (id) => anchoredEntering(id),
        () => leavesOfTheContract
      );
  };

  it("THE FOUNDING SIGNER'S DEVICE READS THE FIRST ROSTER ON ITS OWN SIGNING KEY, BEFORE ITS DIRECTORY ENTRY IS FILED", async () => {
    const { made, served } = await servedAfterTheFirstPress();
    const opened = await openedThroughAView(served, holders(made.founding.seat.leaf))(served);
    /* RED WHEN: the founding signer cannot read their own company before their entry is filed - they could then never set up their vault keys. */
    expect(opened?.signers.map((x) => [x.id, x.leafCommitment])).toEqual([
      [made.founding.seat.signerId, made.founding.seat.leaf]
    ]);
    expect(opened?.name).toBe('Acme Ltd');
    /* RED WHEN: the company opened is handed back without the entries this device refused and why, so no screen can say it. */
    expect(opened?.refused).toEqual([]);
  });

  it('A COMPANY WITH NO ROSTER RECORD IS REFUSED WITH THE FIXED SENTENCE, AND THE LIST ON ITS ACCOUNT RECORD IS NEVER READ', async () => {
    const { made, served } = await servedAfterTheFirstPress();
    const viewingKey = unwrapKey(
      made.founding.account.wrappedKeys[0]!,
      seatSavedFor(made.founding.account.id)!.wrappingSecret
    );
    const { roster: _filed, ...withoutIt } = served;
    /* The signers as an account record carried them before they were a record: a list that opens with the company's key. */
    const unsigned = sealAccount(
      openAccount(made.founding.account, viewingKey, made.founding.roster),
      viewingKey,
      []
    ).sealedRoster!;
    /* RED WHEN: a device reads a company's signers from anything but a roster record a seat signed. */
    await expect(
      openedThroughAView(served, holders(made.founding.seat.leaf))({ ...withoutIt, sealedRoster: unsigned })
    ).rejects.toThrow(NO_ROSTER_RECORD);
    await expect(openedThroughAView(served, holders(made.founding.seat.leaf))(withoutIt)).rejects.toThrow(
      NO_ROSTER_RECORD
    );
  });

  it('A FIRST ROSTER NOT SIGNED BY THE FOUNDING SEAT IS REFUSED', async () => {
    const { made, served } = await servedAfterTheFirstPress();
    const { filedBy: _was, ...unsigned } = served.roster;
    const another = signCompanyFiling(unsigned, newSigningKeypair().secret);
    /* RED WHEN: a first roster signed by a key other than this device's own, with no founding entry to hold it to, is believed. */
    await expect(
      openedThroughAView(served, holders(made.founding.seat.leaf))({ ...served, roster: another })
    ).rejects.toThrow(/does not believe the company's roster/u);
  });
});

describe("AN INVITEE'S DEVICE ASKS ITS OWN WALLET FOR ITS KEY FOR THE COMPANY ITS INVITATION NAMES", () => {
  it("the key comes back on a first open, the one the wallet works out from the invitation's label, so the seat's leaf can commit to it", async () => {
    aService();
    signIn();
    const label = companyLabelFrom(`co_${'d4'.repeat(32)}`);
    const wallet = new Wallet();
    const key = await keyring.walletKeyForAnInvitation(
      { accountId: 'acc_invited', label, account: accountAddressFrom(ACCOUNT) },
      WALLET,
      wallet,
      US
    );
    /* RED WHEN: on a first open the wallet's key for a named company is not handed back, so no invitee's leaf could commit to it. */
    expect(key).toEqual({ tag: 'schnorr', value: committeeKeyFor(identity, label).value.toLowerCase() });
    /* RED WHEN: the wallet is asked for any company but the one the invitation names. */
    expect(wallet.asks.map((a) => [a.kind, bodyField(a.body, 'company'), bodyField(a.body, 'account')])).toEqual([
      ['keyring', label, ACCOUNT]
    ]);
  });
});

describe('A DIRECTORY ENTRY STILL OWED IS KEPT BY THE WALLET, NEVER BY THIS PAGE', () => {
  it("this page writes no owed entry into the saved keys, and the seat it read keeps no inviter or invitation of the page's", async () => {
    const service = aService();
    signIn();
    await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, new Wallet(), US);
    const id = accountIdOf(madeOf(service));
    const signed = {
      committeeKey: { tag: 'schnorr', value: 'aa'.repeat(32) },
      entry: {
        account: ACCOUNT,
        seat: 'ab'.repeat(32),
        signingKey: 'ac'.repeat(32),
        wrappingKey: 'ad'.repeat(32),
        signature: 'ae'.repeat(64)
      }
    };
    /* RED WHEN: this page writes an owed directory entry into the saved keys. */
    await expect(
      keyring.oweDirectoryEntry(id, { person: A.id, company: companyLabelFrom(`co_${'d4'.repeat(32)}`), signed })
    ).rejects.toThrow(/no longer writes your saved keys/u);
    expect([seatSavedFor(id)!.invitedBy, seatSavedFor(id)!.invited]).toEqual([undefined, undefined]);
    expect(service.savesBy(A.id)).toHaveLength(1);
  });
});

describe('STARTING AN UNFINISHED CREATION AGAIN SETS IT ASIDE ONLY WHEN THE CHAIN, READ ON THIS DEVICE, SHOWS NO ACCOUNT AND NOTHING SENT CAN STILL LAND', () => {
  const TTL = Date.UTC(2026, 9, 20, 12, 0, 0);
  const FIVE = 5 * 60_000;
  type Seen = { held: boolean; blockHeight: number; blockTime: number; ttl: number | null };
  const absentAt = (blockTime: number, ttl: number | null = TTL): Seen => ({
    held: false,
    blockHeight: 10,
    blockTime,
    ttl
  });
  /** A creation signed and sent; the service reads it at `standing`; the device's chain read says `seen`. */
  const sentWith = async (standing: Record<string, unknown>, seen: Seen | Error = absentAt(TTL + FIVE + 1)) => {
    const states = { standing };
    const service = aService({ states, creationFails: () => true });
    signIn();
    const wallet = new Wallet();
    const asked: { account: string; indexer: unknown; transactions: string[] }[] = [];
    const withPresence: creation.AccountCreationBuilder = {
      accountPresence: async (input: { account: string; indexer: unknown; transactions: string[] }) => {
        asked.push(input);
        if (seen instanceof Error) throw seen;
        return seen;
      }
    };
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    await plantSent(accountId);
    return { service, states, wallet, accountId, b: withPresence, asked };
  };
  /** The wallet has named its indexer in an answer it completed, then cannot read the account. */
  const walletCannotRead = async (wallet: Wallet, accountId: string) => {
    await walletAsks.holdersFromTheWallet(
      WALLET,
      { company: wallet.drew!, account: accountAddressFrom(ACCOUNT) },
      wallet,
      US
    );
    wallet.refusesHolders = 'unreadable';
    void accountId;
  };
  const again = (id: string, wallet: Wallet, b: creation.AccountCreationBuilder | null) =>
    creation.startAnUnfinishedCreationAgain(id, WALLET, b, wallet, US);
  const deploying = { account: null, state: 'deploy-expired' };

  it("DROPS A CREATION THAT WAS NEVER SIGNED OR SENT, WITHOUT ASKING THE CHAIN, KEEPING THE COMPANY'S KEYS", async () => {
    aService();
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    /* RED WHEN: a creation nothing was signed for cannot be started again, which is how the first press stays refused. */
    expect(await again(accountId, wallet, null)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([]);
    expect(keyring.seatHeldHere(accountId)).not.toBeNull();
    expect(wallet.asks.filter((a) => a.kind === 'holders')).toHaveLength(0);
  });

  for (const state of ['finish-owed', 'finish-expired', 'pay-key-owed', 'finished']) {
    it(`NEVER SETS ASIDE A CREATION WHOSE DEPLOY LANDED: THE SERVICE SAYS ${state.toUpperCase()}`, async () => {
      const { accountId, wallet, b, asked } = await sentWith({ account: ACCOUNT, state });
      /* RED WHEN: a company whose deploy is on the chain is set aside, and its account is left unfinished. */
      expect(await again(accountId, wallet, b)).toEqual({ of: 'on-the-chain' });
      expect(creation.companiesBeingCreated()).toEqual([accountId]);
      expect(asked).toEqual([]);
    });
  }

  it('NEVER SETS ASIDE A CREATION THE WALLET READS AN ACCOUNT FOR, THOUGH THE SERVICE SAYS ITS DEPLOY NEVER LANDED', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying);
    /* RED WHEN: the service's word alone that the deploy never landed is enough. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'on-the-chain' });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    expect(asked).toEqual([]);
  });

  it('NEVER SETS ASIDE ON AN INDEXER THAT IS UNREACHABLE: THE READ THROWS, SO THE CREATION IS KEPT', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, new Error('the indexer answered 503.'));
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: a failed read of the chain is taken for an account that is not there. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(asked).toHaveLength(1);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('READS THE CHAIN AT THE INDEXER THE WALLET NAMED, WITH THE ACCOUNT AND BOTH KEPT TRANSACTIONS', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, {
      held: true,
      blockHeight: 10,
      blockTime: TTL,
      ttl: TTL
    });
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: the read goes to an indexer the wallet did not name, or leaves out the transactions the time to live is read from. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'on-the-chain' });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.indexer).toEqual({
      indexerUri: 'https://indexer.example/api/v4/graphql',
      indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
    });
    expect(asked[0]!.account).toBe(ACCOUNT);
    expect(asked[0]!.transactions).toHaveLength(2);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('KEEPS THE CREATION WHEN THE WALLET NEVER NAMED AN INDEXER: THERE IS NOWHERE TO READ THE CHAIN FROM', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying);
    wallet.refusesHolders = 'unreadable';
    /* RED WHEN: the chain is read at an indexer nobody the person trusts named. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(await again(accountId, wallet, null)).toEqual({ of: 'not-confirmed' });
    expect(asked).toEqual([]);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it("KEEPS A DEPLOY THE CHAIN'S OWN TIME SAYS CAN STILL LAND, THOUGH THE DEVICE CLOCK IS FAR AHEAD, AND SAYS HOW LONG TO WAIT", async () => {
    const { accountId, wallet, b } = await sentWith(deploying, absentAt(TTL - 60_000));
    await walletCannotRead(wallet, accountId);
    afterMinutes(24 * 60);
    const r = await again(accountId, wallet, b);
    /* RED WHEN: the device's clock decides, so a clock that is far ahead sets aside a deploy that is still live. */
    expect(r).toEqual({ of: 'may-still-land', minutes: 6 });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('KEEPS THE CREATION AT THE LAST INSTANT OF THE MARGIN, AND SETS IT ASIDE ONE MILLISECOND AFTER', async () => {
    const early = await sentWith(deploying, absentAt(TTL + FIVE));
    await walletCannotRead(early.wallet, early.accountId);
    /* RED WHEN: the margin is shorter than the service's five minutes. */
    expect(await again(early.accountId, early.wallet, early.b)).toEqual({ of: 'may-still-land', minutes: 1 });
    expect(creation.companiesBeingCreated()).toEqual([early.accountId]);
  });

  it("KEEPS THE CREATION WHEN A KEPT TRANSACTION'S TIME TO LIVE CANNOT BE READ", async () => {
    const { accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + 10 * FIVE, null));
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: a transaction that cannot be read is taken for one that has run out. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('SETS A CREATION ASIDE, NOT DELETES IT, ONCE A CLEAN READ SHOWS NO ACCOUNT PAST THE TIME TO LIVE AND THE MARGIN, KEEPING THE KEYS', async () => {
    const { accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: a deploy that cannot land and shows no account keeps the person from creating another company. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([]);
    expect(keyring.seatHeldHere(accountId)).not.toBeNull();
    /* RED WHEN: a creation set aside loses the name the person gave the company, so it is listed with no name. */
    expect(creation.companyNameKeptHere(accountId)).toBe(A_COMPANY.name);
  });

  it('NEVER SETS ASIDE A CREATION WHILE A COPY THE WALLET BUILT AGAIN AND SENT CAN STILL LAND, THOUGH THE SERVICE DID NOT KEEP IT AND THE COPY KEPT HERE HAS RUN OUT', async () => {
    const LATER = TTL + 30 * 60_000;
    const { accountId, wallet, asked } = await sentWith(deploying);
    /* The chain's newest block is past the kept copy's time and the margin; the copy carried again lives half an hour longer. */
    const b: creation.AccountCreationBuilder = {
      accountPresence: async (input: { account: string; indexer: unknown; transactions: string[] }) => {
        asked.push(input);
        return absentAt(TTL + FIVE + 1, input.transactions.includes('QUdBSU4=') ? LATER : TTL);
      }
    };
    await walletCannotRead(wallet, accountId);
    /* The service fails to keep it: the wallet sends it all the same. */
    await recordsThroughThePage(accountId, { deploy: 'QUdBSU4=', inserts: ['SU5BR0FJTg=='] });
    /* RED WHEN: the page judges by its own older copy alone, sets the creation aside while the copy the wallet sent can still land, and the person founds a second company beside it. */
    expect(await again(accountId, wallet, b)).toEqual({
      of: 'may-still-land',
      minutes: Math.ceil((LATER + FIVE - (TTL + FIVE)) / 60_000)
    });
    expect(asked.at(-1)!.transactions).toEqual(expect.arrayContaining(['QUdBSU4=', 'SU5BR0FJTg==']));
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('NEVER SETS ASIDE A CREATION WHILE THE SERVICE SAYS THE DEPLOY IT HOLDS CAN STILL LAND, THOUGH THIS TAB NEVER SAW THAT COPY', async () => {
    const { accountId, wallet, b } = await sentWith({ account: null, state: 'deploy-sent' }, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: a copy the wallet built again and sent from another tab is not weighed, and a creation that can still land is set aside. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('FINISHES A CREATION SET ASIDE IF ITS ACCOUNT LATER APPEARS: THE SERVICE READS THE DEPLOY LANDED AND THE CREATION COMES BACK', async () => {
    const { states, accountId, wallet, b, service } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([]);
    /* RED WHEN: a creation set aside is lost, so an account that landed late can never be finished. */
    states.standing = { account: ACCOUNT, state: 'finish-owed' };
    void service;
    expect(await creation.takeUpACreationSetAside(accountId)).toBe(true);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('LEAVES A CREATION SET ASIDE ALONE WHILE ITS DEPLOY IS NOT ON THE CHAIN, AND TAKES IT UP BESIDE ANOTHER WITHOUT TOUCHING THAT ONE', async () => {
    const { states, accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    /* RED WHEN: a creation set aside is taken up while the service reads its deploy as not landed. */
    expect(await creation.takeUpACreationSetAside('acc_AAAAAAAAAAAA')).toBe(false);
    await creation.startCompanyHeldFromTheStart({ ...A_COMPANY, name: 'Other Ltd' }, WALLET, wallet, US);
    const other = creation.companiesBeingCreated()[0]!;
    expect(other).not.toBe(accountId);
    states.standing = { account: ACCOUNT, state: 'finish-owed' };
    /* RED WHEN: taking one up is refused because another is kept, or replaces it. */
    expect(await creation.takeUpACreationSetAside(accountId)).toBe(true);
    expect(creation.companiesBeingCreated()).toEqual([accountId, other]);
    expect(creation.companyNameKeptHere(other)).toBe('Other Ltd');
    expect(creation.companyNameKeptHere(accountId)).toBe(A_COMPANY.name);
  });

  it('SETS ONE CREATION ASIDE WITHOUT TOUCHING THE OTHER, AND READS BACK SAVED KEYS WRITTEN IN THE OLDER SHAPE WITH BOTH', async () => {
    const { states, accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    const other = await creation.startCompanyHeldFromTheStart({ ...A_COMPANY, name: 'Other Ltd' }, WALLET, wallet, US);
    /* RED WHEN: starting one again sets aside, drops or changes the other creation. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([other.accountId]);
    expect(creation.companyAwaitingItsSecondPress(other.accountId)).toEqual({
      accountId: other.accountId,
      account: null
    });
    expect(creation.companyNameKeptHere(accountId)).toBe(A_COMPANY.name);
    expect(creation.companyBeingCreatedLabel(accountId)).toBeNull();
    /* RED WHEN: the change this tab asked for is not carried in its next ask, or the wallet does not make it. */
    await keyring.openKeysWithWallet(WALLET, wallet, US);
    expect(creation.companiesBeingCreated()).toEqual([other.accountId]);
    /* The saved keys, as a build that kept the one set aside apart wrote them. */
    unsealing.rewrite = (plain) => {
      const k: unknown = JSON.parse(plain);
      const creations = bodyField(k, 'creations');
      if (creations === undefined || typeof creations !== 'object' || creations === null) return plain;
      const active: Record<string, unknown> = {};
      const aside: Record<string, unknown> = {};
      for (const [id, c] of Object.entries(creations)) {
        const { setAside, ...rest } = typeof c === 'object' && c !== null ? c : { setAside: undefined };
        (setAside === true ? aside : active)[id] = rest;
      }
      return JSON.stringify({ ...Object(k), creations: active, creationsSetAside: aside });
    };
    await reload(wallet);
    /* RED WHEN: a creation set aside in the older shape is lost when the keys are read, or read as one being finished. */
    expect(creation.companiesBeingCreated()).toEqual([other.accountId]);
    expect(creation.companyNameKeptHere(accountId)).toBe(A_COMPANY.name);
    expect(creation.companyNameKeptHere(other.accountId)).toBe('Other Ltd');
    states.standing = { account: ACCOUNT, state: 'finish-owed' };
    expect(await creation.takeUpACreationSetAside(accountId)).toBe(true);
    expect(creation.companiesBeingCreated().sort()).toEqual([accountId, other.accountId].sort());
  });

  it('NEVER DROPS A SIGNED CREATION BECAUSE ANOTHER ONE WAS STARTED AGAIN: EACH IS READ ON THE CHAIN FOR ITSELF', async () => {
    const { accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + FIVE));
    await walletCannotRead(wallet, accountId);
    const other = await creation.startCompanyHeldFromTheStart({ ...A_COMPANY, name: 'Other Ltd' }, WALLET, wallet, US);
    /* RED WHEN: starting the unsent one again clears the sent one with it, or the sent one is dropped without its own chain read. */
    expect(await again(other.accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    expect(await again(accountId, wallet, b)).toEqual({ of: 'may-still-land', minutes: 1 });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    expect(keyring.seatHeldHere(other.accountId)).not.toBeNull();
  });

  it('IS JUDGED BY THE COPY IN THE NEWEST SAVED KEYS: ONE BUILT AGAIN IN ANOTHER TAB CAN STILL LAND', async () => {
    const LATER = TTL + 30 * 60_000;
    const { accountId, wallet, asked } = await sentWith(deploying);
    const b: creation.AccountCreationBuilder = {
      accountPresence: async (input: { account: string; indexer: unknown; transactions: string[] }) => {
        asked.push(input);
        return absentAt(TTL + FIVE + 1, input.transactions.includes('TkVXRVI=') ? LATER : TTL);
      }
    };
    await walletCannotRead(wallet, accountId);
    sentElsewhere(accountId, 'TkVXRVI=');
    /* RED WHEN: a tab left open judges by its older copy, sets the creation aside, and a second company is made beside one that can still land. */
    expect(await again(accountId, wallet, b)).toMatchObject({ of: 'may-still-land' });
    expect(asked.at(-1)!.transactions).toContain('TkVXRVI=');
    expect(creationSavedFor(accountId)!.setAside).toBeUndefined();
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('NEVER DROPS AS UNSIGNED ONE THAT ANOTHER TAB HAS SIGNED AND SENT SINCE', async () => {
    aService({ states: { standing: deploying } });
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    sentElsewhere(accountId, DEPLOY);
    /* RED WHEN: what this tab holds, in which nothing is signed yet, decides. */
    expect(await again(accountId, wallet, null)).not.toEqual({ of: 'dropped' });
    expect(creationSavedFor(accountId)).toBeDefined();
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('STOPS WHEN THE SAVED KEYS HAVE CHANGED AND CANNOT BE READ AGAIN', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    sentElsewhere(accountId, DEPLOY);
    wallet.opensNoKeys = true;
    /* RED WHEN: a newer copy nobody could read is passed over and the older one judged. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(asked).toEqual([]);
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
  });

  it('STOPS WHEN THE NEWEST SAVED KEYS NO LONGER KEEP IT', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    const saved = current!.store.get(A.id)!;
    const key = savedKeysKey(A.id);
    const without = withoutCreation(openKeyring(keptSealed(saved.bundle), key).keyring, accountId);
    current!.store.set(A.id, { bundle: sealKeyring(without, key).sealed, version: saved.version + 1 });
    /* RED WHEN: a creation finished or forgotten elsewhere is said to be dropped from here. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(asked).toEqual([]);
  });

  it('SETS NOTHING ASIDE WHEN THE SAVED KEYS CHANGE BETWEEN THE JUDGING AND THE WRITING', async () => {
    const { accountId, wallet, asked } = await sentWith(deploying);
    const b: creation.AccountCreationBuilder = {
      accountPresence: async (input: { account: string; indexer: unknown; transactions: string[] }) => {
        asked.push(input);
        if (asked.length === 1) sentElsewhere(accountId, 'TkVXRVI=');
        return absentAt(TTL + FIVE + 1);
      }
    };
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: a judgement made on older saved keys is written over newer ones, or said to be done. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(creationSavedFor(accountId)).toMatchObject({ deploy: { tx: 'TkVXRVI=' } });
    expect(creationSavedFor(accountId)!.setAside).toBeUndefined();
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    /* RED WHEN: the change is still asked of the wallet at a later reading of the saved keys. */
    await keyring.openKeysWithWallet(WALLET, wallet, US);
    expect(creationSavedFor(accountId)!.setAside).toBeUndefined();
  });

  it('SAYS IT IS DROPPED ONLY ONCE THE SERVICE KEEPS THE SAVED KEYS THAT SAY SO', async () => {
    let full = false;
    const states = { standing: deploying };
    aService({
      states,
      refuses: { 'PUT /api/me/keys': () => (full ? { status: 413, body: { error: 'too large' } } : null) }
    });
    signIn();
    const wallet = new Wallet();
    const { accountId } = await creation.startCompanyHeldFromTheStart(A_COMPANY, WALLET, wallet, US);
    await plantSent(accountId);
    await walletCannotRead(wallet, accountId);
    const b: creation.AccountCreationBuilder = { accountPresence: async () => absentAt(TTL + FIVE + 1) };
    full = true;
    /* RED WHEN: a change the service did not keep is said as done, so another tab still finishes the company. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'not-confirmed' });
    expect(creation.companiesBeingCreated()).toEqual([accountId]);
    full = false;
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(creationSavedFor(accountId)!.setAside).toBe(true);
  });

  it('CAN BE STARTED AGAIN ONCE MORE AFTER IT WAS TAKEN UP: ITS ACCOUNT IS ASKED FOR, AND NOTHING IS LEFT TO LAND', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, absentAt(TTL + FIVE + 1, null));
    await walletCannotRead(wallet, accountId);
    const past: creation.AccountCreationBuilder = { accountPresence: async () => absentAt(TTL + FIVE + 1) };
    expect(await again(accountId, wallet, past)).toEqual({ of: 'dropped' });
    expect(creationSavedFor(accountId)).toMatchObject({ setAside: true, account: ACCOUNT, deploy: null, signed: null });
    expect(await creation.takeUpACreationSetAside(accountId)).toBe(true);
    /* RED WHEN: one taken up on the service's word can never be let go again, for want of a transaction to judge by. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(asked.map((a) => [a.account, a.transactions])).toEqual([[ACCOUNT, []]]);
    expect(creation.companiesBeingCreated()).toEqual([]);
  });

  it('CAN BE STARTED AGAIN BY A FOUNDER WHOSE WALLET HAS READ NO ACCOUNT YET: OPENING THE SAVED KEYS NAMES ITS INDEXER', async () => {
    const { accountId, wallet, b, asked } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    wallet.refusesHolders = 'unreadable';
    wallet.namesIndexerWithKeys = true;
    await reload(wallet);
    /* RED WHEN: only a completed read of an account names the indexer, so a first company that never landed is stuck for good. */
    expect(await again(accountId, wallet, b)).toEqual({ of: 'dropped' });
    expect(asked.map((a) => a.indexer)).toEqual([ITS_INDEXER]);
  });

  it('REFUSES A COMPANY THIS TAB KEEPS NO CREATION OF, AND DROPS NOTHING OF A COMPANY SOMEBODY ELSE STARTED', async () => {
    const { accountId, wallet, b } = await sentWith(deploying, absentAt(TTL + FIVE + 1));
    await walletCannotRead(wallet, accountId);
    /* RED WHEN: starting again a company that is not kept here is taken as done. */
    await expect(creation.startAnUnfinishedCreationAgain('acc_AAAAAAAAAAAA', WALLET, b, wallet, US)).rejects.toThrow(
      /keeps no creation/
    );
    keyring.signedInByAnotherScreen({
      user: { id: 'usr_b', email: null, name: 'Sam' },
      address: ADDRESS,
      created: true,
      session: {}
    });
    await keyring.openKeysWithWallet(WALLET, new Wallet(), US);
    /* RED WHEN: a person sets aside the creation another person started on the same browser. */
    await expect(again(accountId, wallet, b)).rejects.toThrow();
  });
});
