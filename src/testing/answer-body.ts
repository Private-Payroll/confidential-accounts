/** What a service answer's body names at `field`, or undefined when the body is not an object naming it. */
export const bodyField = (body: unknown, field: string): unknown =>
  typeof body === 'object' && body !== null ? Reflect.get(body, field) : undefined;

/** The text a service answer's body names at `field`; throws when it names anything else. */
export const bodyString = (body: unknown, field: string): string => {
  const named = bodyField(body, field);
  if (typeof named !== 'string') throw new Error(`the answer's body names no text at ${field}`);
  return named;
};

/** The list a service answer's body names at `field`; throws when it names anything else. */
export const bodyList = (body: unknown, field: string): unknown[] => {
  const named = bodyField(body, field);
  if (!Array.isArray(named)) throw new Error(`the answer's body names no list at ${field}`);
  return named;
};
