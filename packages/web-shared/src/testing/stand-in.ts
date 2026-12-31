/** A partial value read as the whole type, for tests alone. */
/** `T` with every field optional, a function or a byte string left as it is. */
type Given<T> = T extends
  ((...args: never[]) => unknown) | Uint8Array | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
  ? T
  : T extends object
    ? { [K in keyof T]?: Given<T[K]> }
    : T;

/** A stand-in for `T` giving only what the path under test reads; each field it gives is checked against `T`'s own. */
export const standIn = <T>(given: Given<T>): T =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place a partial stand-in is read as the whole type
  given as T;
