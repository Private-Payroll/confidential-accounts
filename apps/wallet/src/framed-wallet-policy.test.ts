// @vitest-environment node
import { fileURLToPath } from 'node:url';

import type { ChannelState, ChannelWindow } from 'midnight-identity/profile/channel';
import { listen } from 'midnight-identity/profile/channel';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { loadConfigFromFile } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { messageFrom } from './testing/a-message.js';

/* Two things stand behind a wallet inside a page, read here together so that neither can go alone: its servers name the
 * pages that may frame it, and the wallet answers its own page alone, which still holds where the header did not arrive. */

const EMBEDDER = 'http://localhost:5173';
const CONVERTER = 'http://localhost:5190';
const STRANGER = 'https://evil.example';

/** The headers both of the wallet's servers send, from the configuration they load. */
async function headersSent(): Promise<Record<string, unknown>[]> {
  const file = fileURLToPath(new URL('../vite.config.ts', import.meta.url));
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, file, undefined, 'silent');
  return [loaded?.config.server?.headers, loaded?.config.preview?.headers].map((headers) => ({ ...headers }));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a framed wallet is framed by its embedder, and hears nobody else', () => {
  it('has its servers name the embedder alone, and ask for a thread of its own', { timeout: 60_000 }, async () => {
    vi.stubEnv('VITE_ALLOW_LOCALHOST_ORIGIN', '1');
    vi.stubEnv('VITE_APP_ORIGIN', EMBEDDER);
    for (const headers of await headersSent()) {
      /* RED WHEN: a stranger's page can load the wallet inside itself. */
      expect(headers['Content-Security-Policy']).toBe(`frame-ancestors ${EMBEDDER}`);
      /* RED WHEN: a busy wallet shares the payroll page's thread because the browser was not asked for one of its own. */
      expect(headers['Origin-Agent-Cluster']).toBe('?1');
    }
  });

  it(
    'has its servers name both apps when the build lists the converter, and nobody else',
    { timeout: 60_000 },
    async () => {
      vi.stubEnv('VITE_ALLOW_LOCALHOST_ORIGIN', '1');
      vi.stubEnv('VITE_APP_ORIGIN', EMBEDDER);
      vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
      for (const headers of await headersSent()) {
        /* RED WHEN: a browser refuses to show the wallet inside the converter's page, or shows it inside another. */
        expect(headers['Content-Security-Policy']).toBe(`frame-ancestors ${EMBEDDER} ${CONVERTER}`);
        expect(headers['X-Frame-Options']).toBeUndefined();
      }
    }
  );

  it('answers its embedder and no parent at any other origin', () => {
    vi.stubEnv('VITE_ALLOW_LOCALHOST_ORIGIN', '1');
    vi.stubEnv('VITE_APP_ORIGIN', EMBEDDER);
    const parent = { postMessage: vi.fn() };
    const handlers: ((e: MessageEvent) => void)[] = [];
    const view = standIn<ChannelWindow>({
      opener: null,
      parent,
      location: { ancestorOrigins: [EMBEDDER] },
      addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => void handlers.push(h),
      removeEventListener: vi.fn()
    });
    const states: ChannelState['of'][] = [];
    listen(
      view,
      () => 0,
      ({ of }) => void states.push(of),
      EMBEDDER
    );
    const request = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'sign-in',
      requester: { name: 'x', rdns: 'x.x' },
      purpose: 'x',
      nonce: 'n',
      expiresAt: 60_000
    };
    const asks = (origin: string): void => {
      for (const heard of handlers) heard(messageFrom(parent, origin, request));
    };
    asks(STRANGER);
    /* RED WHEN: a parent at a stranger's origin is heard. */
    expect(states).toEqual(['waiting']);
    asks(EMBEDDER);
    expect(states).toEqual(['waiting', 'request']);
  });

  it('is framed by nobody when it has no embedder', { timeout: 60_000 }, async () => {
    vi.stubEnv('VITE_APP_ORIGIN', '');
    for (const headers of await headersSent()) {
      /* RED WHEN: a wallet that stands alone can be put inside any page. */
      expect(headers['Content-Security-Policy']).toBe("frame-ancestors 'none'");
      expect(headers['X-Frame-Options']).toBe('DENY');
    }
  });
});
