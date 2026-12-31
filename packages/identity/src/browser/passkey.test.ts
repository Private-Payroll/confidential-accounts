/** What the browser is asked for a passkey with, and what its refusals are read as. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePasskey } from './passkey.js';

/** As a password manager standing in for the browser answers: a plain object, of none of the browser's classes. */
const assertion = {
  id: 'YQ',
  response: {
    clientDataJSON: new Uint8Array([1]).buffer,
    authenticatorData: new Uint8Array([2]).buffer,
    signature: new Uint8Array([3]).buffer,
    userHandle: null
  }
};

const get = vi.fn();
const asksWith = async (options: Partial<Parameters<typeof usePasskey>[0]>): Promise<unknown> => {
  get.mockResolvedValue(assertion);
  vi.stubGlobal('navigator', { credentials: { get } });
  const answered = await usePasskey({ rpId: 'wallet.example', challenge: 'Yg', ...options });
  /* RED WHEN: a person whose passkeys are in a password manager cannot open their wallet. */
  expect(answered).toMatchObject({ credentialId: 'YQ', signature: new Uint8Array([3]) });
  return get.mock.lastCall?.[0].publicKey.allowCredentials;
};

afterEach(() => {
  get.mockReset();
  vi.unstubAllGlobals();
});

describe('a passkey asked for by name', () => {
  it('is offered with the ways it was saved with', async () => {
    const offered = await asksWith({ allow: ['YQ', 'Yg'], transports: { YQ: ['internal'] } });
    /* RED WHEN: the browser offers a phone where the passkey is on this machine. */
    expect(offered).toMatchObject([{ transports: ['internal'] }, {}]);
    expect(offered).not.toMatchObject([{}, { transports: expect.anything() }]);
  });

  it('is offered every way when one of its own is not known here', async () => {
    /* RED WHEN: a way left out as unknown hides the only one that reaches the passkey. */
    const offered = await asksWith({ allow: ['YQ'], transports: { YQ: ['usb', 'by-a-new-way'] } });
    expect(offered).not.toMatchObject([{ transports: expect.anything() }]);
  });

  it('is any for this site when none is named', async () => {
    expect(await asksWith({ allow: [] })).toBeUndefined();
  });
});

it('a prompt closed by the person is told apart from a fault', async () => {
  vi.stubGlobal('navigator', { credentials: { get } });
  get.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
  await expect(usePasskey({ rpId: 'wallet.example', challenge: 'Yg' })).rejects.toMatchObject({ code: 'cancelled' });
  get.mockRejectedValueOnce(new DOMException('', 'SecurityError'));
  await expect(usePasskey({ rpId: 'wallet.example', challenge: 'Yg' })).rejects.toMatchObject({ code: 'malformed' });
});
