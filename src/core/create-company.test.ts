import { readFileSync } from 'node:fs';

import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { x25519 } from '@noble/curves/ed25519.js';
import { identityFromWords, newWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { Ask, KeyringRequest } from 'midnight-identity/profile/request';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { HEX64, type Sealed } from 'vaults-core/core/crypto.js';
import { fromHex, seal, signingPublicKeyOf, toHex, unseal, unwrapKey, wrapKey } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import {
  foundedAsTheWalletAnswers,
  keyringAsTheWalletAnswers,
  savedKeysSealKey
} from 'vaults-wallet/testing/a-wallet-founds-a-company';
import type * as CompanyCreation from 'vaults-web-shared/company-creation.js';
import type { CompanyToFound } from 'vaults-web-shared/company-creation.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type { Openable, WalletWindow } from 'vaults-web-shared/wallet-sign-in.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

/** Starting a company runs against a recording server and a real wallet over a real channel, so its order is read off what happened. */

/** A seat's signing public key, as the wallet reads it from the saved keys for a page. */
const publicOf = (secret: string | undefined): string | null =>
  secret === undefined ? null : signingPublicKeyOf(secret).toLowerCase();

/** The public half of a wrapping secret, as `newWrappingKeypair` computes it. */
const x25519PublicOf = (secret: string) => toHex(x25519.getPublicKey(fromHex(secret)));

const US = 'https://payroll.example';
const ELSEWHERE = 'https://payroll.self-hosted.example';
const WALLET = 'https://wallet.example';

/** The company's account on the chain, as the deploy this device builds names it. */
const DEPLOYED = 'a1'.repeat(32);
/** Every label a wallet on this journey made up, in order, so a test can say which one the page used. */
const drawn: CompanyLabel[] = [];
const draw = (): CompanyLabel => {
  const label = companyLabelFrom('co_' + (drawn.length + 1).toString(16).padStart(64, '0'));
  drawn.push(label);
  return label;
};

/** The site's identifier for the person who signs in, whichever device they use. */
const PERSON = 'usr_founder';

/** Each set of words has its own address: a wallet holds an address only when it is the one it signed in with. */
const FOUNDER_WORDS = TEST_MNEMONIC;
const FOUNDER_ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const SOMEBODY_ELSE_WORDS = newWords();
const SOMEBODY_ELSE_ADDRESS = 'mn_addr_test1pppppppppppppppppppp';

const NORTHWIND: CompanyToFound = { name: 'Northwind', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 };
const SOUTHWIND: CompanyToFound = { name: 'Southwind', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 };

/** One timeline for the server and the wallet, so "the wallet was asked before the company was created" is read off one list. */
const journey: string[] = [];

/** What a person's decline on the wallet's screen sends back. */
const DECLINED = { schema: 'midnight-identity/disclosure-refused/v1', reason: 'declined' } as const;

const identities = new Map<string, ReturnType<typeof identityFromWords>>();
const identityOf = (words: readonly string[] | string) => {
  const name = typeof words === 'string' ? words : words.join(' ');
  let identity = identities.get(name);
  if (!identity) {
    identity = identityFromWords(words);
    identities.set(name, identity);
  }
  return identity;
};

class WalletAtTheOtherEnd implements Openable {
  private handler: ((event: MessageEvent) => void) | null = null;
  readonly asked: unknown[] = [];
  /** Every keyring question, as the wallet's own parser read it. */
  readonly keyringAsks: KeyringRequest[] = [];
  /** Why the wallet refused to build an answer, when it did. */
  readonly refused: string[] = [];
  /** Every keyring answer the wallet actually sent. */
  readonly released: unknown[] = [];
  private readonly tab = {
    postMessage: (m: unknown) => {
      this.onAsk(m);
    },
    messageSource: new MessageChannel().port1
  };

  constructor(
    private readonly answer: (ask: Ask) => unknown,
    private readonly observing: string = US
  ) {}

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
  /* No real timers: nothing here waits, and a dangling one outlives the test. */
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
    this.asked.push(message);
    const ask = parseAsk(message, this.observing, 0);
    journey.push(`wallet ${ask.kind}`);
    if (ask.kind === 'keyring') this.keyringAsks.push(ask);
    let reply: unknown;
    try {
      reply = this.answer(ask);
      if (ask.kind === 'keyring') this.released.push(reply);
    } catch (e) {
      /* A refusing wallet builds and sends nothing; the one thing that comes back is the person declining. */
      const code = e instanceof Error && 'code' in e ? e.code : undefined;
      if (typeof code !== 'string') throw e;
      this.refused.push(code);
      reply = DECLINED;
    }
    queueMicrotask(() => this.deliver(reply));
  }
}

/** A wallet answering honestly: it holds one address, and gives the keyring key only for a question naming it or none. */
const honestly =
  (words: readonly string[] | string, address: string) =>
  (ask: Ask): unknown => {
    if (ask.kind === 'sign-in') return { schema: 'a-sign-in', address };
    if (ask.kind === 'keyring' && ask.drawLabel)
      return foundedAsTheWalletAnswers(identityOf(words), ask, (held) => held === address, 0, draw);
    if (ask.kind === 'keyring') return keyringAsTheWalletAnswers(identityOf(words), ask, (held) => held === address, 0);
    return { schema: 'not-something-this-journey-asks-a-wallet-for' };
  };

/** The key a person's saved keys are sealed under, derived here, away from the tab. */
const theKeyringKey = (words: readonly string[] | string, ask: KeyringRequest): string =>
  savedKeysSealKey(identityOf(words), { requester: ask.requester, person: PERSON });

/** The ordinary key of one company, as an unlock of that company would release it. */
const theCompanyKey = (words: readonly string[] | string, ask: KeyringRequest, company: CompanyLabel): string =>
  toHex(
    unlockKeyFor(identityOf(words), {
      schema: ask.schema,
      kind: 'unlock',
      requester: ask.requester,
      purpose: ask.purpose,
      nonce: ask.nonce,
      expiresAt: ask.expiresAt,
      company,
      account: accountAddressFrom(DEPLOYED)
    })
  );

const Kept = z.looseObject({
  signingSecret: z.string().optional(),
  blinding: z.string().optional(),
  wrappingSecret: z.string().optional()
});
const SealedBundle = z.object({ iv: z.string(), tag: z.string(), body: z.string() });
const Opened = z.object({ accounts: z.record(z.string(), Kept) });
type Opened = z.infer<typeof Opened>;

/** What a saved bundle holds when opened with `key`, or null when it does not open. */
const opened = (bundle: Sealed | null, key: string): Opened | null => {
  if (bundle === null) return null;
  try {
    return Opened.parse(JSON.parse(unseal(bundle, key)));
  } catch {
    return null;
  }
};

/** The three secrets of one seat in opened saved keys; throws when the seat or one of them is missing. */
const seatIn = (inside: Opened | null, accountId: string) => {
  const kept = inside?.accounts[accountId];
  if (kept?.signingSecret === undefined || kept.blinding === undefined || kept.wrappingSecret === undefined) {
    throw new Error(`the saved keys hold no whole seat for ${accountId}`);
  }
  return { signingSecret: kept.signingSecret, blinding: kept.blinding, wrappingSecret: kept.wrappingSecret };
};

interface Recorded {
  url: string;
  method: string;
  body: string;
}

/** A server that remembers what it was told: the bundle a founder writes is the one a second device reads, and a write that did not see the last one is refused. */
function aServer(
  opts: {
    /** Keys already saved for this person before the journey starts. */
    saved?: Sealed;
  } = {}
) {
  const seen: Recorded[] = [];
  /** The bundle the server is holding. Written by a PUT, served by a GET. */
  let held: { keyBundle: Sealed | null; version: number } = opts.saved
    ? { keyBundle: opts.saved, version: 1 }
    : { keyBundle: null, version: 0 };
  let created = 0;
  let lastMade = '';

  const answer = (method: string, url: string, body: string): { status: number; json: unknown } => {
    if (method === 'POST' && url === '/api/auth/wallet/challenge') {
      return { status: 200, json: { nonce: 'n', handle: 'h', expiresAt: new Date(600_000).toISOString() } };
    }
    if (method === 'POST' && url === '/api/auth/wallet') {
      /* The address the answering wallet signed in as. */
      const response = bodyField(JSON.parse(body || '{}'), 'response');
      const address = bodyField(response, 'address');
      return {
        status: 200,
        json: {
          session: { token: 'tok' },
          address: typeof address === 'string' ? address : null,
          created: true,
          user: { id: PERSON, email: null, name: '' }
        }
      };
    }
    if (method === 'GET' && url === '/api/me') {
      return { status: 200, json: { user: { id: PERSON, email: null, name: '' } } };
    }
    if (method === 'POST' && url === '/api/accounts') {
      created += 1;
      lastMade = bodyString(bodyField(bodyField(JSON.parse(body), 'founding'), 'account'), 'id');
      return { status: 201, json: { account: { id: lastMade }, state: 'made' } };
    }
    if (method === 'GET' && url === '/api/me/keys') {
      return { status: 200, json: { keyBundle: held.keyBundle, version: held.version } };
    }
    if (method === 'PUT' && url === '/api/me/keys') {
      const parsed: unknown = JSON.parse(body);
      const ifVersion = bodyField(parsed, 'ifVersion');
      /* As the real service: a save that names no version is an overwrite, and one that names a stale version is refused. */
      if (ifVersion !== undefined && ifVersion !== held.version) {
        return { status: 409, json: { error: 'the keys changed on another device since this tab read them' } };
      }
      held = { keyBundle: SealedBundle.parse(bodyField(parsed, 'keyBundle')), version: held.version + 1 };
      return { status: 200, json: { version: held.version } };
    }
    throw new Error(`no route for ${method} ${url}`);
  };

  const fetchImpl: typeof fetch = async (url, init) => {
    const method = String(init?.method ?? 'GET');
    const body = init?.body === undefined ? '' : String(init.body);
    seen.push({ url: String(url), method, body });
    journey.push(`${method} ${String(url)}`);
    const r = answer(method, String(url), body);
    return Response.json(r.json, { status: r.status });
  };

  return {
    seen,
    fetchImpl,
    createdCount: () => created,
    /** The id of the company the last request to create one made. */
    madeId: () => lastMade,
    bundle: () => held,
    /** Another device saving keys for this person, under whatever key it holds. */
    savedElsewhere: (keyBundle: Sealed) => {
      held = { keyBundle, version: held.version + 1 };
    },
    /** The server answering from an earlier moment: what it held then, at that version. */
    goesBackTo: (earlier: { keyBundle: Sealed | null; version: number }) => {
      held = earlier;
    },
    /** Every bundle write this tab attempted, taken or refused. */
    wrote: () => seen.filter((r) => r.method === 'PUT' && r.url === '/api/me/keys'),
    reads: () => seen.filter((r) => r.method === 'GET' && r.url === '/api/me/keys').length,
    everything: () => JSON.stringify(seen)
  };
}

/** Installs the fake window and transport for one journey, and takes them away. */
const realFetch = globalThis.fetch;
const realWindow: unknown = Reflect.get(globalThis, 'window');

function inABrowser(view: Openable, fetchImpl: typeof fetch, origin = US) {
  Reflect.set(globalThis, 'window', Object.assign(view, { location: { origin } }));
  globalThis.fetch = fetchImpl;
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  Reflect.set(globalThis, 'window', realWindow);
  journey.length = 0;
  /* The module holds a key and possibly a founder's secrets; a left-over one would hand the next test a signed-in tab. */
  const keyring = await import('vaults-web-shared/keyring.js');
  keyring.forgetLocally();
});

type TheKeyringAndItsJourneys = typeof Keyring & typeof CompanyCreation & typeof ServiceTransport;

/** What the page's keys, its company creation and its service transport export, as one object, for a test that drives all three. */
const theKeyringAndItsJourneys = async (): Promise<TheKeyringAndItsJourneys> => ({
  ...(await import('vaults-web-shared/keyring.js')),
  ...(await import('vaults-web-shared/company-creation.js')),
  ...(await import('vaults-web-shared/service-transport.js'))
});

/** The founding signer's own wallet, signed in, in a tab at `origin`. */
async function signedInWith(
  server: ReturnType<typeof aServer>,
  words: readonly string[] | string = FOUNDER_WORDS,
  address = FOUNDER_ADDRESS,
  origin = US,
  /* The transport this tab talks through, when it is not the server as it stands. */
  through: (view: WalletAtTheOtherEnd) => typeof fetch = () => server.fetchImpl
) {
  const view = new WalletAtTheOtherEnd(honestly(words, address), origin);
  inABrowser(view, through(view), origin);
  const keyring = await theKeyringAndItsJourneys();
  await keyring.signInWithWallet(WALLET, undefined, view);
  return { view, keyring };
}

/** A transport on which another device saves keys for this person just before this tab's first save arrives. */
const anotherDeviceSavesBeforeTheFirstSave = (server: ReturnType<typeof aServer>, view: () => WalletAtTheOtherEnd) => {
  let done = false;
  const transport: typeof fetch = async (url, init) => {
    if (String(init?.method ?? 'GET') === 'PUT' && url === '/api/me/keys' && !done) {
      done = true;
      server.savedElsewhere(
        seal(
          JSON.stringify({ accounts: { acc_elsewhere: { signerId: 'sgn_elsewhere' } } }),
          theKeyringKey(FOUNDER_WORDS, view().keyringAsks[0]!)
        )
      );
    }
    return server.fetchImpl(url, init);
  };
  return transport;
};

/** A transport on which the first save of this tab's keys is refused because the sign-in has ended. */
const theSignInEndsOnTheFirstSave = (server: ReturnType<typeof aServer>) => {
  let sent = false;
  const transport: typeof fetch = async (url, init) => {
    const method = String(init?.method ?? 'GET');
    if (method === 'PUT' && url === '/api/me/keys' && !sent) {
      sent = true;
      server.seen.push({ url: String(url), method, body: String(init?.body ?? '') });
      journey.push(`${method} ${String(url)}`);
      return Response.json({ error: 'not signed in' }, { status: 401 });
    }
    return server.fetchImpl(url, init);
  };
  return transport;
};

/** The first press for `NORTHWIND`, and the id of the company it made. */
const startedBy = async (view: WalletAtTheOtherEnd, keyring: TheKeyringAndItsJourneys, company = NORTHWIND) => {
  const started = await keyring.startCompanyHeldFromTheStart(company, WALLET, view, US);
  return started.accountId;
};

describe('§1 - OPEN YOUR KEYS, SAVE THE SEAT, THEN SEND THE COMPANY - IN THAT ORDER', () => {
  /* RED WHEN: a person signed in with their wallet and nothing saved cannot start a company, or starts one and is left without its keys, so the company's records cannot be opened. */
  it('A SIGNED-IN WALLET PERSON WITH NOTHING SAVED STARTS A COMPANY AND ENDS UP HOLDING ITS KEYS', async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    /* Signed in, and able to open nothing: a signature is not a key. */
    expect(keyring.canOpenCompanies()).toBe(false);

    const accountId = await startedBy(view, keyring);

    expect(accountId).toBe(server.madeId());
    expect(keyring.canOpenCompanies()).toBe(true);
    const held = keyring.seatHeldHere(accountId);
    expect(held?.signingPublicKey).toMatch(HEX64);
    const inside = opened(server.bundle().keyBundle, theKeyringKey(FOUNDER_WORDS, view.keyringAsks[0]!));
    const seat = seatIn(inside, accountId);
    /* RED WHEN: the tab holds the seat by anything but its public half: its secret stays in the saved keys only the wallet opens. */
    expect(publicOf(seat.signingSecret)).toBe(held?.signingPublicKey);
    expect(JSON.stringify(held)).not.toContain(seat.signingSecret);
  });

  it('THE WALLET IS ASKED ONCE, FOR THIS PERSON AND THE ADDRESS THEY SIGNED IN AS, AND THE KEYS ARE SAVED BEFORE THE COMPANY IS SENT', async () => {
    /* The keys' key is open before the company exists, so a refusing wallet or unopenable saved keys leave no company without keys. */
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    await startedBy(view, keyring);

    expect(
      journey.filter((step) => step.startsWith('wallet ')),
      'a sign-in, then one keyring question'
    ).toEqual(['wallet sign-in', 'wallet keyring']);
    const [ask] = view.keyringAsks;
    expect(ask?.person).toBe(PERSON);
    expect(ask?.signedInAs).toBe(FOUNDER_ADDRESS);
    expect(ask?.company, 'no company is named when opening keys').toBeNull();
    /* RED WHEN: the page names the label itself, or posts one the wallet did not draw. */
    expect(ask?.drawLabel).toBe(true);
    const posted = server.seen.find((r) => r.method === 'POST' && r.url === '/api/accounts')!;
    expect(bodyField(JSON.parse(posted.body), 'companyLabel')).toBe(drawn[drawn.length - 1]);

    const opens = journey.indexOf('wallet keyring');
    const save = journey.indexOf('PUT /api/me/keys');
    const create = journey.indexOf('POST /api/accounts');
    expect(opens).toBeGreaterThanOrEqual(0);
    expect(save).toBeGreaterThan(opens);
    expect(create).toBeGreaterThan(save);
  });

  /* RED WHEN: what is saved opens only with one company's key, so a second company's keys would have nowhere to go, or the saved keys are not the ones the company was made with. */
  it("WHAT IS SAVED OPENS WITH THE KEY THE WALLET DERIVES FOR THIS PERSON, AND NOT WITH THE COMPANY'S KEY", async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    const accountId = await startedBy(view, keyring);

    expect(server.wrote().length).toBeGreaterThan(0);
    const bundle = server.bundle().keyBundle;
    const ask = view.keyringAsks[0]!;
    /* A bundle sealed under one company's key could never take a second company's keys. */
    expect(
      opened(bundle, theCompanyKey(FOUNDER_WORDS, ask, drawn[drawn.length - 1]!)),
      "not under the company's key"
    ).toBeNull();
    const inside = opened(bundle, theKeyringKey(FOUNDER_WORDS, ask));
    expect(inside, "it opens with this person's keyring key").not.toBeNull();
    const seat = seatIn(inside, accountId);
    expect(publicOf(seat.signingSecret)).toBe(keyring.seatHeldHere(accountId)?.signingPublicKey);
    expect(JSON.stringify(keyring.seatHeldHere(accountId))).not.toContain(seat.blinding);
  });
});

describe('§2 - A FRESH TAB OPENS WHAT WAS SAVED', () => {
  /* RED WHEN: a person who opens a new tab and signs in with the same wallet cannot open the company's keys. */
  it("A FRESH TAB, SIGNED IN WITH THE SAME WALLET, OPENS THE COMPANY'S KEYS", async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    const accountId = await startedBy(view, keyring);
    const secret = keyring.seatHeldHere(accountId)!.signingPublicKey;

    keyring.forgetLocally();
    expect(keyring.canOpenCompanies()).toBe(false);
    expect(keyring.seatHeldHere(accountId)).toBeNull();

    await keyring.signInWithWallet(WALLET, undefined, view);
    await keyring.openKeysWithWallet(WALLET, view, US);

    expect(keyring.canOpenCompanies()).toBe(true);
    expect(keyring.seatHeldHere(accountId)?.signingPublicKey).toBe(secret);
  });
});

describe('§3 - NO PASSWORD, ANYWHERE ON THIS JOURNEY', () => {
  /* RED WHEN: anything the person could sign in with by password, or a derived password key, is sent to the service while a company is made. */
  it('NOT ONE REQUEST CARRIES AUTH MATERIAL', async () => {
    /* Every byte this tab handed the server is searched, so a regression that puts auth material back on the wire is caught. */
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    await startedBy(view, keyring);

    const everything = server.everything();
    for (const word of ['authKey', 'authSalt', 'password', 'argon']) {
      expect(everything, word).not.toContain(word);
    }
    /* It really did run: an absence test passes just as well when nothing
     * happened at all. */
    expect(server.wrote().length).toBeGreaterThan(0);
    expect(server.createdCount()).toBe(1);
  });

  /* RED WHEN: someone adds a password or password-derived sign-in to the code that creates a company. */
  it('AND THE CREATION PATH HAS NOWHERE TO PUT ONE', () => {
    /* The slice stays on the creation path: widening it to the whole file would be a different test with the same name. */
    const src = readFileSync(new URL('../../packages/web-shared/src/company-creation.ts', import.meta.url), 'utf8');
    const opens = src.indexOf('export async function startCompanyHeldFromTheStart');
    const closes = src.length;
    /* The slice is asserted non-empty first, so it cannot pass over the wrong text. */
    expect(opens, 'the first creation export is still in the module').toBeGreaterThan(-1);
    expect(closes).toBeGreaterThan(opens);
    const path = src.slice(opens, closes);

    /* It really is the creation path and not an empty slice. */
    expect(path).toContain('export async function startCompanyHeldFromTheStart');
    expect(path).toContain('export async function finishCompanyInTheWallet');

    /* Comments may say the words; only code may not contain them. */
    const code = path.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).toContain('export async function startCompanyHeldFromTheStart');

    for (const word of ['password', 'authKey', 'authSalt', 'derive(', 'deriveAuthMaterial']) {
      expect(code, word).not.toContain(word);
    }
  });
});

describe("§4 - THE FOUNDING SIGNER'S FIRST DEVICE IS NOT SPECIAL", () => {
  /* RED WHEN: a person on a new laptop, with only their wallet's words and a different address, cannot open the company's keys, or opening them changes what is saved. */
  it("A SECOND DEVICE, FROM THE WORDS ALONE, AT ANOTHER ADDRESS, OPENS THE COMPANY'S KEYS", async () => {
    /* Device two is a wallet rebuilt from the same words at another host, with only what the server holds. */
    const server = aServer();
    const { view: deviceOne, keyring } = await signedInWith(server);
    const accountId = await startedBy(deviceOne, keyring);
    const first = keyring.seatHeldHere(accountId)!;
    expect(server.bundle().keyBundle).toBeTruthy();

    /* Everything device one held is gone. This is the new laptop. */
    keyring.forgetLocally();
    expect(keyring.canOpenCompanies()).toBe(false);
    expect(keyring.seatHeldHere(accountId)).toBeNull();

    const { view: deviceTwo } = await signedInWith(server, FOUNDER_WORDS, FOUNDER_ADDRESS, ELSEWHERE);
    const writes = server.wrote().length;
    await keyring.openKeysWithWallet(WALLET, deviceTwo, ELSEWHERE);

    expect(keyring.canOpenCompanies()).toBe(true);
    expect(keyring.seatHeldHere(accountId)).toEqual(first);
    /* Opening wrote nothing. */
    expect(server.wrote()).toHaveLength(writes);

    /* The viewing key wrapped to the seat's wrapping key unwraps with the secret read from the saved keys, the last link from the words. */
    const keys = seatIn(
      opened(server.bundle().keyBundle, theKeyringKey(FOUNDER_WORDS, deviceTwo.keyringAsks[0]!)),
      accountId
    );
    const viewingKey = 'ff'.repeat(32);
    const forTheFounder = wrapKey(viewingKey, x25519PublicOf(keys.wrappingSecret));
    expect(unwrapKey(forTheFounder, keys.wrappingSecret)).toBe(viewingKey);
  });

  /* RED WHEN: another wallet in the same browser is handed the person's keys, or the page reads or writes anything because of it. */
  it('A DIFFERENT WALLET, ASKED FOR THE ADDRESS THIS TAB SIGNED IN AS, GIVES NOTHING', async () => {
    /* A different wallet holds no account at the address this tab signed in as, so it builds no answer and nothing is read or written. */
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    await startedBy(view, keyring);
    keyring.forgetLocally();
    await keyring.signInWithWallet(WALLET, undefined, view);

    const somebodyElse = new WalletAtTheOtherEnd(honestly(SOMEBODY_ELSE_WORDS, SOMEBODY_ELSE_ADDRESS));
    const requestsBefore = server.seen.length;
    await expect(keyring.openKeysWithWallet(WALLET, somebodyElse, US)).rejects.toThrow(
      /did not approve it in your wallet/
    );

    expect(somebodyElse.keyringAsks[0]?.signedInAs).toBe(FOUNDER_ADDRESS);
    expect(somebodyElse.refused).toEqual(['address-not-held']);
    expect(somebodyElse.released, 'no key was sent').toHaveLength(0);
    expect(keyring.canOpenCompanies()).toBe(false);
    /* The tab read the sealed saved keys and the companies' served keys to hand them in, and wrote nothing. */
    expect(
      server.seen.slice(requestsBefore).map((r) => `${r.method} ${r.url}`),
      'nothing was written'
    ).toEqual(['GET /api/me/keys', 'GET /api/accounts']);
  });

  /* RED WHEN: another wallet's key opens the person's keys, or starting a company from that tab saves over what the person had saved. */
  it("AND IN A TAB THAT DID NOT SIGN IN, A DIFFERENT WALLET'S KEY OPENS NOTHING AND SAVES NOTHING", async () => {
    /* A reloaded tab asks without an address and gets another wallet's own key, which does not open the saved keys. */
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    const accountId = await startedBy(view, keyring);
    keyring.forgetLocally();
    const savedBefore = JSON.stringify(server.bundle());
    const writesBefore = server.wrote().length;

    const somebodyElse = new WalletAtTheOtherEnd(honestly(SOMEBODY_ELSE_WORDS, SOMEBODY_ELSE_ADDRESS));
    inABrowser(somebodyElse, server.fetchImpl);
    expect(await keyring.resumeSession()).toMatchObject({ id: PERSON });

    const failure = await keyring.openKeysWithWallet(WALLET, somebodyElse, US).catch((e: unknown) => e);
    /* RED WHEN: a wallet whose key does not open the saved keys answers anything: it opens them itself and refuses. */
    expect(failure).toBeInstanceOf(Error);
    expect(somebodyElse.keyringAsks[0]?.signedInAs, 'the tab did not know the address').toBeNull();
    expect(somebodyElse.refused).toEqual(['keys-did-not-open']);
    expect(somebodyElse.released, 'that wallet gave nothing').toHaveLength(0);
    expect(keyring.canOpenCompanies()).toBe(false);
    expect(keyring.seatHeldHere(accountId)).toBeNull();

    /* And starting a company here does not save over what could not be opened: that wallet refuses to found over them. */
    await expect(keyring.startCompanyHeldFromTheStart(SOUTHWIND, WALLET, somebodyElse, US)).rejects.toThrow();
    expect(somebodyElse.refused).toEqual(['keys-did-not-open', 'keys-did-not-open']);
    expect(server.wrote()).toHaveLength(writesBefore);
    expect(server.createdCount()).toBe(1);
    expect(JSON.stringify(server.bundle())).toBe(savedBefore);
  });
});

describe('§5 - WHAT IS REFUSED, AND BEFORE WHAT', () => {
  /* RED WHEN: a person whose saved keys do not open with their wallet's key is let create a company anyway, or their saved keys are written over. */
  it('SAVED KEYS THAT DO NOT OPEN ARE REFUSED BEFORE ANY COMPANY IS CREATED', async () => {
    const theirs = seal(JSON.stringify({ accounts: {} }), 'ab'.repeat(32));
    const server = aServer({ saved: theirs });
    const { view, keyring } = await signedInWith(server);

    /* The wallet is handed them, does not open them, and founds nothing: it refuses on its own screen. */
    const failure = await keyring.startCompanyHeldFromTheStart(NORTHWIND, WALLET, view, US).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(view.refused).toEqual(['keys-did-not-open']);

    expect(journey, 'no company was created').not.toContain('POST /api/accounts');
    expect(server.createdCount()).toBe(0);
    expect(server.wrote(), 'nothing was saved over them').toHaveLength(0);
    expect(server.bundle().keyBundle).toEqual(theirs);
    expect(keyring.companiesBeingCreated()).toEqual([]);
    expect(keyring.canOpenCompanies()).toBe(false);
  });

  /* RED WHEN: a tab that never saw the sign-in saves a person's first keys under a key it could not check, or creates a company before saying so. */
  it("A TAB THAT DID NOT SIGN IN MAY NOT SAVE A PERSON'S FIRST KEYS, AND SAYS SO BEFORE ANY COMPANY IS CREATED", async () => {
    /* With nothing saved a key has nothing to be checked against, so first keys need a key asked for with the signed-in address. */
    const server = aServer();
    const view = new WalletAtTheOtherEnd(honestly(FOUNDER_WORDS, FOUNDER_ADDRESS));
    inABrowser(view, server.fetchImpl);
    const keyring = await theKeyringAndItsJourneys();
    expect(await keyring.resumeSession()).toMatchObject({ id: PERSON });
    expect(keyring.signedInWallet()).toBeNull();

    await expect(keyring.startCompanyHeldFromTheStart(NORTHWIND, WALLET, view, US)).rejects.toThrow(
      /nothing is saved for you here yet, and this tab did not sign you in/
    );

    expect(view.keyringAsks[0]?.signedInAs).toBeNull();
    expect(journey, 'no company was created').not.toContain('POST /api/accounts');
    expect(server.createdCount()).toBe(0);
    expect(server.wrote()).toHaveLength(0);
    expect(keyring.companiesBeingCreated()).toEqual([]);
  });

  /* RED WHEN: a save refused because the person was signed out is tried again, or the company is sent without its keys saved. */
  it('A SAVE REFUSED BECAUSE THE SIGN-IN ENDED IS NOT TRIED AGAIN, AND NOTHING IS SENT', async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server, FOUNDER_WORDS, FOUNDER_ADDRESS, US, () =>
      theSignInEndsOnTheFirstSave(server)
    );

    const failure = await keyring.startCompanyHeldFromTheStart(NORTHWIND, WALLET, view, US).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(keyring.AuthError);
    expect(server.wrote(), 'exactly one save').toHaveLength(1);
    expect(server.reads(), 'nothing was read again').toBe(1);
    expect(server.createdCount(), 'and the company was never sent').toBe(0);
    expect(keyring.isSignedIn()).toBe(false);
  });

  it('A SAVE THAT DID NOT SEE WHAT ANOTHER DEVICE SAVED SINCE IS REFUSED, AND NOTHING IS SENT OR OVERWRITTEN', async () => {
    const server = aServer();
    let theView: WalletAtTheOtherEnd | null = null;
    const { view, keyring } = await signedInWith(server, FOUNDER_WORDS, FOUNDER_ADDRESS, US, (v) => {
      theView = v;
      return anotherDeviceSavesBeforeTheFirstSave(server, () => theView!);
    });

    /* RED WHEN: the save of the keys does not carry the version it read, so it overwrites what another device saved in between. */
    await expect(keyring.startCompanyHeldFromTheStart(NORTHWIND, WALLET, view, US)).rejects.toThrow(
      /changed on another device/
    );

    expect(server.createdCount(), 'the company was never sent').toBe(0);
    const inside = opened(server.bundle().keyBundle, theKeyringKey(FOUNDER_WORDS, view.keyringAsks[0]!));
    expect(Object.keys(inside?.accounts ?? {}), 'what the other device saved is kept').toEqual(['acc_elsewhere']);
  });

  /* RED WHEN: a tab that already holds the person's keys loses them, or writes over what is saved, when the saved keys are replaced by ones it cannot open. */
  it('A TAB ALREADY HOLDING THE KEY, WHOSE SAVED KEYS WERE REPLACED BY ONES IT CANNOT OPEN, REFUSES THEM AND KEEPS WHAT IT HOLDS', async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    const accountId = await startedBy(view, keyring);
    const held = keyring.seatHeldHere(accountId);
    server.savedElsewhere(seal(JSON.stringify({ accounts: {} }), 'ab'.repeat(32)));
    const writes = server.wrote().length;

    /* The wallet opens the saved keys and refuses ones that do not open with its key. */
    const failure = await keyring.openKeysWithWallet(WALLET, view, US).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(view.refused).toContain('keys-did-not-open');
    expect(server.wrote(), 'nothing was saved over them').toHaveLength(writes);
    expect(keyring.seatHeldHere(accountId), 'what this tab holds is kept').toEqual(held);
  });

  /* RED WHEN: a tab accepts saved keys older than what it already read, and so loses the keys of a company it holds. */
  it('THE SAME TAB, WHEN WHAT IS SAVED IS OLDER THAN WHAT IT ALREADY READ, REFUSES IT AND KEEPS THE KEYS IT HOLDS', async () => {
    const server = aServer();
    const { view, keyring } = await signedInWith(server);
    const nothingYet = { ...server.bundle() };
    const accountId = await startedBy(view, keyring);
    const held = keyring.seatHeldHere(accountId);
    /* The server now answers from before the company's keys were saved. */
    server.goesBackTo(nothingYet);

    const asked = view.keyringAsks.length;
    const failure = await keyring.openKeysWithWallet(WALLET, view, US).catch((e: unknown) => e);
    /* RED WHEN: an older copy is handed on to the wallet as the saved keys, or taken in place of what this tab holds. */
    expect(failure).toBeInstanceOf(keyring.SavedKeysWentBack);
    expect(failure).toMatchObject({ message: expect.stringMatching(/older than what this tab already read/) });
    expect(view.keyringAsks).toHaveLength(asked);
    expect(keyring.seatHeldHere(accountId), 'what this tab holds is kept').toEqual(held);
  });
});
