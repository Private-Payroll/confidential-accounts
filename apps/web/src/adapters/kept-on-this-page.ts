/** What the company's page keeps in this browser: it holds no wallet, so its rows are the page's own. */
import { OF_THE_PAGE, type RecordsOfOne } from 'midnight-identity/store';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import { companyKeyReleasedFor } from 'vaults-web-shared/keys-released-here.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import type { TreeKept } from 'vaults-web-shared/tree-kept-here.js';
import { treeKeptHere } from 'vaults-web-shared/tree-kept-in-the-browser.js';

/** The page's rows, in a store opened when one is first asked for, so that it adds nothing to the first download. */
export const keptOnThisPage = (): RecordsOfOne => walletStore().of(OF_THE_PAGE);

/** The record tree of a company as this page keeps it; its headers open with the company key the person's wallet released. */
export const treeKeptOnThisPage = (): TreeKept =>
  treeKeptHere(keptOnThisPage(), (companyId) => {
    const key = companyKeyReleasedFor(companyId);
    return key === null ? null : openerFrom(key);
  });
