/** What every field that takes a word or a piece of a wallet tells the browser: keep nothing, correct nothing, translate nothing. */
export const TYPED_SECRET = {
  // A browser's spelling check may send what is typed to a server.
  spellCheck: false,
  autoComplete: 'off',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  translate: 'no'
} as const;
