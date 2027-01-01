/** What a value read from elsewhere is, asked before a field of it is read. */

/** An object of any sort, an array among them. */
export const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/** An object of named fields, never an array. */
export const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  isObject(value) && !Array.isArray(value);

export const isRealNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Text with something in it to read. */
export const isNamed = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** The moment that a mark `{ at }` was made, or null: one that cannot be read says nothing. */
export const madeAt = (mark: unknown): number | null => (isFields(mark) && isRealNumber(mark.at) ? mark.at : null);
