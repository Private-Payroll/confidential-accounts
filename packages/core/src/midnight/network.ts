/** The networks this build knows by name, how each is reached, and the one a deployment may run on. */
import { NETWORK, type NetworkName, NETWORKS } from 'midnight-identity/network';

import { endpointsOf, isNetworkId, NETWORK_IDS, networkRecord, websocketNodeOf } from '../core/networks.js';

/* The names the platform's address codec encodes; a network this application also reaches has a record beside them. */
export { type NetworkName, NETWORKS } from 'midnight-identity/network';

export const isNetworkName = (s: string): s is NetworkName => NETWORKS.some((name) => name === s);

export interface NetworkEndpoints {
  indexerUrl: string;
  indexerWsUrl: string;
  nodeUrl: string;
  nodeWsUrl: string;
  /** Where to ask for test NIGHT. Absent on networks that have no faucet. */
  faucetUrl?: string;
}

const endpointsFor = (id: string, setting: (name: string) => unknown): NetworkEndpoints => {
  const e = endpointsOf(id, setting);
  return Object.freeze({
    indexerUrl: e.indexer,
    indexerWsUrl: e.indexerWs,
    nodeUrl: e.node,
    nodeWsUrl: websocketNodeOf(e),
    ...(e.faucet === null ? {} : { faucetUrl: e.faucet })
  });
};

/**
 * Every network's endpoints by name; a network whose record has none is absent. Each entry is read when it is asked for,
 * so a project token read by then is carried.
 *
 * @param setting reads a setting by name, for a network that asks for a project token
 */
export const endpointsBy = (setting: (name: string) => unknown): Partial<Record<string, NetworkEndpoints>> =>
  Object.freeze(
    Object.defineProperties(
      {},
      Object.fromEntries(
        NETWORK_IDS.filter((id) => networkRecord(id).endpoints !== null).map((id) => [
          id,
          { enumerable: true, get: () => endpointsFor(id, setting) }
        ])
      )
    )
  );

/** The network the wallet is compiled for. It is a segment of every address, so a deployment on another would write a
 * person's address in a way their wallet does not, and refuse their sign-in. */
export const PAIR_NETWORK: NetworkName = NETWORK;

/**
 * The network a deployment is on.
 *
 * @param raw the name it was given, if any; none is the wallet's own network
 * @param pair the network the wallet is compiled for
 * @throws for a network with no record, or one that is not the wallet's
 */
export function theNetworkNamed(raw: string | undefined, pair: string): NetworkName {
  if (!isNetworkName(pair) || !isNetworkId(pair)) {
    throw new Error(
      `this build is compiled for "${pair}" and there is no record for that network. The ` +
        `networks with records are: ${NETWORK_IDS.join(', ')}. Add the record, or build for a ` +
        'network that has one; nothing here will proceed without knowing whether real money ' +
        'settles where it is pointed.'
    );
  }
  if (raw === undefined || raw.trim() === '') return pair;
  const asked = raw.trim();
  if (!isNetworkId(asked)) {
    throw new Error(
      `MIDNIGHT_NETWORK_ID="${raw}" names no network this application has a record for. The ` +
        `networks it has records for are: ${NETWORK_IDS.join(', ')}. There is no default and no ` +
        'fallback: a name nobody has written a record for is refused rather than guessed at, ' +
        'because a guess is a deployment silently on a network nobody asked for.'
    );
  }
  if (asked !== pair) {
    throw new Error(
      `MIDNIGHT_NETWORK_ID="${raw}" disagrees with the wallet this deployment signs people ` +
        `in with, which is compiled for "${pair}" (midnight-identity/network). A ` +
        'network name is part of every Midnight address, so the two would write the same ' +
        `person's address two different ways and every sign-in would be refused. Set it to ` +
        `"${pair}" or remove the line; changing which network this pair is on means ` +
        'changing it in the wallet.'
    );
  }
  return pair;
}
