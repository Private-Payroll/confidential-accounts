/** Renders a screen in a test with what the wallet puts above every screen. */
import type { RenderOptions } from '@testing-library/react';
import { render as renderBare } from '@testing-library/react';
import type { ReactNode } from 'react';
import { KitProvider } from 'vaults-ui';

import { LANGUAGES } from '../languages.js';
import type { KeysReader } from '../screens/build-stamp.js';
import { KeysReaderContext } from '../screens/build-stamp.js';

export * from '@testing-library/react';

/** The keys reader every test screen gets unless a provider inside hands in its own: it reads nothing, so no test reaches the network. */
const readsNothing: KeysReader = () => Promise.resolve({ of: 'unchecked' });

/** Renders with what the wallet puts above every screen: the kit's provider with this wallet's own words, and a
 * keys reader that reads nothing. */
export function render(ui: ReactNode, options?: Omit<RenderOptions, 'queries'>) {
  const Outer = options?.wrapper;
  return renderBare(ui, {
    ...options,
    wrapper: ({ children }: { children: ReactNode }) => (
      <KitProvider languages={LANGUAGES}>
        <KeysReaderContext.Provider value={readsNothing}>
          {Outer === undefined ? children : <Outer>{children}</Outer>}
        </KeysReaderContext.Provider>
      </KitProvider>
    )
  });
}
