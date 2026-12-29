/** What a test looks for and must find: an absent one ends the test there, by name. */
export function found<T>(what: T | null | undefined, name = 'what the test looks for'): T {
  if (what === null || what === undefined) throw new Error(`${name} is not there`);
  return what;
}

/** The element of that kind a selector names. */
export function theElement<E extends HTMLElement>(selector: string, kind: abstract new () => E): E {
  const element = document.querySelector(selector);
  if (!(element instanceof kind)) throw new Error(`${selector} is not there`);
  return element;
}
