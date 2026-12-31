/** A day as this wallet writes it everywhere a person reads one: in full, the way the browser's own language does. */
export const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'long' });
