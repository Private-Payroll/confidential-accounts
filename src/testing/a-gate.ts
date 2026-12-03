/** A promise a test holds shut, and the function that opens it: a transaction or a send waits on it until the test lets go. */
export const aGate = (): { readonly shut: Promise<void>; open(): void } => {
  let open = (): void => undefined;
  const shut = new Promise<void>((r) => {
    open = r;
  });
  return { shut, open: () => open() };
};
