/* The last check before anything leaves this wallet for the page: a message whose serialised form holds a secret of the
 * saved keys opened for the ask, as hex, base64 or base64url, is refused and not sent. */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import type { ActingChannel, PaymentFailure, Refusal } from 'midnight-identity/profile/channel';

import type { Keyring, UnreadParts } from '../../../../packages/web-shared/src/keyring-blob.js';

/** A message this wallet was about to hand the page held a secret, and was not sent. */
export class SecretWouldCross extends Error {
  constructor() {
    super(
      'this wallet was about to hand the page a secret of your saved keys, and did not: nothing was handed over, ' +
        'and the action has stopped. This is a fault in this wallet, not in anything you did.'
    );
    this.name = 'SecretWouldCross';
  }
}

/* Shorter values are not secrets of these kinds (each is 32 bytes) and would match by chance. */
const SHORTEST_BYTES = 16;
const HEX = /^(?:0x)?((?:[0-9a-fA-F]{2})+)$/u;

const watchedHex = new Set<string>();
const watchedBase64 = new Set<string>();

const base64Of = (bytes: Uint8Array): string => {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** Watches one secret, given as bytes or as hex. Nothing shorter than 16 bytes is watched. */
export function watchFor(secret: Uint8Array | string): void {
  let bytes: Uint8Array;
  if (typeof secret === 'string') {
    const m = HEX.exec(secret);
    if (m === null) return;
    bytes = hexToBytes(m[1]!.toLowerCase());
  } else {
    bytes = secret;
  }
  if (bytes.length < SHORTEST_BYTES) return;
  watchedHex.add(bytesToHex(bytes));
  const b64 = base64Of(bytes);
  watchedBase64.add(b64);
  watchedBase64.add(b64.replace(/=+$/u, ''));
  watchedBase64.add(b64.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, ''));
}

// The fields that hold a secret wherever they sit in a saved entry that did not read.
const SECRET_FIELDS = new Set(['signingSecret', 'wrappingSecret', 'blinding', 'salt', 'token']);

const watchSecretFields = (value: unknown, field: string): void => {
  if (typeof value === 'string' && SECRET_FIELDS.has(field)) watchFor(value);
  if (typeof value === 'object' && value !== null)
    for (const [name, inner] of Object.entries(value)) watchSecretFields(inner, name);
};

/** Watches every seat's secrets in saved keys, every invitation token kept there, and every secret field of an entry
 * kept unread. */
export function watchTheSavedKeys(k: Keyring, unread?: UnreadParts): void {
  const seats = [
    ...Object.values(k.accounts),
    ...Object.values(k.pendingSeats ?? {}),
    ...Object.values(k.formerSeats ?? {})
  ];
  for (const seat of seats) {
    for (const v of [
      seat.signingSecret,
      seat.wrappingSecret,
      seat.blinding,
      seat.opening?.blinding,
      seat.opening?.salt
    ]) {
      if (v !== undefined) watchFor(v);
    }
  }
  // An invitation's token opens its sealed offer, with the seat's secret in it: no page is ever handed one.
  for (const kept of [...Object.values(k.seatInvitationsKept ?? {}), ...Object.values(k.roleChangesKept ?? {})]) {
    watchFor(kept.token);
  }
  watchSecretFields(unread?.entries, '');
  watchSecretFields(unread?.fields, '');
}

/** Forgets every watched secret: the ask they were watched for has had its terminal message. */
export function forgetWatched(): void {
  watchedHex.clear();
  watchedBase64.clear();
}

/* Bytes are written out as hex, so a secret handed over as bytes is seen as one handed over as hex. */
const serialised = (message: unknown): string =>
  JSON.stringify(message, (_key, value: unknown) => {
    if (ArrayBuffer.isView(value)) return bytesToHex(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    if (value instanceof ArrayBuffer) return bytesToHex(new Uint8Array(value));
    if (typeof value === 'bigint') return value.toString(16);
    return value;
  }) ?? '';

/** Whether a message holds any watched secret, in any of the spellings above. */
export function carriesASecret(message: unknown): boolean {
  if (watchedHex.size === 0) return false;
  const text = serialised(message);
  const lower = text.toLowerCase();
  for (const h of watchedHex) if (lower.includes(h)) return true;
  for (const b of watchedBase64) if (text.includes(b)) return true;
  return false;
}

/** Throws `SecretWouldCross` when a message holds a watched secret. */
export function refuseIfItCarriesASecret(message: unknown): void {
  if (carriesASecret(message)) throw new SecretWouldCross();
}

const checkedChannels = new WeakSet<ActingChannel>();

/** The channel to the page with every outgoing message checked first: one that holds a watched secret throws
 * `SecretWouldCross` and is not sent. An answer or refusal that went ends the ask, and what was watched is forgotten. */
export function checkedChannel(channel: ActingChannel): ActingChannel {
  if (checkedChannels.has(channel)) return channel;
  const ended = (sent: boolean): boolean => {
    if (sent) forgetWatched();
    return sent;
  };
  function refuse(reason: Refusal): boolean;
  function refuse(reason: 'failed', why: PaymentFailure): boolean;
  function refuse(reason: Refusal | 'failed', why?: PaymentFailure): boolean {
    if (reason !== 'failed') return ended(channel.refuse(reason));
    if (why === undefined) throw new Error('a payment that failed is refused with why it failed.');
    return ended(channel.refuse(reason, why));
  }
  const checked: ActingChannel = {
    answer: (answer) => {
      refuseIfItCarriesASecret(answer);
      return ended(channel.answer(answer));
    },
    refuse,
    progress: (stage) => channel.progress(stage),
    over: () => channel.over(),
    stop: () => channel.stop(),
    /* A step's place is two numbers and carries nothing; it is sent on a timer, where a throw would be heard by nobody. */
    step: (at) => channel.step(at),
    relay: (at, transaction, label) => {
      refuseIfItCarriesASecret({ at, transaction, label });
      return channel.relay(at, transaction, label);
    },
    keep: (at, sealed, ifVersion) => {
      refuseIfItCarriesASecret({ at, sealed, ifVersion });
      return channel.keep(at, sealed, ifVersion);
    },
    call: (at, method, path, body) => {
      refuseIfItCarriesASecret({ at, method, path, body });
      return channel.call(at, method, path, body);
    }
  };
  checkedChannels.add(checked);
  return Object.freeze(checked);
}
