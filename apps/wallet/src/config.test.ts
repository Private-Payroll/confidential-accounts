// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://identity.pp.localhost:5180/"}
import { LOCALHOST_FLAG } from 'midnight-identity/profile/origin';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Which name the wallet's passkeys are made for, read off the settings it loads on the host it is served from. */

const load = async () => {
  vi.resetModules();
  return { ...(await import('./config.js')), ...(await import('./page-origin.js')) };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the relying party the wallet makes passkeys for', () => {
  it('is the SITE shared with the embedder - never `identity.`, which the application is refused', async () => {
    vi.stubEnv(LOCALHOST_FLAG, '1');
    vi.stubEnv('VITE_APP_ORIGIN', 'http://app.pp.localhost:5173');
    const config = await load();
    /* RED WHEN: a passkey is made for the wallet's own host, which the page that frames it may not use. */
    expect(window.location.hostname).toBe('identity.pp.localhost');
    expect(config.EMBEDDER).toBe('http://app.pp.localhost:5173');
    expect(config.RP_ID).toBe('pp.localhost');
  });

  it('a wallet with no embedder keeps its passkeys on its own host, as it always has', async () => {
    vi.stubEnv(LOCALHOST_FLAG, '1');
    vi.stubEnv('VITE_APP_ORIGIN', '');
    const config = await load();
    expect(config.EMBEDDER).toBeNull();
    expect(config.RP_ID).toBe('identity.pp.localhost');
  });

  it('a production build told to trust an `http` embedder stops at load, before any screen', async () => {
    vi.stubEnv(LOCALHOST_FLAG, '');
    vi.stubEnv('VITE_APP_ORIGIN', 'http://app.pp.localhost:5173');
    await expect(load()).rejects.toThrow(/is not an address it can trust/);
  });
});
