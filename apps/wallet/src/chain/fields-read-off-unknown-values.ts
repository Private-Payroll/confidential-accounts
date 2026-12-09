/** One field of a value of unknown shape, or undefined where the value is not an object. */
export const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined;

/** Whether a value read off a ledger object is a function, so it can be called as the ledger's own method. */
export const isMethod = (value: unknown): value is (this: unknown, ...args: unknown[]) => unknown =>
  typeof value === 'function';
