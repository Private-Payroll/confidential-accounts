/**
 * The scanner's four traps, each as a test, and the real counts of the real files: a DISCLOSES column short by a site
 * says a circuit reveals less than it does.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { contractSources } from 'vaults-contracts/contract-sources';
import { describe, expect, it } from 'vitest';

import { blankNonCode, scanSource, scanSourceFile } from './disclose-scan.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const own = (cs: ReturnType<typeof scanSource>, name: string) =>
  cs.find((c) => c.name === name)?.discloses.filter((d) => d.via.length === 0) ?? [];

describe('TRAP 1 and 2 — comments are stripped BEFORE anything else', () => {
  it('does not count a disclose that is written in prose', () => {
    const src = [
      '/* `disclose(intoVacatedSlot)` is required and is not noise. */',
      'export circuit c(x: Bytes<32>): [] {',
      '  ledgerField = disclose(x);',
      '}'
    ].join('\n');
    expect(own(scanSource(src), 'c')).toHaveLength(1);
  });

  it('does not count a FABRICATED CODE EXAMPLE inside a comment', () => {
    // A fabricated code example in a comment: a raw-text match would report a disclosure the contract does not hold.
    const src = [
      '/**',
      ' *     stateCommitment = disclose(stateCommitmentOf(nextBalance(), x));',
      ' */',
      'export circuit c(): [] { }'
    ].join('\n');
    expect(own(scanSource(src), 'c')).toEqual([]);
  });

  it('blanks comments WITHOUT moving any line number', () => {
    // Every line number is quoted as a `file:line` citation, and nothing downstream re-checks one.
    const src = 'a\n/* two\n   three */\nfour\n';
    const blanked = blankNonCode(src);
    expect(blanked.split('\n')).toHaveLength(src.split('\n').length);
    expect(blanked.split('\n')[3]).toBe('four');
  });
});

describe('TRAP 3 — `constructor` is not the keyword `circuit`', () => {
  it('attributes a constructor disclosure rather than dropping it', () => {
    // Constructors hold real sites, one in the account's and one in the vault's.
    const src = 'constructor(a: Bytes<32>) {\n  account = disclose(a);\n}\n';
    expect(own(scanSource(src), 'constructor')).toHaveLength(1);
  });
});

describe('TRAP 4 — a `contract X { … }` interface block declares BODILESS circuits', () => {
  it('does not invent a circuit from an interface member', () => {
    // The vault's `contract Acct` block. Both member names collide with REAL exported
    // circuits on the account, so a name-keyed index would merge them.
    const src = [
      'contract Acct {',
      '  circuit recordPayment(p: Bytes<32>): Bytes<32>;',
      '  circuit vaultGovernance(p: Bytes<32>): [];',
      '}',
      'export circuit payout(x: Bytes<32>): [] {',
      '  account.recordPayment(disclose(x));',
      '}'
    ].join('\n');
    const cs = scanSource(src);
    expect(cs.map((c) => c.name)).toEqual(['payout']);
    expect(own(cs, 'payout')).toHaveLength(1);
  });

  it('and the bodies AFTER the interface block are still anchored correctly', () => {
    // A brace matcher that treated a bodiless declaration as an opener would
    // mis-anchor every range that follows it.
    const src = [
      'contract Acct {',
      '  circuit recordPayment(p: Bytes<32>): Bytes<32>;',
      '}',
      'export circuit one(): [] { x = disclose(1); }',
      'export circuit two(): [] { y = disclose(2); z = disclose(3); }'
    ].join('\n');
    const cs = scanSource(src);
    expect(own(cs, 'one')).toHaveLength(1);
    expect(own(cs, 'two')).toHaveLength(2);
  });
});

describe('struct literals put braces inside expressions', () => {
  it('counts depth by character, not by line', () => {
    const src = [
      'export circuit c(r: Bytes<32>): [] {',
      '  send(left<A, B>(ZswapCoinPublicKey { bytes: disclose(r) }));',
      '}',
      'export circuit after(): [] { q = disclose(9); }'
    ].join('\n');
    const cs = scanSource(src);
    expect(own(cs, 'c')).toHaveLength(1);
    expect(own(cs, 'after')).toHaveLength(1);
  });

  it('counts FOUR sites on one line, which `grep -c` cannot', () => {
    const src = 'export circuit c(): [] {\n  h(runPayload(disclose(a), disclose(b), disclose(c), disclose(d)));\n}\n';
    expect(own(scanSource(src), 'c')).toHaveLength(4);
  });
});

describe('THE CLOSURE — a helper’s disclosures belong to its callers too', () => {
  it('inherits from a helper, and marks the route', () => {
    const src = [
      'circuit requireSigner(): Bytes<32> {',
      '  assert(signers.checkRoot(disclose(root)), "not a signer");',
      '}',
      'export circuit approve(p: Bytes<32>): [] {',
      '  requireSigner();',
      '  approvals.insert(disclose(p));',
      '}'
    ].join('\n');
    const cs = scanSource(src);
    const approve = cs.find((c) => c.name === 'approve');
    expect(approve?.discloses).toHaveLength(2);
    expect(approve?.discloses.filter((d) => d.via.length > 0).map((d) => d.via)).toEqual([['requireSigner']]);
  });

  it('a circuit that does NOT call the helper inherits nothing', () => {
    const src = [
      'circuit requireSigner(): Bytes<32> { assert(x(disclose(root)), "m"); }',
      'export circuit recordPayment(p: Bytes<32>): [] { movements.insert(disclose(p)); }'
    ].join('\n');
    expect(scanSource(src).find((c) => c.name === 'recordPayment')?.discloses).toHaveLength(1);
  });
});

describe('the real sources', () => {
  it('counts SITES rather than lines, and the counts are the measured ones', () => {
    // Sites, not lines: a comment overcounts and a line holding two sites undercounts.
    const account = scanSourceFile(ROOT, 'contracts/src/ConfidentialAccount.compact');
    const vault = scanSourceFile(ROOT, 'contracts/src/Vault.compact');
    const sites = (cs: typeof account) =>
      cs.reduce((n, c) => n + c.discloses.filter((d) => d.via.length === 0).length, 0);
    // RED WHEN a site is added or removed: check what the site publishes before moving the number.
    expect(sites(account)).toBe(182);
    expect(sites(vault)).toBe(93);
  });

  it('every site is attributed — nothing floats outside a body', () => {
    for (const f of ['contracts/src/ConfidentialAccount.compact', 'contracts/src/Vault.compact']) {
      // Every file the main file imports, read here by its own import lines rather than through the list the
      // scan uses, so a list that drops a module changes one side only.
      const files = [
        f,
        ...[...readFileSync(join(ROOT, f), 'utf8').matchAll(/^import "([^"]+)";/gm)].map(
          (m) => `contracts/src/${m[1]}.compact`
        )
      ];
      expect(files).toEqual(contractSources(ROOT, f));
      const inCode = files.reduce(
        (n: number, g: string) =>
          n + (blankNonCode(readFileSync(join(ROOT, g), 'utf8')).match(/\bdisclose\s*\(/g) ?? []).length,
        0
      );
      const attributed = scanSourceFile(ROOT, f).reduce(
        (n, c) => n + c.discloses.filter((d) => d.via.length === 0).length,
        0
      );
      expect(attributed).toBe(inCode);
    }
  });

  it('`openedSeat` discloses the signer root, and TWENTY-TWO circuits inherit it', () => {
    // A DISCLOSES column for any of those twenty-two that omits it says the circuit
    // reveals nothing when it reveals the root of the signer tree.
    const account = scanSourceFile(ROOT, 'contracts/src/ConfidentialAccount.compact');
    expect(own(account, 'openedSeat')).toHaveLength(1);
    const inheritors = account.filter((c) => c.exported && c.discloses.some((d) => d.via.includes('openedSeat')));
    expect(inheritors.map((c) => c.name).sort()).toEqual([
      'adopt',
      'anchor',
      'approve',
      'cancel',
      'grantHelper',
      'holdRun',
      'liftBrake',
      'propose',
      'proposeCompanyChange',
      'pullBrake',
      'recoverAnchor',
      'releaseHold',
      'removeSignerAndSetThreshold',
      'reseatSigner',
      'revokeGrant',
      'rotateCompanyKeys',
      'sealToSeat',
      'setBrake',
      'setPolicy',
      'setPolicyBar',
      'setThreshold',
      'setVaultThreshold'
    ]);
  });

  it('AGREES WITH THE FILE ABOUT THE LINE AND THE TEXT, not only the count', () => {
    // The line is read off the file with comments and strings blanked, not written as a literal: an off-by-one in the
    // scanner's line or text moves no count, and a comment edited above a circuit is no defect in the scanner.
    const discloseLineIn = (relPath: string, opensWith: string): number => {
      const lines = blankNonCode(readFileSync(join(ROOT, relPath), 'utf8')).split('\n');

      const from = lines.findIndex((l) => l.startsWith(opensWith));
      expect(
        from,
        `no line in ${relPath} starts with \`${opensWith}\` — the circuit this test ` +
          'reads has been renamed, moved behind an export, or deleted'
      ).toBeGreaterThan(-1);

      // The body ends at the first `}` in column 0 after the opener, which is
      // how every circuit in both contracts closes.
      const span = lines.slice(from).findIndex((l, i) => i > 0 && l === '}');
      expect(span, `\`${opensWith}\` in ${relPath} has no closing brace in column 0`).toBeGreaterThan(0);

      const found = lines
        .slice(from, from + span)
        .map((text, i) => ({ line: from + i + 1, text }))
        .filter((e) => e.text.includes('disclose('));

      // Exactly one, so the reading cannot quietly pick the first of several.
      expect(
        found.map((e) => e.line),
        `expected exactly one disclose in \`${opensWith}\` in ${relPath}`
      ).toHaveLength(1);
      return found[0]!.line;
    };

    // The account: `openedSeat`, which every exported circuit that checks its caller inherits the signer root from.
    const ACCOUNT = 'contracts/src/ConfidentialAccount.compact';
    const rsLine = discloseLineIn(ACCOUNT, 'circuit openedSeat(');
    const rs = own(scanSourceFile(ROOT, ACCOUNT), 'openedSeat');
    expect(rs).toHaveLength(1);
    expect(
      rs[0]!.line,
      "the scanner reports a different line for `openedSeat`'s disclose than the file has " +
        'it on. An off-by-one here moves every generated `file:line` citation and nothing else ' +
        'in this repository refuses it — the citation check only asks whether the file is long ' +
        'enough to have the line.'
    ).toBe(rsLine);
    expect(
      rs[0]!.text,
      "the scanner reports the wrong expression for `openedSeat`'s disclose. Dropping or " +
        'adding one character here is the defect this test was written for, and it changes what ' +
        'a published privacy document says a circuit reveals.'
    ).toBe('root');

    // The derived line, read raw, is the disclose itself, so both halves cannot pass on the wrong line.
    expect(readFileSync(join(ROOT, ACCOUNT), 'utf8').split('\n')[rsLine - 1]).toContain('disclose(root)');

    // The vault: its `constructor`, so both declaration keywords are read.
    const VAULT = 'contracts/src/Vault.compact';
    const ctorLine = discloseLineIn(VAULT, 'constructor(');
    const ctor = own(scanSourceFile(ROOT, VAULT), 'constructor');
    expect(ctor).toHaveLength(1);
    expect(
      ctor[0]!.line,
      "the scanner reports a different line for the vault constructor's disclose than the file " + 'has it on.'
    ).toBe(ctorLine);
    expect(ctor[0]!.text, "the scanner reports the wrong expression for the vault constructor's disclose.").toBe('a');
    expect(readFileSync(join(ROOT, VAULT), 'utf8').split('\n')[ctorLine - 1]).toContain('account = disclose(a);');
  });

  it('the vault declares NO bodiless circuit as its own', () => {
    const vault = scanSourceFile(ROOT, 'contracts/src/Vault.compact');
    /* RED WHEN a member of the vault's view of the account, which has no body, is read as the vault's own. */
    for (const member of ['recordPaymentFromVault', 'approveVaultChange', 'recordBatchFromVault', 'vaultGovernance']) {
      expect(vault.map((c) => c.name)).not.toContain(member);
    }
  });
});
