/** A day as this wallet writes it everywhere a person reads one: in full, the way the browser's own language does. */
export const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'long' });
/** A time of day beside it, to the minute. */
export const timeOfDay = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { timeStyle: 'short' });
