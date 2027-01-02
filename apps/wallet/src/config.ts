/** The standalone wallet's fixed choices, for its page and its workers alike: nothing here looks for a page as it loads. What it keeps
 * in the browser belongs to an origin, port included, so the port in `vite.config.ts` is one of them. */
import { NETWORK } from 'midnight-identity/network';
import { buildSetting } from 'midnight-identity/profile/origin';
import { endpointsOf, websocketNodeOf } from 'vaults-core/core/networks.js';

export { NETWORK };

import type { InboxHost } from 'midnight-identity/profile/inbox';

/** Where this wallet reaches its network, with the project token it was built with where the network asks for one.
 * The indexer's operator learns each address this wallet asks about, and some it asks about with nobody pressing anything. */
export const NETWORK_ENDPOINTS = endpointsOf(NETWORK, buildSetting);

export const INDEXER_HTTP_URL = NETWORK_ENDPOINTS.indexer;
export const INDEXER_WS_URL = NETWORK_ENDPOINTS.indexerWs;
/** The node a transaction is handed to, over its websocket. */
export const NODE_RPC_URL = websocketNodeOf(NETWORK_ENDPOINTS);
/** The indexer, as a person reads it: the host alone, for the footer and the balance card. */
export const INDEXER_HOST = new URL(INDEXER_HTTP_URL).host;

/** No host answers an inbox ask, so none is named: the card then says there is none rather than that one did not answer. */
export const INBOX_HOST: InboxHost | null = null;

/** Where this wallet serves its proving keys, whole, since Midnight's providers take no bare path; a page or a worker asks. */
export const keysServedHere = (): string => new URL('/keys', globalThis.location.origin).href;

/** What the person sees in the browser's passkey prompt and account picker. */
export const RP_NAME = 'Midnight Identity';
