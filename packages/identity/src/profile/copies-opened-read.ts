/** The secrets a release carries opened from the seat's own sealed copies the ask handed in, each read whole. */
import { isFields, isHex64 } from './answer-reads.js';
import { isSealedSecret, MOST_COPIES } from './ask-handed-in.js';

/* The opened copies a read carries, vault to secret: absent when none were asked, null when not of that shape. */
export const copiesReadFrom = (value: unknown): Readonly<Record<string, string>> | null | undefined => {
  if (value === undefined) return undefined;
  if (!isFields(value) || Object.keys(value).length > MOST_COPIES) return null;
  const read: Record<string, string> = {};
  for (const [vault, secret] of Object.entries(value)) {
    if (!isHex64(vault) || !isHex64(secret)) return null;
    read[vault] = secret;
  }
  return Object.freeze(read);
};

/* The opened pay keys a read carries, sealed copy to key: absent when none were asked, null when not of that shape. */
export const payKeysReadFrom = (value: unknown): Readonly<Record<string, string>> | null | undefined => {
  if (value === undefined) return undefined;
  if (!isFields(value) || Object.keys(value).length > MOST_COPIES) return null;
  const read: Record<string, string> = {};
  for (const [sealed, key] of Object.entries(value)) {
    if (!isSealedSecret(sealed) || !isHex64(key)) return null;
    read[sealed] = key;
  }
  return Object.freeze(read);
};
