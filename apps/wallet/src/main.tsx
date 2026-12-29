/* First: the address format needs a `Buffer`, which a browser lacks. Called, since a bundler drops a bare import. */
import { ensureBuffer } from 'midnight-identity/browser';

ensureBuffer();

/* The fonts ship with the page, so no page view asks another host for one. */
import '@fontsource-variable/jetbrains-mono';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { KitProvider } from 'vaults-ui';
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';

import { App } from './app.js';
import { ErrorBoundary } from './error-boundary.js';
import { LANGUAGES } from './languages.js';
import { SessionProvider } from './session.js';

/* In development alone, the page's errors are posted to the service. It is awaited, so that it watches before the
 * wallet is drawn. */
if (import.meta.env.DEV) await import('vaults-web-shared/error-sink.js');

// Before anything is drawn; the first screen says it is being read, and ends in the wallet or in why not.
openTheStore();

const mount = document.getElementById('app');
if (!mount) throw new Error('index.html has no #app element.');

createRoot(mount).render(
  <StrictMode>
    <KitProvider languages={LANGUAGES}>
      <ErrorBoundary>
        <SessionProvider>
          <App />
        </SessionProvider>
      </ErrorBoundary>
    </KitProvider>
  </StrictMode>
);
