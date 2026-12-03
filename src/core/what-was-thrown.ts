/** How a thrown value is told in an answer or a log: in its own words, whatever was thrown. */

/** The message a thrown value carries, or the value as text when it carries none. */
export const messageOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : String(e);

/** The name a thrown value carries, or `Error` when it carries none. */
export const nameOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'name' in e && typeof e.name === 'string' ? e.name : 'Error';
