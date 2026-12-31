/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

export declare function watched(
  from: typeof fetch,
  options: { log: (line: string) => void; silentMs?: number; everyMs?: number }
): typeof fetch;
