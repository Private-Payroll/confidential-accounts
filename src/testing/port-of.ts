import type { AddressInfo } from 'node:net';

/** The port a listening server bound. */
export const portOf = (server: { address(): AddressInfo | string | null }): number => {
  const bound = server.address();
  if (bound === null || typeof bound === 'string') throw new Error('the server is not listening on a port');
  return bound.port;
};
