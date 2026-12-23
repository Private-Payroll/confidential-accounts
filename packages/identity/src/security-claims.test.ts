/** The claims `SECURITY.md` makes about what the code does not do. An absence cannot be shown by calling anything, so each is
 * held by reading the source of the library and of the wallet, comments aside. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/* A line comment counts only where no colon or quote stands before it, so an address inside a string survives. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1');

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
/** `packages/identity/src` -> the repository root. */
const REPO = path.resolve(HERE, '..', '..', '..');
const SELF = 'packages/identity/src/security-claims.test.ts';

/** Both folders, because the keys are derived in one and shown by the other: reading one would leave a claim true of half. */
const ROOTS = [path.join(REPO, 'packages', 'identity', 'src'), path.join(REPO, 'apps', 'wallet')];

/** Every `.ts`/`.tsx` of the product, as [repo-relative path, code without comments]. */
const sources = (): readonly (readonly [string, string])[] => {
  const found: (readonly [string, string])[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      /* Build output and vendored material are not source and are not swept. */
      if (name === 'node_modules' || name === 'dist' || name === 'public') continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/u.test(name)) continue;
      found.push([path.relative(REPO, full), stripComments(readFileSync(full, 'utf8'))]);
    }
  };
  for (const root of ROOTS) walk(root);
  return found;
};

const carrying = (needle: RegExp): readonly string[] =>
  sources()
    .filter(([, code]) => needle.test(code))
    .map(([file]) => file)
    .sort();

describe('no extended public key above the leaf leaves this library', () => {
  /* Role and index are not hardened, so an extended public key with one leaked key below it gives every sibling. A view-only
   * balance or an address export is where somebody would reach for one. */

  it('no source file derives or names an HD node, except the tests that walk one independently', () => {
    /* These walk one on purpose, to check the SDK's derivation, and export nothing. */
    const DELIBERATE = [
      'apps/wallet/src/accounts/subwallets.test.ts',
      'packages/identity/src/keys/derivation.portability.test.ts',
      'packages/identity/src/profile/committee-key.test.ts',
      'apps/wallet/src/accounts/unlock.test.ts',
      SELF
    ].sort();
    const found = carrying(/HDKey/u);
    expect(
      found.filter((f) => !DELIBERATE.includes(f)),
      'a file derives or names an HD node and is not one of the four that do it deliberately'
    ).toEqual([]);
    /* Asked of the disk and not of the sweep: a sweep that reads less would lose a file here and still report none missing. */
    const walked = new Set(sources().map(([file]) => file));
    const inThisCopy = (f: string): boolean => existsSync(path.join(REPO, f));
    expect(
      DELIBERATE.filter((f) => inThisCopy(f) && !found.includes(f)),
      'a file named here is in this copy and no longer walks an HD node'
    ).toEqual([]);
    expect(
      DELIBERATE.filter((f) => inThisCopy(f) && !walked.has(f)),
      'a file named here is in this copy and the sweep did not reach it'
    ).toEqual([]);
  });

  it('the words for an extended key appear in no source file at all', () => {
    expect(carrying(/xpub|xprv|publicExtendedKey|extendedPublicKey|\.neu[t]ered\(/u)).toEqual([SELF]);
  });
});

describe('a passkey authenticates and never carries key material', () => {
  /* If a passkey carried key material, a compromised platform account would lose the person's money and not only their sign-in.
   * It would do so through the WebAuthn PRF extension, so the claim is that nothing calls it. */

  it('there is no PRF call, and no WebAuthn extension is requested or read, anywhere', () => {
    expect(carrying(/(^|[^A-Za-z])prf([^A-Za-z]|$)/iu)).toEqual([SELF]);
    expect(carrying(/getClientExtensionResults|extensions\s*:/u)).toEqual([SELF]);
  });

  it("a registration asks for no attestation, and 'none' is the only value in the code", () => {
    /* RED WHEN: a registration asks for an attestation, so that a passkey is recorded unproven until its first sign-in would no
     * longer follow from how it was registered. */
    const withAttestation = sources().filter(([file, code]) => file !== SELF && /attestation\s*:/u.test(code));
    expect(withAttestation.map(([file]) => file)).toEqual(['packages/identity/src/browser/passkey.ts']);
    expect(withAttestation[0]?.[1]).toContain("attestation: 'none'");
  });
});

describe('the wallet page asks nobody anything when it opens', () => {
  /* The request is the disclosure: it would tell another party when a wallet was opened and from where. This is about the page
   * as it opens; a balance is asked for later, when the person presses the button. */

  it('every URL in the page shell is relative or inline — no third-party origin', () => {
    const html = readFileSync(path.join(REPO, 'apps', 'wallet', 'index.html'), 'utf8');
    const urls = [...html.matchAll(/(?:href|src)\s*=\s*"([^"]*)"/gu)].map((m) => m[1] ?? '');
    expect(urls.length).toBeGreaterThan(2);
    for (const url of urls) {
      /* `data:` is inline — the favicon is an SVG whose `xmlns` is an XML
       * namespace and not an address anything dials. */
      expect(url.startsWith('./') || url.startsWith('/') || url.startsWith('data:')).toBe(true);
    }
  });

  it('the whole application writes no origin of its own but the unresolvable rehearsal one', () => {
    /* The network's own addresses come from its one record. The one address written here cannot be resolved, so that a rehearsal
     * reaches nothing. */
    const offenders = sources()
      .filter(([file]) => !/\.test(?:-support)?\.tsx?$|\.fixtures\.ts$/u.test(file) && file !== SELF)
      .filter(([, code]) => /["'`](?:https?|wss?):\/\//u.test(code))
      .map(([file]) => file)
      .sort();
    /* RED WHEN a wallet file writes an address of its own, a party the network's record does not name. */
    expect(offenders).toEqual(['apps/wallet/src/chain/rehearsal.ts']);
  });

  it('the stylesheet pulls in no remote font or sheet', () => {
    const css = stripComments(readFileSync(path.join(REPO, 'apps', 'wallet', 'src', 'app.css'), 'utf8'));
    expect(css).not.toMatch(/@import\s+(?:url\()?["']?https?:/u);
    expect(css).not.toMatch(/fonts\.googleapis|fonts\.gstatic|@font-face/u);
  });
});

describe('the stripper keeps code and drops commentary', () => {
  /* A stripper that ate a string would make every claim above pass for the wrong reason. */

  it('drops both comment forms and keeps a URL inside a string', () => {
    expect(stripComments('/* prf */\nconst a = 1;')).not.toMatch(/prf/u);
    expect(stripComments('// prf\nconst a = 1;')).not.toMatch(/prf/u);
    expect(stripComments("const u = 'https://example.test/x';")).toContain('https://example.test/x');
    expect(stripComments("const k = 'prf';")).toContain('prf');
  });
});
