/** Who may make a database scope: the census both scope guards read, the shipped one and the private one. */
export const THE_CHECKS = 'src/db/scopes.ts';
const NOT_PRODUCT = /(\.test-support\.tsx?$|^(packages\/[^/]+\/)?src\/testing\/)/u;
const SCOPE = String.raw`(?:Company|CompanyWrite|Person|Invitation|Reader)ScopeOf`;
const DOOR = String.raw`(?:\.at|\.invitation|readIn|writeIn|asPersonIn|inInvitation|readInvitation|putUserOf|userOf|superAdminScopeOf)\(`;
const FORGES = [
  new RegExp(String.raw`\bas\s+${SCOPE}\b`, 'u'),
  new RegExp(String.raw`<\s*${SCOPE}\s*>\s*[\w(]`, 'u'),
  new RegExp(String.raw`${DOOR}.*\bas\s+(?:any|never|unknown)\b`, 'u'),
  /from\s+'[^']*(?:scopes-through-their-checks|\.test-support)\.js'/u
];
const OPENS_THE_STORE = /from\s+'[^']*\/company-store\.js'/u;

/** Each product file that forges a scope, reaches a test's scopes, or opens the store from outside it, as `file:line`. */
export const scopeMakers = (files: readonly string[], read: (f: string) => string): string[] =>
  files
    .filter((f) => f !== THE_CHECKS && !NOT_PRODUCT.test(f))
    .flatMap((f) =>
      read(f)
        .split('\n')
        .flatMap((line, i) =>
          FORGES.some((p) => p.test(line)) || (!f.startsWith('src/db/') && OPENS_THE_STORE.test(line))
            ? [`${f}:${i + 1}`]
            : []
        )
    );

export const THE_SIGN_IN = 'src/core/wallet-identity.ts';
const MAKES_A_PERSON = /\b(?:personOfWalletKey|makePerson)\(/u;

/** Each product file but the wallet sign-in that asks for a person's scope by a wallet key or a new user row, as `file:line`. */
export const personMakers = (files: readonly string[], read: (f: string) => string): string[] =>
  files
    .filter((f) => f !== THE_SIGN_IN && !f.startsWith('src/db/') && !NOT_PRODUCT.test(f))
    .flatMap((f) =>
      read(f)
        .split('\n')
        .flatMap((line, i) => (MAKES_A_PERSON.test(line) ? [`${f}:${i + 1}`] : []))
    );
