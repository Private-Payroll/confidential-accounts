/**
 * The contract runtime version the compiler recorded in a contract's compiled manifest: what Midnight.js reads to
 * tell which ledger the contract's keys are for. A manifest that names none is refused, so nothing is built for it.
 */
export const runtimeVersionOf = (manifest: unknown, whose: string): string => {
  const version =
    typeof manifest === 'object' && manifest !== null
      ? (manifest as { 'runtime-version'?: unknown })['runtime-version']
      : undefined;
  if (typeof version !== 'string' || version === '') {
    throw new Error(
      `this copy of the app names no contract runtime for ${whose}, so nothing can be built for it. Reload the page.`
    );
  }
  return version;
};
