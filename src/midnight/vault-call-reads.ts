/** Whether a value can be called. */
export const isCallable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function';
