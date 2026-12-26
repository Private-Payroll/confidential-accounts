/** How large a person's saved keys may grow, and the room a new company must leave in them for every later write. */

/** The most bytes one write of a person's saved keys may be: every write sends them whole, a seat and a key included. */
export const MOST_SAVED_KEYS_BYTES = 1024 * 1024;

/** Kept free for the seats, keys and marks a person is given later, which can wait for no company to be finished. */
export const KEPT_FREE_FOR_OTHER_WRITES = 256 * 1024;

/** The most a company started and not yet built adds, sealed, once its transactions are kept to be sent again. */
export const A_BUILT_CREATION_ADDS = 200 * 1024;

/** Whether saved keys of `sealed` characters still leave that room once every company in them not yet built is built. */
export const leavesRoomInSavedKeys = (sealed: number, notYetBuilt: number): boolean =>
  sealed + notYetBuilt * A_BUILT_CREATION_ADDS + KEPT_FREE_FOR_OTHER_WRITES <= MOST_SAVED_KEYS_BYTES;
