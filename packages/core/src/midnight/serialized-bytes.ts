/**
 * The bytes of anything with a `serialize` method: a transaction, a sealed handle or a contract's state. Importing this
 * does not load the ledger.
 */

/**
 * The bytes `value` serializes to, or null when it cannot be serialized to bytes. Each caller writes its own refusal.
 */
export const serializedOf = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'object' || value === null || !('serialize' in value)) return null;
  if (typeof value.serialize !== 'function') return null;
  const bytes: unknown = value.serialize();
  return bytes instanceof Uint8Array ? bytes : null;
};
