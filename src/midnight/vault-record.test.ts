/** What is written down when a vault is created: no overwrite of a same-named vault, an unreadable registry refused,
 * no vault address in any report (searched by every window of it), and no two vaults' signers filed under one id. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  addVault,
  assertVaultName,
  describeVaultForReport,
  emptyVaultRegistry,
  mintedSignerIds,
  namesRecordedFor,
  parseVaultRegistry,
  theVault,
  theVaultNameMeant,
  updateVault,
  vaultAuthorityFile,
  type VaultEntry,
  vaultPoolSignersFile,
  type VaultRegistry,
  vaultRegistryFile,
  vaultRegistryForDisk,
  whenThisNameWasTaken
} from 'vaults-core/midnight/vault-record.js';
import { productFiles, productRoots } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

const ADDRESS = '7c'.repeat(32);
const ACCOUNT = '3d'.repeat(32);

const entry = (name: string, over: Partial<VaultEntry> = {}): VaultEntry => ({
  name,
  purpose: 'the UK payroll pot',
  contractAddress: ADDRESS,
  accountAddress: ACCOUNT,
  deployedAt: '2026-08-29T10:00:00.000Z',
  circuits: ['deposit', 'payout', 'retire', 'splitNote'],
  maintenanceAuthority: {
    kind: 'single-key',
    committeeSize: 1,
    threshold: 1,
    fixedBy: 'the authority that replaces it'
  },
  adopted: false,
  deployTx: null,
  ...over
});

describe('a vault is named, not addressed', () => {
  it('takes a slug a person chose', () => {
    for (const n of ['payroll-uk', 'contractors', 'alice', 'a1', 'x-9-z']) {
      expect(assertVaultName(n)).toBe(n);
    }
  });

  it('refuses anything that could escape a directory or shadow another entry', () => {
    // The name becomes a FILENAME and a record key, which is why the rule is
    // this narrow. `..` and `.` cannot be spelled under it, deliberately.
    for (const n of ['..', '.', 'a/b', 'a b', 'A', '', 'a', 'a--b', '-a', 'a-', 'a.b', 'a_b']) {
      expect(() => assertVaultName(n)).toThrow(/not a usable vault name/);
    }
  });

  it('says why it is a name rather than an address, in the refusal itself', () => {
    // A refusal that does not carry its reason gets "fixed" by widening the rule.
    expect(() => assertVaultName('..')).toThrow(/must never reach a screen/);
  });

  it('files the authority choice under the NAME, so no address is ever a filename', () => {
    const path = vaultAuthorityFile('/repo/.midnight', 'payroll-uk');
    expect(path).toBe('/repo/.midnight/vault-authority-payroll-uk.json');
    expect(path).not.toContain(ADDRESS);
    // And the account's own file is untouched by any of this: it is one file
    // and it stays one file.
    expect(path).not.toContain('maintenance-authority.json');
  });

  it("keeps the set per network, exactly as the account's record is", () => {
    expect(vaultRegistryFile('/repo/.midnight', 'stagenet')).toBe('/repo/.midnight/stagenet-vaults.json');
    expect(vaultRegistryFile('/repo/.midnight', 'preview')).toBe('/repo/.midnight/preview-vaults.json');
  });

  it('refuses a name that would build a path outside the state directory', () => {
    expect(() => vaultAuthorityFile('/repo/.midnight', '../../etc/passwd')).toThrow();
  });
});

describe('two vaults for the same purpose are two vaults', () => {
  it('adds a vault to an empty registry', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    expect(Object.keys(r.vaults)).toEqual(['payroll-uk']);
    expect(r.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('keeps every other vault when one is added', () => {
    let r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    r = addVault(r, entry('contractors', { contractAddress: '11'.repeat(32) }));
    r = addVault(r, entry('alice', { contractAddress: '22'.repeat(32) }));
    expect(Object.keys(r.vaults).sort()).toEqual(['alice', 'contractors', 'payroll-uk']);
    // The one operation that must not lose anything: adding.
    expect(r.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('REFUSES to write a second vault of the same name over the first', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    const second = entry('payroll-uk', { contractAddress: '99'.repeat(32) });
    expect(() => addVault(r, second)).toThrow(/LOSE THE FIRST VAULT'S ADDRESS/);
    // And the registry it refused is unchanged — no half-add.
    expect(r.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('the refusal says what to do, because a bare refusal gets worked around', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    const failure = (() => {
      try {
        addVault(r, entry('payroll-uk'));
        return null;
      } catch (e) {
        return messageOf(e);
      }
    })();
    expect(failure).not.toBeNull();
    expect(failure).toMatch(/give this one its own name/);
    expect(failure).toMatch(/move its entry aside deliberately/);
  });

  it('does not mutate the registry it was given', () => {
    const before = emptyVaultRegistry('stagenet');
    const after = addVault(before, entry('payroll-uk'));
    expect(Object.keys(before.vaults)).toEqual([]);
    expect(Object.keys(after.vaults)).toEqual(['payroll-uk']);
  });
});

describe('creating a vault and advancing its record are different acts', () => {
  it('adds what the read-back learned, without moving the vault', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    const withTx = { ...r.vaults['payroll-uk']!, deployTx: { paidFees: '42', blockHeight: 9 } };
    const after = updateVault(r, withTx);
    expect(after.vaults['payroll-uk']!.deployTx).toEqual({ paidFees: '42', blockHeight: 9 });
    expect(after.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('refuses to update a vault that was never created', () => {
    expect(() => updateVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'))).toThrow(
      /there is no vault called "payroll-uk"/
    );
  });

  it('REFUSES to move the recorded address, which is the one thing an update may not do', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    const moved = { ...r.vaults['payroll-uk']!, contractAddress: '99'.repeat(32) };
    expect(() => updateVault(r, moved)).toThrow(/refusing to change the recorded address/);
    expect(r.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('is what the deploy uses second — adding twice would refuse and lose the measurement', () => {
    // The order the script depends on, pinned: addVault the moment the address
    // exists, updateVault for the read-back that is allowed to fail.
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    expect(() => addVault(r, entry('payroll-uk'))).toThrow();
    expect(() => updateVault(r, entry('payroll-uk'))).not.toThrow();
  });
});

describe('an unreadable registry is not an empty one', () => {
  it('parses a real registry', () => {
    const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));
    const round = parseVaultRegistry(JSON.parse(JSON.stringify(r)), 'stagenet');
    expect(round.vaults['payroll-uk']!.contractAddress).toBe(ADDRESS);
  });

  it('refuses anything that is not a registry rather than answering with none', () => {
    for (const bad of [null, undefined, 42, 'a string', {}, { vaults: null }]) {
      expect(() => parseVaultRegistry(bad, 'stagenet')).toThrow(/not an empty registry/);
    }
  });

  it('refuses a registry from another network', () => {
    const r = addVault(emptyVaultRegistry('preview'), entry('payroll-uk'));
    expect(() => parseVaultRegistry(r, 'stagenet')).toThrow(/meaningless on another chain/);
  });
});

describe('no vault address reaches a screen', () => {
  const lines = describeVaultForReport(entry('payroll-uk'));
  const rendered = lines.join('\n');

  it('names the vault by the name a person chose', () => {
    expect(rendered).toContain('payroll-uk');
    expect(rendered).toContain('the UK payroll pot');
  });

  it('carries no part of the address long enough to be worth having', () => {
    expect(rendered).not.toContain(ADDRESS);
    /* Every window of eight characters: a truncated address is still an address somebody can paste into a wallet. */
    for (let i = 0; i + 8 <= ADDRESS.length; i += 1) {
      expect(rendered).not.toContain(ADDRESS.slice(i, i + 8));
    }
    // The account it is married to is not shown either: it is an address.
    expect(rendered).not.toContain(ACCOUNT.slice(0, 8));
  });

  it('says WHY the address is absent, where a reader will ask', () => {
    // Without this a later reader takes the omission for an oversight and fixes it.
    expect(rendered).toMatch(/NEVER WILL BE/);
    expect(rendered).toMatch(/nobody can spend/);
    expect(rendered).toMatch(/deposit CALL/);
  });

  it('reports the authority as a SHAPE and never as key material', () => {
    expect(rendered).toContain('single-key — committee of 1, threshold 1');
    expect(rendered).toContain('TEMPORARY');
    expect(rendered).not.toMatch(/signingKey|schnorr/);
  });

  it('says adoption is not yet done rather than leaving it blank', () => {
    expect(rendered).toMatch(/not yet — adopt is a governed round/);
    expect(describeVaultForReport(entry('x', { adopted: true })).join('\n')).toMatch(/adopted by the account yes/);
  });
});

/* A signer id reused across two vaults silently replaces the first vault's key with the second's, and the pool is the
 * only record of a note's nonce, colour and value: these stop the mint that overwrote the key to a funded vault. */
describe("the ids a vault's test signers are filed under", () => {
  it('carries the vault name, so two vaults cannot be filed under one id', () => {
    expect(mintedSignerIds('payroll-uk', 3, [])).toEqual([
      'payroll-uk-signer-1',
      'payroll-uk-signer-2',
      'payroll-uk-signer-3'
    ]);
    const a = mintedSignerIds('payroll-uk', 3, []);
    const b = mintedSignerIds('contractors', 3, []);
    // The property, stated as the failure it prevents rather than as a format.
    expect(a.filter((id) => b.includes(id))).toEqual([]);
  });

  it('REFUSES an id whose secret already exists, rather than writing over it', () => {
    // Pinned on which id collides, not the phrasing: the person must know which signer of which vault they would overwrite.
    expect(() => mintedSignerIds('payroll-uk', 2, ['payroll-uk-signer-1'])).toThrow(/payroll-uk-signer-1/);
  });

  it('refuses on the FIRST collision and returns nothing, so a partial set is never written', () => {
    // The second id collides; returning the first would leave half a signer set behind a refusal saying nothing was written.
    expect(() => mintedSignerIds('payroll-uk', 3, ['payroll-uk-signer-2'])).toThrow();
  });

  it('says what the key holds in the refusal, because the reason is not guessable from the symptom', () => {
    // A person reading "already exists" alone concludes the file is stale and
    // deletes it. What they are actually holding is the only key to a vault.
    expect(() => mintedSignerIds('payroll-uk', 1, ['payroll-uk-signer-1'])).toThrow(/cannot be inverted to recover/);
    expect(() => mintedSignerIds('payroll-uk', 1, ['payroll-uk-signer-1'])).toThrow(/only record of a note's nonce/);
    expect(() => mintedSignerIds('payroll-uk', 1, ['payroll-uk-signer-1'])).toThrow(/RE-SEAL/);
  });

  it("does not treat another vault's ids as taken", () => {
    // Scoped so the refusal is rare: refusing every second vault would send a person to edit the key file by hand.
    expect(mintedSignerIds('contractors', 2, ['payroll-uk-signer-1', 'payroll-uk-signer-2'])).toEqual([
      'contractors-signer-1',
      'contractors-signer-2'
    ]);
  });

  it('applies the vault name rule, so a name cannot become a filename it should not', () => {
    expect(() => mintedSignerIds('../escape', 1, [])).toThrow(/not a usable vault name/);
    expect(() => mintedSignerIds('NEWROUND.Repository:x', 1, [])).toThrow(/not a usable vault name/);
  });

  it('refuses a signer count below one, because sealPool refuses a pool wrapped to nobody', () => {
    expect(() => mintedSignerIds('payroll-uk', 0, [])).toThrow(/V-91/);
    expect(() => mintedSignerIds('payroll-uk', -1, [])).toThrow(/V-91/);
    // Counts that are not whole numbers: `count < 1` alone would leave the integer half of the guard free to delete.
    expect(() => mintedSignerIds('payroll-uk', 2.5, [])).toThrow(/V-91/);
    expect(() => mintedSignerIds('payroll-uk', Number.NaN, [])).toThrow(/V-91/);
  });

  it('files the public halves under the vault name, by the same rule', () => {
    expect(vaultPoolSignersFile('.midnight', 'payroll-uk')).toBe('.midnight/vault-pool-signers-payroll-uk.json');
    expect(() => vaultPoolSignersFile('.midnight', '../escape')).toThrow(/not a usable vault name/);
  });
});

/* A retired vault, and the one lookup that refuses it for every door. */

describe('a vault recorded as disposed of is refused where every path passes', () => {
  const registry = (over: Partial<VaultRegistry> = {}): VaultRegistry => ({
    network: 'stagenet',
    savedAt: '2026-09-09T02:19:20.731Z',
    current: 'live-one',
    vaults: {
      'live-one': entry('live-one'),
      'dead-one': entry('dead-one', {
        disposed: true,
        disposed_why: 'emptied and closed when the company moved to a new authority'
      })
    },
    ...over
  });

  /* The sentinel is not '': an empty string satisfies every negative assertion written against it. */
  const NOTHING_THREW = 'NOTHING WAS THROWN AT ALL';
  const refusalFor = (name: string, r: VaultRegistry = registry()): string => {
    try {
      theVault(r, name);
      return NOTHING_THREW;
    } catch (e) {
      return messageOf(e);
    }
  };

  it('REFUSES a vault the record marks as disposed of', () => {
    expect(
      refusalFor('dead-one'),
      'RED WHEN: theVault stops refusing on the disposed flag -- a retired vault still exists ' +
        'on chain and still accepts a deposit, and nothing downstream can give that money back'
    ).toMatch(/DISPOSED OF/);
  });

  it('carries the record\x27s OWN reason to the screen rather than a reason of its own', () => {
    /* A vault can be retired for a reason that is not a shape, so the sentence saying why comes from the record. */
    expect(
      refusalFor('dead-one'),
      'RED WHEN: the refusal stops printing disposed_why and goes back to asserting one ' +
        'particular reason, which is then false for every vault retired for another'
    ).toMatch(/emptied and closed when the company moved to a new authority/);
    /* RED WHEN: a recorded reason that already ends in a full stop is printed with a second one. */
    const ends = registry();
    ends.vaults['dead-one']!.disposed_why = 'superseded by the new one.';
    expect(refusalFor('dead-one', ends)).toContain('superseded by the new one.\n');
    expect(refusalFor('dead-one', ends)).not.toContain('..');
    /* RED WHEN: a vault retired with no reason recorded gives a sentence that runs into the next one. */
    const noReason = registry();
    delete (noReason.vaults['dead-one'] as { disposed_why?: string }).disposed_why;
    expect(refusalFor('dead-one', noReason)).toContain('DISPOSED OF, so no door works ' + 'against it.\n');
  });

  it('names the live vault, which is the only thing the reader can act on', () => {
    expect(
      refusalFor('dead-one'),
      'RED WHEN: the refusal stops naming the live vault, leaving a reader who is refused ' +
        'with nothing they can act on'
    ).toMatch(/The live vault is "live-one"/);
  });

  it('still says something actionable when no vault is recorded as live', () => {
    const r = registry();
    delete (r as { current?: string }).current;
    expect(
      refusalFor('dead-one', r),
      'RED WHEN: the remedy depends on a live vault being recorded, so a record without one ' +
        'refuses with no remedy at all'
    ).toMatch(/Name it/);
  });

  it('does NOT refuse the live vault, and does not refuse a record that says nothing', () => {
    /* Records written before the flag existed carry none: refusing those would refuse every vault not yet rewritten. */
    expect(
      () => theVault(registry(), 'live-one'),
      'RED WHEN: the live vault, whose record says disposed is false, is refused anyway, which ' + 'stops the product'
    ).not.toThrow();
    /* Two shapes: a record saying `disposed: false` and one written before the field existed; `entry()` sets no flag, so the
     * first is written here. */
    const both = registry();
    both.vaults['says-false'] = entry('says-false', { disposed: false });
    both.vaults['says-nothing'] = entry('says-nothing');
    expect(
      () => theVault(both, 'says-false'),
      'RED WHEN: the flag is read as "present means disposed", so a record that says false out ' +
        'loud refuses the vault it was written to allow'
    ).not.toThrow();
    expect(
      () => theVault(both, 'says-nothing'),
      'RED WHEN: an absent flag is treated as disposed, which refuses every vault on every ' +
        'machine whose record was written before the field existed'
    ).not.toThrow();
  });

  it('refuses a name that is not in the record, and lists the ones that are', () => {
    const why = refusalFor('no-such-vault');
    expect(
      why,
      'RED WHEN: an unknown name resolves to undefined and is handed back as a vault, so a ' +
        'door reaches for an address that is not there'
    ).toMatch(/no vault called "no-such-vault"/);
    expect(
      why,
      'RED WHEN: it stops listing the names that do exist, so a misspelling and an ' +
        'undeployed vault read as the same refusal'
    ).toMatch(/live-one/);
  });

  it('refuses a name that is not a usable vault name before looking anything up', () => {
    /* The record's keys are not checked when it is parsed and the file is edited by hand: a key that is not a vault name
     * would reach a caller building a filename from it, and only this refuses it. */
    for (const bad of ['../../etc/passwd', 'Payroll UK', '', '-leading', 'trailing-']) {
      expect(
        () => theVault(registry(), bad),
        `RED WHEN: theVault stops validating the name, and "${bad}" reaches a door that joins ` + 'it into a path'
      ).toThrow(/not a usable vault name/);
    }
  });

  it('REFUSES a record it cannot read on the question of disposal', () => {
    /* Nothing writes the disposal flag: it is typed by hand, and a bare `!== true` would read every slip as alive. */
    const quoted = registry();
    Object.assign(quoted.vaults['dead-one']!, { disposed: 'true' });
    expect(
      refusalFor('dead-one', quoted),
      'RED WHEN: a quoted "true" is read as not-disposed, so a vault somebody marked dead is ' +
        'handed to every door and a deposit into it succeeds'
    ).toMatch(/not true or false/);

    const orphanReason = registry();
    delete (orphanReason.vaults['dead-one'] as { disposed?: boolean }).disposed;
    expect(
      refusalFor('dead-one', orphanReason),
      'RED WHEN: a record carrying a written reason for being dead, with the flag itself ' +
        'forgotten, is treated as alive -- which is the likeliest way of all to write it, ' +
        'because the reason is the part a person wants to write down'
    ).toMatch(/does NOT carry "disposed": true/);
  });

  it('never offers a live vault that is itself refused', () => {
    /* RED WHEN: the remedy names whatever the record points at, without asking whether this function would refuse that vault. */
    const pointsAtTheDead = registry();
    pointsAtTheDead.current = 'dead-one';
    const why = refusalFor('dead-one', pointsAtTheDead);
    expect(why).toMatch(/DISPOSED OF/);
    expect(why).not.toMatch(/The live vault is/);
    expect(why).toMatch(/Name it/);
  });

  it('says so plainly when the record holds no vaults at all', () => {
    /* RED WHEN: a machine with no vaults is refused with an empty list ("The vaults it does have are: ."). */
    const none: VaultRegistry = { network: 'stagenet', savedAt: '', vaults: {} };
    expect(refusalFor('anything', none)).toMatch(/none at all on this network/);
    expect(refusalFor('anything', none)).not.toMatch(/does have are: \./);
  });

  it('refuses the disposed vault BEFORE handing back anything, not alongside a warning', () => {
    /* RED WHEN: the refusal becomes a warning and the entry, with its address, is returned anyway. */
    let got: unknown;
    try {
      got = theVault(registry(), 'dead-one');
    } catch {
      got = 'refused';
    }
    expect(got).toBe('refused');
  });

  it('lets a READ-ONLY POST-MORTEM through, and only when the caller passes one', () => {
    /* A retired vault's money is still on chain, so it must stay readable. RED WHEN: the allowance stops working. */
    expect(() => theVault(registry(), 'dead-one', { aReadOnlyPostMortem: true })).not.toThrow();
    expect(
      () => theVault(registry(), 'dead-one', { aReadOnlyPostMortem: false }),
      'RED WHEN: the allowance is treated as present-means-allowed, so a caller passing an ' +
        'explicit false is let through'
    ).toThrow(/DISPOSED OF/);
    expect(
      () => theVault(registry(), 'dead-one', {}),
      'RED WHEN: an empty allowances object opens the door, which is what a caller writes ' +
        'when they are threading options through and have not thought about this one'
    ).toThrow(/DISPOSED OF/);
  });
});

describe('which vault somebody meant when they pressed return', () => {
  /* `current` is not the first key on purpose: with the live vault listed first, reading `current` and taking the first
   * key are one value, and a change ignoring `current` would stay green. */
  const r: VaultRegistry = {
    network: 'stagenet',
    savedAt: '',
    current: 'live-one',
    vaults: { 'listed-first': entry('listed-first'), 'live-one': entry('live-one') }
  };

  it('answers with the live vault for a blank answer', () => {
    expect(
      theVaultNameMeant(r, ''),
      'RED WHEN: `current` stops being read and a blank answer refuses again, which is the ' +
        'state this was found in: the record said which vault was live and nothing read it'
    ).toBe('live-one');
    expect(theVaultNameMeant(r, '   ')).toBe('live-one');
  });

  it('answers with what was typed when something was typed', () => {
    expect(
      theVaultNameMeant(r, ' listed-first '),
      'RED WHEN: the default overrides a name the person actually typed, which would send a ' +
        'run at a vault nobody asked for'
    ).toBe('listed-first');
  });

  it('REFUSES rather than picking one when nothing is recorded as live', () => {
    const noneLive: VaultRegistry = { ...r };
    delete (noneLive as { current?: string }).current;
    expect(
      () => theVaultNameMeant(noneLive, ''),
      'RED WHEN: a blank answer with no live vault recorded falls back to the first key of the ' +
        'vaults object, which is how a door ends up working against whichever vault a JSON ' +
        'object happened to list first'
    ).toThrow(/will not pick one for you/);
    expect(
      () => theVaultNameMeant(noneLive, ''),
      'RED WHEN: the refusal stops listing the vaults this machine knows, leaving somebody who ' +
        'is refused with nothing they can act on'
    ).toThrow(/The vaults it knows are: listed-first, live-one/);
  });

  it('says so plainly when there are no vaults at all', () => {
    /* RED WHEN: a machine with no vaults is refused with an empty list ("The vaults it knows are: ."). */
    expect(() => theVaultNameMeant({ network: 'stagenet', savedAt: '', vaults: {} }, '')).toThrow(
      /none at all on this network/
    );
  });
});

describe('the record is written back the way the file spells it', () => {
  /* A writer handing the parsed shape to JSON.stringify would write `current` and lose `_current`: the next read finds no
   * live vault, and every refusal of a retired vault loses the vault to use instead. */
  const onDisk = {
    _current: 'payroll-uk',
    _why: 'the note beside it, which is also deleted by a careless write',
    network: 'stagenet',
    savedAt: '2026-09-09T02:19:20.731Z',
    vaults: { 'payroll-uk': entry('payroll-uk') }
  };

  it('survives a full read-modify-write round trip with its keys intact', () => {
    const parsed = parseVaultRegistry(JSON.parse(JSON.stringify(onDisk)), 'stagenet');
    const written = JSON.parse(JSON.stringify(vaultRegistryForDisk(addVault(parsed, entry('payroll-de')))));
    expect(
      written._current,
      'RED WHEN: a deploy writes the record back without `_current`, and the live vault the ' +
        'whole default rests on is gone one deploy after it was written down'
    ).toBe('payroll-uk');
    expect(
      written._why,
      'RED WHEN: the note explaining why a live vault is recorded is deleted by the next write'
    ).toBe(onDisk._why);
    expect(
      written.current,
      'RED WHEN: the parsed spelling is written alongside the file\x27s own, so the record ' +
        'carries two keys for one fact and a later reader picks the wrong one'
    ).toBeUndefined();
    expect(Object.keys(written.vaults).sort()).toEqual(['payroll-de', 'payroll-uk']);
    /* And the loop closes: what was written reads back the same. */
    expect(parseVaultRegistry(written, 'stagenet').current).toBe('payroll-uk');
  });

  it('writes no _current or _why when the record carries neither', () => {
    const written = vaultRegistryForDisk(emptyVaultRegistry('stagenet'));
    expect(
      Object.keys(written),
      'RED WHEN: an absent live vault is written as `_current: undefined`, which JSON drops ' +
        'silently in one place and keeps in another'
    ).toEqual(['network', 'savedAt', 'vaults']);
  });
});

describe('asking whether a vault name is already taken', () => {
  const r = addVault(emptyVaultRegistry('stagenet'), entry('payroll-uk'));

  it('answers with when the existing vault was deployed, and with no address', () => {
    const taken = whenThisNameWasTaken(r, 'payroll-uk');
    expect(
      taken?.deployedAt,
      'RED WHEN: the answer stops carrying the deploy time, which is the one fact that makes ' +
        'the refusal believable to somebody who thinks the name is free'
    ).toBe('2026-08-29T10:00:00.000Z');
    /* Every window, not the whole string: the failure guarded is someone printing "just the first eight characters". */
    const rendered = JSON.stringify(taken) ?? '';
    for (const secret of [ADDRESS, ACCOUNT]) {
      for (let i = 0; i + 8 <= secret.length; i += 1) {
        expect(
          rendered,
          'RED WHEN: this starts handing back any part of the entry\x27s addresses, including a ' +
            'truncated one, to a caller whose question was yes or no'
        ).not.toContain(secret.slice(i, i + 8));
      }
    }
  });

  it('answers with nothing for a name no vault has', () => {
    expect(
      whenThisNameWasTaken(r, 'payroll-de'),
      'RED WHEN: a free name reads as taken, which refuses every deploy'
    ).toBeUndefined();
  });

  it('refuses a name that is not a vault name rather than answering about it', () => {
    expect(
      () => whenThisNameWasTaken(r, 'Payroll UK'),
      'RED WHEN: an unusable name is quietly answered "free", and the deploy proceeds to write ' +
        'a record key that is not a usable filename'
    ).toThrow();
  });
});

/* And the check that the next door cannot quietly skip it. */

describe('which names a record gives an address', () => {
  it('answers every name recorded for the address, retired ones included, whatever the case of the hex', () => {
    let r = emptyVaultRegistry('stagenet');
    r = addVault(r, entry('payroll-a', { contractAddress: ADDRESS }));
    r = addVault(r, entry('payroll-b', { contractAddress: '8d'.repeat(32) }));
    r = { ...r, vaults: { ...r.vaults, 'payroll-a': { ...r.vaults['payroll-a']!, disposed: true } } };
    expect(
      namesRecordedFor(r, ADDRESS.toUpperCase()),
      'RED WHEN: a vault the record keeps is not found because it is retired or its address was written in capitals'
    ).toEqual(['payroll-a']);
    expect(namesRecordedFor(r, 'ff'.repeat(32))).toEqual([]);
  });
});

describe('nothing resolves a vault name to a vault outside this module', () => {
  /* Ten doors once turned a name into a vault and only one checked the disposal flag, two by hand-read JSON: the rule the
   * next door would have to remember is checked here instead. */
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  /* The record is a file the service and its scripts keep. The applications, identity and the contracts never hold it: there
   * `vaults` is the account's own, so a lookup is hunted where the record can be read. */
  const HOLDS_NO_RECORD = /^(?:apps\/|packages\/(?:identity|ui)\/|contracts\/src$)/u;
  const sourceFiles = (roots = productRoots(root).filter((at) => !HOLDS_NO_RECORD.test(at))): string[] =>
    productFiles(root, roots)
      .filter((f) => /(?<!\.test)\.tsx?$/u.test(f))
      .map((f) => join(root, f));

  /* A count of names (`Object.keys(<x>.vaults)`) hands back no entry and is the one reading allowed: it is removed first,
   * then the word itself is refused, whatever spelling a lookup uses. */
  const withoutTheAllowedReading = (text: string): string => text.replace(/Object\.keys\([^()]*\.vaults\)/g, '');

  /** Files whose `vaults` is not the vault record's map (an account's adopted vaults, a seat's rights, a worker's ask, a
   * page name), each by the exact readings that say so; any other reach into a map of vaults there is still a lookup. */
  const READINGS_THAT_ARE_NOT_THE_MAP: Readonly<Record<string, readonly string[]>> = {
    'packages/web-shared/src/committee-here.ts': [
      'read.vaults === null',
      'for (const v of read.vaults.adopted)',
      'for (const v of read.vaults.retired)'
    ],
    'packages/web-shared/src/committee-reads.ts': ['view?.vaults === undefined', '[...view.vaults].map(hexOf)'],
    /* `terms` and `t` are a seat invitation's terms (`SeatInvitationTerms`): `vaults` the addresses its rights name. */
    'packages/core/src/core/seat-invitation.ts': [
      '...(terms.vaults === undefined ? {} : { vaults: terms.vaults.map((v) => v.toLowerCase() as Hex) })',
      'const vaults = vaultsRefusal(t.vaults);',
      'seatScopeRefusal(t.role, t.vaults, String(t.invite.scope))'
    ],
    /* `rights` and `record` are a rights record (`RightsRecord`), `invited` a role and the addresses its rights name. */
    'packages/core/src/core/seat-rights.ts': [
      '...rights.vaults.map((v) => bytesOf(v.toLowerCase()))',
      'onVaults: [...record.vaults]',
      'invited at `invited.role` on `invited.vaults`',
      'scopeOfRole(invited.role, invited.vaults)',
      'seatRightsRecordOf(invited.role, invited.vaults)'
    ],
    /* `invited.terms` is a signed seat invitation's terms (`SeatInvitationTerms`). */
    'packages/core/src/midnight/directory-filing-applied.ts': [
      'seatScopeRefusal(invited.terms.role, invited.terms.vaults, proof.opening.scope)',
      'vaultsOfferedRefusal(inviter.rights ?? NO_VAULT_COUNTED, invited.terms.vaults)'
    ],
    /* `terms` is a seat invitation's terms (`SeatInvitationTerms`). */
    'packages/web-shared/src/testing/invitation-approved.ts': ['scopeOfRole(terms.role, terms.vaults)'],
    /* `offered` is the role and the vault addresses a seat was offered. */
    'packages/web-shared/src/accept-seat.ts': ['seatRightsRecordOf(offered.role, offered.vaults)'],
    /* `signer` and `spec` are what a signer is offered (`SignerSpec`), `t` a seat invitation's terms. */
    'packages/web-shared/src/invitation-on-device.ts': [
      'refuseVaultsBeyondTheSeat(seat, signer.vaults)',
      '...(signer.vaults === undefined ? {} : { vaults: signer.vaults })',
      'The scope a seat offered at `signer.role` on `signer.vaults` commits to',
      "seatScopeRefusal(signer.role, signer.vaults, '')",
      'vaultsRefusal(signer.vaults)',
      'scopeOfRole(signer.role, signer.vaults)',
      'the vaults its rights name (`spec.vaults`, or every',
      "['rights', t.vaults ?? null, (s.vaults as readonly Hex[] | undefined)?.map((v) => v.toLowerCase()) ?? null]",
      'refuseVaultsBeyondTheSeat(seat, t.vaults)'
    ],
    /* `t` is a seat invitation's terms (`SeatInvitationTerms`), and `vaultsOf` reads the same from two of them. */
    'packages/web-shared/src/invitation-signed-by-a-seat.ts': [
      'vaultsOfferedRefusal(inviter?.rights ?? NO_VAULT_COUNTED, t.vaults)',
      'canonical((x.vaults ?? []).map((v) => v.toLowerCase()))'
    ],
    /* `r` is a seat's rights record (`RightsRecord`), turned into the rights the circuit reads. */
    'packages/web-shared/src/private-state.ts': ['vaults: r.vaults.map((v) => fromHex(v))'],
    /* `ask` is the vault worker's ask for the vaults on the chain: `vaults` the addresses it reads. */
    'packages/web-shared/src/chain-reads-answered.ts': ['readVaultsOnChain(d, source, ask.vaults, ask.account)'],
    /* `i` is the vault worker's ask for the vaults on the chain, answered on the device: `vaults` the addresses it reads. */
    'packages/web-shared/src/vault-operation.test-support.ts': ['Promise.all(i.vaults.map((vault) => readOnTheDevice('],
    /* `input` is the vault worker's ask for the vaults on the chain: `vaults` the addresses it reads, sent as they are. */
    'packages/web-shared/src/vault-worker-client.ts': [
      'vaultsOnChain(input: {\n    vaults: readonly string[];',
      'everyVaultAnswered(\n        input.vaults,',
      'vaults: [...input.vaults]'
    ],
    /* `ask` is the vault worker's ask for the vaults on the chain (`VaultsAsk`): `vaults` the addresses it reads. */
    'packages/web-shared/src/vaults-read-in-the-view.ts': [
      'reads.length === ask.vaults.length',
      'if (ask.vaults.length <= 1) return ask.vaults.map(() => at({ failed: short(ask.vaults.length, reads) }));',
      'if (ask.vaults.length <= 1) return ask.vaults.map(() => at({ failed }));',
      'return ask.vaults.map((vault) => ({ settled: oneVaultRead(',
      '{ vaults, indexer }',
      '{ vaults, account, indexer }'
    ],
    /* `pages` names the pages a screen is drawn on: `'vaults'` is the name of the page that lists them. */
    'packages/web-shared/src/company-view-inventory.ts': ["pages: ['vaults']"],
    /* `parsed` is the account contract's ledger: `vaults` the set of vault addresses the company adopted. */
    'packages/core/src/midnight/account-reads.ts': ['parsed.vaults.member(fromHex(vault))'],
    /* The keyring's schemas for a seat invitation's terms and a seat's rights: `vaults` the addresses they name. */
    'packages/web-shared/src/keyring-entry-readers.ts': [
      'vaults: z.array(z.string()).optional()',
      'vaults: z.array(z.string())'
    ],
    /* `answers` is what a test hands an account ledger: `vaults` the account's own collection, not the vault record's map. */
    'packages/web-shared/src/testing/an-account-ledger-answering-only-what-a-test-hands-it.ts': ['...answers.vaults']
  };
  const withoutReadingsThatAreNotTheMap = (file: string, text: string): string =>
    Object.entries(READINGS_THAT_ARE_NOT_THE_MAP)
      .filter(([f]) => file.endsWith(f))
      .flatMap(([, readings]) => readings)
      .reduce((t, r) => t.split(r).join(''), text);

  const offenders = (rx: RegExp, allowed: readonly string[], files = sourceFiles()): string[] => {
    for (const a of allowed) {
      /*
       * **`'anything'.endsWith('')` IS TRUE**, so one empty entry in this list
       * silences the whole check for ever, and nothing downstream would say so.
       */
      if (a.trim() === '' || !a.endsWith('.ts') || !a.includes('/')) {
        throw new Error(
          `the allow-list entry ${JSON.stringify(a)} is not a directory-qualified ` +
            '.ts path. An empty entry matches every file, and so does a bare suffix like ".ts" ' +
            '-- either one turns this check off while leaving it looking switched on'
        );
      }
    }
    return files
      .filter((f) => !allowed.some((a) => f.endsWith(a)))
      .filter((f) => rx.test(withoutReadingsThatAreNotTheMap(f, withoutTheAllowedReading(readFileSync(f, 'utf8')))))
      .map((f) => f.slice(root.length + 1));
  };

  /** Any reach into the map of vaults that is not the counting of names. */
  const A_LOOKUP = /\.vaults\b|\[['"]vaults['"]\]|\{\s*vaults\s*[,:}]/;
  const THE_ALLOWANCE = /aReadOnlyPostMortem/;

  it('finds no hand-rolled lookup of a vault by name', () => {
    expect(
      offenders(A_LOOKUP, ['packages/core/src/midnight/vault-record.ts']),
      'RED WHEN: a file starts reaching into the map of vaults itself instead of calling ' +
        'theVault, which is how two instruments stayed outside every rule the record enforces, ' +
        'including the refusal of a retired vault'
    ).toEqual([]);
  });

  it('finds the post-mortem allowance passed only where it is argued for', () => {
    /* The allowance is a parameter, not an environment variable, so no door is talked past its guard; keep its callers few. */
    expect(
      offenders(
        THE_ALLOWANCE,
        ['packages/core/src/midnight/vault-record.ts', 'scripts/read-the-chain.ts'],
        sourceFiles(productRoots(root))
      ),
      'RED WHEN: a door that moves money or writes a pool starts passing the post-mortem ' +
        'allowance, turning the one refusal on the money path into an option'
    ).toEqual([]);
  });

  it('finds no door written in shell reaching for a vault\x27s address', () => {
    /* The pickers a person sees list names from the record. RED WHEN: one of them pulls a contract address out of it. */
    const shell = readdirSync(root).filter((n) => n.endsWith('.command'));
    /* The pickers do not ship: a tree that has them has many and scans every one, a published tree has none; one or two is a
     * broken walk. */
    /* A published tree and a broken walk both read as zero pickers. RED WHEN the walk lands anywhere that is not this
     * repository's root (every name checked is a published one, so it holds in both trees). */
    for (const shipped of ['package.json', 'src', 'scripts', 'contracts']) {
      expect(
        readdirSync(root),
        `RED WHEN: \`${shipped}\` is not at this repository's root - either the walk ` +
          'landed somewhere that is not the root, in which case a count of zero below ' +
          'means the read failed rather than a published tree, or that directory has ' +
          'been renamed and this list is out of step with the take list.'
      ).toContain(shipped);
    }
    expect(
      shell.length === 0 || shell.length > 50,
      `RED WHEN: this directory holds ${shell.length} shell picker(s) -- too few to be the ` +
        'working tree and too many to be the published one, so the scan below is looking at ' +
        'a fraction of them and reporting an empty result'
    ).toBe(true);
    const reaching = shell.filter((n) => {
      const text = readFileSync(join(root, n), 'utf8');
      return text.includes('-vaults.json') && text.includes('contractAddress');
    });
    expect(
      reaching,
      'RED WHEN: a shell door resolves a vault address out of the record itself, ' +
        'where nothing in this module refuses a retired one'
    ).toEqual([]);
  });

  it('is looking at the files it thinks it is', () => {
    /* A checker that scans nothing passes everything. RED WHEN: the walk stops finding the source tree. */
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith('packages/core/src/midnight/vault-record.ts'))).toBe(true);
    expect(offenders(/theVault\b/, []).length).toBeGreaterThanOrEqual(3);

    /* A positive control on each pattern the two checks above use. RED WHEN: either stops matching the file it is known to match. */
    expect(
      offenders(A_LOOKUP, []),
      'RED WHEN: the lookup pattern stops matching, and the check above passes because it ' +
        'finds nothing anywhere rather than because nothing is there'
    ).toContain('packages/core/src/midnight/vault-record.ts');
    expect(
      offenders(THE_ALLOWANCE, []).sort(),
      'RED WHEN: the allowance pattern stops matching, or a third file starts passing it'
    ).toEqual(['packages/core/src/midnight/vault-record.ts', 'scripts/read-the-chain.ts']);

    /* The pattern measured against the spellings it exists for, so narrowing it back to one spelling is seen. */
    const aLookupHoweverItIsSpelled = [
      'const e = registry.vaults[name];',
      'const e = registry.vaults?.[name];',
      'const { vaults } = registry; return vaults[name];',
      'return Object.values(registry.vaults).find((v) => v.name === name);',
      'return Object.entries(registry.vaults).find(([k]) => k === name)?.[1];',
      "return (registry as any)['vaults'][name];"
    ];
    for (const spelling of aLookupHoweverItIsSpelled) {
      expect(
        A_LOOKUP.test(withoutTheAllowedReading(spelling)),
        `RED WHEN: the pattern stops recognising "${spelling}" as reaching into the map of ` +
          'vaults, so a door written that way resolves a retired vault with the suite green'
      ).toBe(true);
    }
    /* And the one reading that is allowed stays allowed. */
    expect(A_LOOKUP.test(withoutTheAllowedReading('good(`${Object.keys(registry.vaults).length} vault(s)`);'))).toBe(
      false
    );

    /* And the allow-list refuses an entry that would swallow the tree. */
    expect(() => offenders(A_LOOKUP, [''])).toThrow(/turns this check off/);
    expect(() => offenders(A_LOOKUP, ['.ts'])).toThrow(/turns this check off/);
  });
});
