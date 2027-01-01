import { describe, expect, it } from 'vitest';

import { askedFor } from './address.js';

const TOKEN = 'ab'.repeat(32);

describe("the page's address", () => {
  it('names a token and a way, in either case', () => {
    expect(askedFor(`?token=${TOKEN}`)).toEqual({ token: TOKEN, way: 'in' });
    expect(askedFor(`?token=${TOKEN.toUpperCase()}&way=back`)).toEqual({ token: TOKEN, way: 'back' });
    expect(askedFor('')).toEqual({ token: null, way: 'in' });
  });

  it('says nothing of who is paid, how much, or which payment it is', () => {
    const link = `?token=${TOKEN}&way=back&to=mn_addr1xyz&recipient=x&amount=5&payment=${TOKEN}`;
    /* RED WHEN: whoever writes a link to this page can set an amount or a receiver in it. */
    expect(askedFor(link)).toEqual({ token: TOKEN, way: 'back' });
  });

  it.each([`?token=0x${TOKEN}`, '?token=night', `?token=${TOKEN}00`, `?token=${TOKEN}&token=${TOKEN}`])(
    'takes no token from %s',
    (search) => {
      expect(askedFor(search).token).toBeNull();
    }
  );

  it('takes any other way as making it private', () => {
    expect(askedFor('?way=BACK').way).toBe('in');
  });
});
