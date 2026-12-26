/** The bytes of a thing that writes itself out: a transaction, a sealed handle or a contract's state. Loads no ledger. */

/** What `value` writes itself out as, or null when it does not write itself out as bytes; each caller says its own refusal. */
export const serializedOf = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'object' || value === null || !('serialize' in value)) return null;
  if (typeof value.serialize !== 'function') return null;
  const bytes: unknown = value.serialize();
  return bytes instanceof Uint8Array ? bytes : null;
};
