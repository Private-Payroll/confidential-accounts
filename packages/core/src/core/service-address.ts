/** The ports the service and the wallet answer on, and the paths a page's own server passes on to it. */

/** The port the service listens on unless its `PORT` setting names another. */
export const SERVICE_PORT = 8787;

/** The port the wallet's pages are served on here. A passkey is bound to its origin, port included, so it never changes. */
export const WALLET_PORT = 5180;

/** Where the service serves the public files a device proves a vault's transactions with. */
export const VAULT_ARTEFACT_PATH = '/artefacts/vault';

/** The paths a page asks its own address for and the service answers. */
export const ANSWERED_BY_THE_SERVICE: readonly string[] = ['/api', VAULT_ARTEFACT_PATH];
