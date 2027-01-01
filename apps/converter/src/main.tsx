/** Starts the converter's page. */
import './app.css';

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { KitProvider, languagesFrom } from 'vaults-ui';

import { askedFor } from './address.js';
import { App } from './app.js';
import { conversions } from './conversion.js';
import { laceHere, lacePresence } from './wallets/lace-here.js';
import { ourWallet } from './wallets/ours.js';

const LANGUAGES = languagesFrom(import.meta.glob('./locales/*.json', { eager: true, import: 'default' }));

/* The computer's own light or dark, shown before anything is drawn. */
if (window.matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset['theme'] = 'dark';

const walletOrigin = (import.meta.env.VITE_WALLET_ORIGIN ?? '').replace(/\/+$/u, '');
const root = document.getElementById('root');
if (root !== null) {
  const app = createElement(App, {
    conversions: conversions(),
    wallets: { ours: ourWallet(walletOrigin), lace: { presence: lacePresence, load: laceHere } },
    tokens: async () => (await import('./list-tokens.js')).tokens,
    asked: askedFor(window.location.search),
    network: __SHOWN_NETWORK__,
    walletOrigin,
    sourceUrl: __SOURCE_URL__
  });
  createRoot(root).render(createElement(KitProvider, { languages: LANGUAGES }, app));
}
