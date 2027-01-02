import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import type { Identity } from '../keys/derivation.js';
import { Purposes } from '../keys/derivation.js';
import { isFields } from './answer-reads.js';

/**
 * Seals an acceptance to a company's inbox key, and opens notices sealed to this wallet's. On the wire every
 * field is lowercase hex, `tag` is empty since `body` holds it, and the key is the bytes of `sha256(shared)`.
 */

/** The reader's field names, and this is the whole of the envelope. */
export const ACCEPTANCE_SCHEMA = 'midnight-identity/join-acceptance/v1';

const KEY_BYTES = 32;
const IV_BYTES = 12;

/** What a company's own reader opens, field by field. It is another program: a field changed here fails no test, it only never opens. */
export interface SealedAcceptance {
  /** Tells an acceptance from a refusal on the same channel. The company's reader does not look at it. */
  readonly schema: typeof ACCEPTANCE_SCHEMA;
  /** Lowercase hex, 32 bytes. */
  readonly ephemeral: string;
  /** Lowercase hex, 12 bytes. */
  readonly iv: string;
  /** Always empty: the tag is inside `body`, where the company's reader expects it. */
  readonly tag: string;
  /** Lowercase hex. AES-GCM ciphertext, the authentication tag inside it. */
  readonly body: string;
}

/** Why sealing or opening for an inbox was refused. The wallet's own storage has failures of its own. */
export type InboxFailure =
  | 'not-an-inbox-key'
  | 'will-not-agree'
  /* Opening an item: each of these says something different about it, so they are never shown as one. */
  | 'not-a-sealed-item'
  | 'will-not-open'
  | 'not-a-notice';

export class InboxError extends Error {
  readonly code: InboxFailure;
  constructor(code: InboxFailure, message: string) {
    super(message);
    this.name = 'InboxError';
    this.code = code;
  }
}

/**
 * Seals one acceptance to one inbox key. It never answers anything unsealed, and it checks the key's shape itself,
 * whoever calls.
 * @throws InboxError
 */
export function sealToInbox(plaintext: string, inboxPublicKey: string): SealedAcceptance {
  if (!/^[0-9a-fA-F]{64}$/u.test(inboxPublicKey)) {
    throw new InboxError(
      'not-an-inbox-key',
      `an inbox key is ${KEY_BYTES} bytes written as ${KEY_BYTES * 2} hex characters, ` +
        `and that one is ${inboxPublicKey.length} characters. Nothing has been sealed.`
    );
  }
  const theirPublic = hexToBytes(inboxPublicKey.toLowerCase());
  const ephemeral = x25519.keygen();
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(ephemeral.secretKey, theirPublic);
  } catch (e) {
    /* 64 hex characters may still be no usable key, and that is said in words a person can act on. */
    throw new InboxError(
      'will-not-agree',
      'that inbox key is the right length and this wallet cannot agree a secret with ' +
        `it: ${e instanceof Error ? e.message : String(e)}. Nothing has been sealed and nothing has been sent.`
    );
  }
  /* The bytes of the digest, never its hex: 64 characters are no AES key. The reader derives it so, with no place for whom
   * it is sealed to: that only this key opens it is all that binds it. */
  const key = sha256(shared);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const body = gcm(key, iv).encrypt(new TextEncoder().encode(plaintext));
  return Object.freeze({
    schema: ACCEPTANCE_SCHEMA,
    ephemeral: bytesToHex(ephemeral.publicKey),
    iv: bytesToHex(iv),
    /* Empty for good: the tag is inside `body`. */
    tag: '',
    body: bytesToHex(body)
  });
}

/* An item in the inbox is a notice and never an ask: the origin of an ask is what the browser saw, and nobody saw
 * who wrote a notice. Acting on one means going to that page. */

/** The one inbox there is for each person. */
export const INBOX_INDEX = 0;

export const INBOX_ASK_SCHEMA = 'midnight-identity/inbox-ask/v1';
export const INBOX_ANSWER_SCHEMA = 'midnight-identity/inbox-answer/v1';
export const NOTICE_SCHEMA = 'midnight-identity/inbox-notice/v1';

/** The kinds of notice. The wallet's screen holds a sentence for each, and a kind without one does not compile. */
export const NOTICE_KINDS = ['invitation', 'proposal', 'seat'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * What a sender says. No field of it was seen by the browser: `where` is an origin and never a link, and `at` is
 * a claim.
 */
export interface Notice {
  readonly schema: typeof NOTICE_SCHEMA;
  readonly kind: NoticeKind;
  /** Claimed: the sender's own clock, in ms. */
  readonly at: number;
  /** CLAIMED. The sender's own words about itself. Rendered as text, never markup. */
  readonly from: { readonly name: string; readonly rdns: string };
  /** CLAIMED. An `https:` origin, whole, checked for shape only. Never linked. */
  readonly where: string;
  /** CLAIMED, optional. One sentence, the sender's words. Text. */
  readonly says?: string;
}

/** One item as the host keeps it: four sealed fields and a name the host chose for it. */
export interface SealedItem {
  /** PLAINTEXT, and the host's own. Never content. */
  readonly id: string;
  /** Lowercase hex, 32 bytes. */
  readonly ephemeral: string;
  /** Lowercase hex, 12 bytes. */
  readonly iv: string;
  /** **The empty string.** The tag is inside `body`. */
  readonly tag: string;
  /** Lowercase hex. AES-GCM ciphertext, the authentication tag inside it. */
  readonly body: string;
}

export interface InboxAsk {
  readonly schema: typeof INBOX_ASK_SCHEMA;
  /**
   * Lowercase hex, 64 characters. One for each person, so the host can tell that everything sent to it is one
   * person's.
   */
  readonly inbox: string;
  /** Opaque to this wallet. Echoed back, never read. */
  readonly after?: string;
}

export interface InboxAnswer {
  readonly schema: typeof INBOX_ANSWER_SCHEMA;
  readonly items: readonly SealedItem[];
  /** Opaque to this wallet. Handed back as `after` next time. */
  readonly cursor?: string;
}

/**
 * How the host is reached, handed in by whoever has one: over HTTPS, asked and never pushing. It is asked without proof
 * of who asks, since a host that wanted one would learn it, and is trusted with nothing but to be there.
 */
export interface InboxHost {
  /** What a person is told the host is. An origin, for the screen's sentence. */
  readonly describes: string;
  items(ask: InboxAsk): Promise<InboxAnswer>;
}

/**
 * The keypair a notice is sealed to, worked out each time. Its public half is lowercase hex like every field of
 * this wire, where a recovery key is base64url.
 */
export interface InboxKeypair {
  /** Published. Lowercase hex, 64 characters. */
  readonly publicKey: string;
  readonly secretKey: Uint8Array;
}

export function inboxKeypair(identity: Identity, index = INBOX_INDEX): InboxKeypair {
  const secretKey = identity.authority(Purposes.Inbox, index);
  return Object.freeze({
    publicKey: bytesToHex(x25519.getPublicKey(secretKey)),
    secretKey
  });
}

/** What a person publishes so a company can write to them. */
export const inboxKeyOf = (identity: Identity, index = INBOX_INDEX): string => inboxKeypair(identity, index).publicKey;

const HEX_32 = /^[0-9a-f]{64}$/u;
const HEX_12 = /^[0-9a-f]{24}$/u;
const HEX_BODY = /^[0-9a-f]{2,}$/u;
const MAX_NOTICE_TEXT = 300;

const isText = (value: unknown, max = MAX_NOTICE_TEXT): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/**
 * Opens one item. It never answers a half-read notice: no sealed item, one that does not open, and one that is no
 * notice are three refusals.
 * @throws InboxError
 */
export function openFromInbox(item: SealedItem, keys: InboxKeypair): Notice {
  /* The type is written out: without it TypeScript no longer knows that nothing runs past a refusal. */
  const shape: (why: string) => never = (why) => {
    throw new InboxError('not-a-sealed-item', `that is not an item this wallet can open: ${why}`);
  };
  if (item === null || typeof item !== 'object') shape('it is not an object at all.');
  if (!HEX_32.test(item.ephemeral)) {
    shape('its `ephemeral` is not 32 bytes written as 64 lowercase hex characters.');
  }
  if (!HEX_12.test(item.iv)) {
    shape('its `iv` is not 12 bytes written as 24 lowercase hex characters.');
  }
  if (!HEX_BODY.test(item.body) || item.body.length % 2 !== 0) {
    shape('its `body` is not an even number of lowercase hex characters.');
  }
  /* Named, because a tag put here is missing from where it belongs, and the item would only be said not to open. */
  if (item.tag !== '') {
    shape(
      'its `tag` is not empty. The authentication tag belongs inside `body` ' +
        '(it is the last sixteen bytes of what AES-GCM returns), and an item that ' +
        'carries it here has it in two places.'
    );
  }

  let plaintext: string;
  try {
    const shared = x25519.getSharedSecret(keys.secretKey, hexToBytes(item.ephemeral));
    const key = sha256(shared);
    plaintext = new TextDecoder().decode(gcm(key, hexToBytes(item.iv)).decrypt(hexToBytes(item.body)));
  } catch (e) {
    throw new InboxError(
      'will-not-open',
      'this wallet cannot open that item. It is sealed to a key this wallet does not ' +
        `hold, or it was altered after it was sealed: ${e instanceof Error ? e.message : String(e)}`
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(plaintext);
  } catch (e) {
    throw new InboxError(
      'not-a-notice',
      `that item opened and what came out is not JSON: ${e instanceof Error ? e.message : String(e)}`
    );
  }
  const wrong: (why: string) => never = (why) => {
    throw new InboxError('not-a-notice', `that item opened and ${why}`);
  };
  if (!isFields(body)) return wrong('what came out is not an object.');
  const said = body;
  if (said.schema !== NOTICE_SCHEMA) {
    wrong(
      `it is not a notice: its \`schema\` is ${JSON.stringify(said.schema)} and this ` +
        `wallet reads ${JSON.stringify(NOTICE_SCHEMA)}.`
    );
  }
  const kind = NOTICE_KINDS.find((k) => k === said.kind);
  if (kind === undefined) {
    return wrong(
      `its \`kind\` is ${JSON.stringify(said.kind)}, which this wallet has no words ` +
        `for. It reads ${NOTICE_KINDS.map((k) => `'${k}'`).join(', ')}.`
    );
  }
  const { at, from, where, says } = said;
  if (typeof at !== 'number' || !Number.isFinite(at)) return wrong('its `at` is not a number of milliseconds.');
  if (!isFields(from) || !isText(from.name) || !isText(from.rdns)) {
    return wrong('its `from` does not carry a `name` and an `rdns` this wallet can show.');
  }
  if (!isText(where)) return wrong('its `where` is not a place written down.');
  if (!isOrigin(where)) {
    wrong(
      `its \`where\` is ${JSON.stringify(where)}, which is not an \`https:\` origin. ` +
        'This wallet shows a place a person can go to and check; a path, a query or a ' +
        'scheme that is not https is not one.'
    );
  }
  if (says !== undefined && !isText(says)) {
    return wrong('its `says` is present and is not one line of text.');
  }
  return Object.freeze({
    schema: NOTICE_SCHEMA,
    kind,
    at,
    from: Object.freeze({ name: from.name, rdns: from.rdns }),
    where,
    ...(isText(says) ? { says } : {})
  });
}

/**
 * An `https:` origin and nothing else. Compared with the text it came from, since the parser drops a path without
 * a word.
 */
function isOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.origin === value;
}

/** One result for each item: one that could not be read is said, never left out. */
export type Opening =
  | { readonly of: 'notice'; readonly id: string; readonly notice: Notice }
  | {
      readonly of: 'unopenable';
      readonly id: string;
      readonly code: InboxFailure;
      readonly why: string;
    };

export function openAll(items: readonly SealedItem[], keys: InboxKeypair): readonly Opening[] {
  return items.map((item) => {
    /* The host chose the name, so it may be missing, and what is shown says so. */
    const id =
      typeof item?.id === 'string' && item.id.length > 0 && item.id.length <= 200
        ? item.id
        : '(the host gave this item no reference)';
    try {
      return { of: 'notice', id, notice: openFromInbox(item, keys) } as const;
    } catch (e) {
      return {
        of: 'unopenable',
        id,
        code: e instanceof InboxError ? e.code : 'not-a-sealed-item',
        why: e instanceof Error ? e.message : String(e)
      } as const;
    }
  });
}
