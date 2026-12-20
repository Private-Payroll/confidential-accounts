/** The shapes a directory's changes are held to before anything in them is believed, checkable without any key. */
import { HEX64, HEX128 } from '../core/crypto.js';
import { isSealedKey } from './on-chain-seal.js';
import { payKeyLinkInTheField } from './pay-key-epochs.js';
import type { RotateChange } from './seat-directory.js';

export const exactly = (o: object, fields: readonly string[]): boolean => {
  const keys = Object.keys(o).sort();
  return keys.length === fields.length && keys.every((k, i) => k === fields[i]);
};

export { HEX64, HEX128 };
export const HEX_OR_EMPTY = /^(?:[0-9a-f]{2})*$/u;

const ROTATE_FIELDS = [
  'after',
  'epoch',
  'keyCheck',
  'kind',
  'previous',
  'previousPayKey',
  'signatures',
  'waiting',
  'wraps'
];
const HEX24 = /^[0-9a-f]{24}$/u;
const ROTATE_OPTIONAL = ['repairs', 'replaces'];

const sealedShaped = (x: unknown): boolean =>
  typeof x === 'object' &&
  x !== null &&
  exactly(x, ['body', 'iv', 'tag']) &&
  'iv' in x &&
  typeof x.iv === 'string' &&
  HEX24.test(x.iv) &&
  'tag' in x &&
  typeof x.tag === 'string' &&
  HEX_OR_EMPTY.test(x.tag) &&
  'body' in x &&
  typeof x.body === 'string' &&
  x.body.length > 0 &&
  HEX_OR_EMPTY.test(x.body);
const whole = (n: unknown, from: number): boolean => typeof n === 'number' && Number.isSafeInteger(n) && n >= from;

/** Whether a change of key is in its shape: what anyone can check of it without the key, the server included. */
export const rotateShaped = (c: RotateChange): boolean => {
  const keys = Object.keys(c);
  return (
    ROTATE_FIELDS.every((k) => keys.includes(k)) &&
    keys.every((k) => ROTATE_FIELDS.includes(k) || ROTATE_OPTIONAL.includes(k)) &&
    whole(c.epoch, 1) &&
    typeof c.keyCheck === 'string' &&
    HEX64.test(c.keyCheck) &&
    whole(c.after, 0) &&
    Array.isArray(c.wraps) &&
    c.wraps.every(
      (w) =>
        typeof w === 'object' &&
        w !== null &&
        exactly(w, ['sealed', 'seat']) &&
        typeof w.seat === 'string' &&
        HEX64.test(w.seat) &&
        isSealedKey(w.sealed)
    ) &&
    sealedShaped(c.previous) &&
    typeof c.previousPayKey === 'string' &&
    HEX64.test(c.previousPayKey) &&
    payKeyLinkInTheField(c.previousPayKey) &&
    Array.isArray(c.waiting) &&
    c.waiting.every((d) => typeof d === 'string' && HEX64.test(d)) &&
    (c.repairs === undefined || whole(c.repairs, 0)) &&
    (c.replaces === undefined || whole(c.replaces, 0)) &&
    Array.isArray(c.signatures) &&
    c.signatures.length === 1
  );
};
