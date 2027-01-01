/** An authenticator that signs, answering the browser's prompts in a test, and what a passkey of it proves. */
import { MemoryChallengeStore } from 'midnight-identity';
import { fromBase64Url, toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { vi } from 'vitest';

import type { AskWhy, Proved } from '../session/proved.js';

const HOST = 'localhost';
const utf8 = (text: string) => new TextEncoder().encode(text);
const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

interface Asked {
  readonly publicKey: {
    readonly challenge: Uint8Array;
    readonly rpId: string;
    readonly allowCredentials?: readonly { readonly id: Uint8Array; readonly transports?: readonly string[] }[];
  };
}
interface AskedToMake {
  readonly publicKey: {
    readonly challenge: Uint8Array;
    readonly rp: { readonly id: string };
    readonly user: { readonly id: Uint8Array; readonly name: string };
    readonly excludeCredentials: readonly { readonly id: Uint8Array }[];
  };
}
interface Held {
  readonly sign: (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;
  readonly handle: Uint8Array<ArrayBuffer>;
  readonly spki: Uint8Array<ArrayBuffer>;
  count: number;
}

export interface PasskeyThatAnswers {
  readonly passkey: Passkey;
  /** The browser's prompt for a passkey it has, the newest one answering; make it refuse, or wait, for one that is not used. */
  readonly prompt: ReturnType<typeof vi.fn<(asked: Asked) => Promise<unknown>>>;
  /** The browser's prompt for a new passkey, named `made-1`, `made-2` and on. */
  readonly makes: ReturnType<typeof vi.fn<(asked: AskedToMake) => Promise<unknown>>>;
}

/** What the browser throws when the person closes its prompt. */
export const promptClosed = (): Promise<never> => Promise.reject(new DOMException('', 'NotAllowedError'));

/** A test's readable id as it reads once it has been bytes. */
const asBytesSay = (id: string): string => toBase64Url(fromBase64Url(id));

async function keysOf(given: Uint8Array): Promise<Held> {
  const handle = Uint8Array.from(given);
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  if (!('privateKey' in keys)) throw new Error('no key pair was made');
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey));
  return { sign: (data) => crypto.subtle.sign('Ed25519', keys.privateKey, data), handle, spki, count: 0 };
}

const clientData = (type: string, challenge: Uint8Array) =>
  utf8(JSON.stringify({ type, challenge: toBase64Url(challenge), origin: window.location.origin }));
/** The person was there and was recognised, then how often the key has signed. */
const authenticatorData = async (rpId: string, count: number) =>
  Uint8Array.from([...(await sha256(utf8(rpId))), 0b101, 0, 0, 0, count]);

/** Has the browser answer with one of these. `saysWhose: false` is a security key asked for by name; `syncs`, one a cloud copies. */
export async function aPasskeyThatAnswers(
  credentialId = 'cred-1',
  { saysWhose = true, syncs = false }: { readonly saysWhose?: boolean; readonly syncs?: boolean } = {}
): Promise<PasskeyThatAnswers> {
  const held = new Map<string, Held>([[credentialId, await keysOf(utf8('person'))]]);
  const prompt = vi.fn(async ({ publicKey }: Asked): Promise<unknown> => {
    const allowed = publicKey.allowCredentials?.map(({ id }) => toBase64Url(id));
    const [id, key] = [...held].filter(([known]) => allowed?.includes(asBytesSay(known)) ?? true).at(-1) ?? [];
    if (id === undefined || key === undefined) return promptClosed();
    key.count += 1;
    const clientDataJSON = clientData('webauthn.get', publicKey.challenge);
    const data = await authenticatorData(publicKey.rpId, key.count);
    const signature = await key.sign(Uint8Array.from([...data, ...(await sha256(clientDataJSON))]));
    const userHandle = saysWhose ? key.handle : null;
    return { id, response: { clientDataJSON, authenticatorData: data, signature, userHandle } };
  });
  const makes = vi.fn(async ({ publicKey }: AskedToMake): Promise<unknown> => {
    const id = `made-${held.size}`;
    const key = await keysOf(publicKey.user.id);
    held.set(id, key);
    const data = await authenticatorData(publicKey.rp.id, 0);
    return {
      id,
      response: {
        clientDataJSON: clientData('webauthn.create', publicKey.challenge),
        getAuthenticatorData: () => data,
        getPublicKey: () => key.spki,
        getPublicKeyAlgorithm: () => -8,
        getTransports: () => ['internal']
      }
    };
  });
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: prompt, create: makes } });
  const first = held.get(credentialId);
  const passkey = testPasskey(credentialId, {
    publicKeySpki: first?.spki ?? new Uint8Array(),
    algorithm: -8,
    personHandle: toBase64Url(first?.handle ?? new Uint8Array()),
    syncsToACloud: syncs
  });
  return { passkey, prompt, makes };
}

/** A passkey asked again of a wallet kept here, answered. A test run outside a page is given an address for as long as it asks. */
export async function provedFor<Why extends AskWhy>(
  walletId: string,
  why: Why,
  stillOpen = (): boolean => true
): Promise<Proved<Why>> {
  const inAPage = 'window' in globalThis;
  if (!inAPage) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { hostname: HOST, origin: HOST } }
    });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { referrer: '' } });
  }
  try {
    const { provedAgain } = await import('../session/proved.js');
    const { passkey } = await aPasskeyThatAnswers();
    await walletStore().keepPasskey(walletId, passkey);
    const asked = await provedAgain(new MemoryChallengeStore(), { walletId, stillOpen }, why, (key) => key);
    if (asked === null) throw new Error('the passkey was not used');
    return asked.proved;
  } finally {
    if (!inAPage) for (const name of ['window', 'document']) Reflect.deleteProperty(globalThis, name);
  }
}
