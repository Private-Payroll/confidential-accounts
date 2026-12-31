/** What the wallet's own page says of where it is, read from the page, so only a screen may load it. */
import { relyingPartyIdFor } from 'midnight-identity/profile/origin';

import { EMBEDDER } from './config.js';

/** The name passkeys are made for: the site the wallet and its embedder share, because a passkey made for one host is
 * refused on the other; a standalone wallet's own host. */
export const RP_ID = relyingPartyIdFor(window.location.hostname, EMBEDDER);

export const ORIGIN = window.location.origin;
