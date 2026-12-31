/** Renders a screen in a test with what the wallet puts above every screen. */
import type { RenderOptions } from '@testing-library/react';
import { configure, getConfig, render as renderBare } from '@testing-library/react';
import type { ReactNode } from 'react';
import { KitProvider } from 'vaults-ui';

import { LANGUAGES } from '../languages.js';
import type { KeysReader } from '../screens/build-stamp.js';
import { KeysReaderContext } from '../screens/build-stamp.js';
import { InASession } from './in-a-session.js';

export * from '@testing-library/react';

/* A failed query prints the page, and the page may hold a wallet's words or a piece: then it says only what it looked for. */
const { getElementError: withThePage } = getConfig();
const HOLDS_A_SECRET = '[data-words], [translate="no"]';
configure({
  getElementError: (message, container) =>
    document.querySelector(HOLDS_A_SECRET) === null
      ? withThePage(message, container)
      : new Error(message ?? 'not found')
});

/** The keys reader every test screen gets unless a provider inside hands in its own: it reads nothing, so no test reaches the network. */
const readsNothing: KeysReader = () => Promise.resolve({ of: 'unchecked' });

/** Renders with what the wallet puts above every screen: the kit's provider with this wallet's own words, a keys reader that
 * reads nothing, and a passkey that is used when asked for, unless the screen brings its own wallet. */
export function render(ui: ReactNode, options?: Omit<RenderOptions, 'queries'>) {
  const Outer = options?.wrapper;
  return renderBare(ui, {
    ...options,
    wrapper: ({ children }: { children: ReactNode }) => (
      <KitProvider languages={LANGUAGES}>
        <KeysReaderContext.Provider value={readsNothing}>
          <InASession>{Outer === undefined ? children : <Outer>{children}</Outer>}</InASession>
        </KeysReaderContext.Provider>
      </KitProvider>
    )
  });
}
