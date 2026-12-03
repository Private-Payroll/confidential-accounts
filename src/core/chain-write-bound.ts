// How long one chain write may run before it is overdue, shared by the service and the pages that wait on it.

/** The slowest single write recorded through a proof server on stagenet, a company created through the service, in ms. */
export const SLOWEST_RECORDED_WRITE_MS = 34_700;

/** How many times opening an account is attempted; the retry's own defaults, restated so the deadline below reads as arithmetic (a test holds them to the retry). */
export const OPENING_ATTEMPTS = 4;
export const OPENING_WAITS_MS = 5_000 + 10_000 + 15_000;

/**
 * After this long a running write is overdue: every opening attempt at the slowest recorded write, plus the waits between.
 * Warning: it does not stop the write; it only refuses later writes through the same fee payer and marks the health check, so too short is the costlier mistake.
 */
export const WRITE_OVERDUE_AFTER_MS = OPENING_ATTEMPTS * SLOWEST_RECORDED_WRITE_MS + OPENING_WAITS_MS;
