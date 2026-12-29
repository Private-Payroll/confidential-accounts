/** The field checks that the readers of this browser's records share. */
export const isRealNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export const isNamed = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
export const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
