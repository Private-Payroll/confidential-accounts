/** How large a person's saved keys may grow, and the room a new company must leave in them for every later write. */

/** The most bytes one write of a person's saved keys may be: every write sends them whole, a seat and a key included. */
export const MOST_SAVED_KEYS_BYTES = 1024 * 1024;

/**
 * Kept free for the seats, keys and marks a person is given later. Those writes cannot wait until a company is
 * finished.
 */
export const KEPT_FREE_FOR_OTHER_WRITES = 256 * 1024;

/**
 * The most that one company, started but not yet built, will still add, sealed, once its transactions are saved so they
 * can be sent again.
 */
export const A_BUILT_CREATION_ADDS = 200 * 1024;

/**
 * Whether saved keys of `sealed` characters leave that room free even after every unfinished company in them is built.
 */
export const leavesRoomInSavedKeys = (sealed: number, notYetBuilt: number): boolean =>
  sealed + notYetBuilt * A_BUILT_CREATION_ADDS + KEPT_FREE_FOR_OTHER_WRITES <= MOST_SAVED_KEYS_BYTES;
