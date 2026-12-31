import { describe, expect, it } from 'vitest';

import { hrefOf, parseRoute, wordsHref } from './routes.js';

describe('the route table', () => {
  it('treats an empty hash, # and #/ all as home', () => {
    expect(parseRoute('').name).toBe('home');
    expect(parseRoute('#').name).toBe('home');
    expect(parseRoute('#/').name).toBe('home');
  });

  it('knows every screen the shell links to', () => {
    expect(parseRoute('#/send').name).toBe('send');
    expect(parseRoute('#/secure').name).toBe('secure');
    expect(parseRoute('#/recover').name).toBe('recover');
    expect(parseRoute('#/add-device').name).toBe('add-device');
  });

  it('says which wallet the page of the words is for, and no other page takes more than its name', () => {
    expect(parseRoute(wordsHref('a-wallet_1'))).toMatchObject({ name: 'words', walletId: 'a-wallet_1' });
    expect(parseRoute('#/words')).toMatchObject({ name: 'words', walletId: null, waiting: false });
    expect(parseRoute('#/words/a-wallet/waiting')).toMatchObject({ walletId: 'a-wallet', waiting: true });
    expect(parseRoute('#/words/a/b').name).toBe('not-found');
    expect(parseRoute('#/secure/a').name).toBe('not-found');
  });

  it('ignores a trailing slash', () => {
    expect(parseRoute('#/secure/').name).toBe('secure');
  });

  /* RED WHEN: a person who follows a stale link is shown a wallet as though nothing happened. */
  it('sends anything unknown to not-found, keeping the path for the message', () => {
    const route = parseRoute('#/secrue');
    expect(route.name).toBe('not-found');
    expect(route.path).toBe('/secrue');
  });

  it('round-trips through hrefOf', () => {
    expect(parseRoute(hrefOf('home')).name).toBe('home');
    expect(parseRoute(hrefOf('secure')).name).toBe('secure');
    expect(parseRoute(hrefOf('add-device')).name).toBe('add-device');
  });
});
