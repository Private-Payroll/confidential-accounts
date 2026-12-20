/** Every key written into the account's shared map `signerRoles` and its per-proposal maps, read off the contract,
 * and why none collide: distinct tags hashed first, fixed names that are their tags' hashes, real keys that differ. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { contractSourceText } from '../../scripts/contract-sources.mjs';
import { pureCircuits } from '../managed/contract/index.js';
import { recordedHexOf, versionsInForce } from './frozen-facts.js';

/* The account's main file and every file it brings in (scripts/contract-sources.mjs). */
const SRC = contractSourceText(join(import.meta.dirname, '..', '..'), 'contracts/src/ConfidentialAccount.compact');
const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** The body of one exported circuit, from its signature to the brace that closes it, wherever it is indented. */
const bodyOf = (name: string): string => {
  const at = SRC.indexOf(`export circuit ${name}(`);
  if (at < 0) throw new Error(`the contract has no circuit ${name}`);
  let depth = 0;
  for (let i = SRC.indexOf('{', at); i < SRC.length; i += 1) {
    if (SRC[i] === '{') depth += 1;
    if (SRC[i] === '}' && (depth -= 1) === 0) return SRC.slice(at, i + 1);
  }
  throw new Error(`${name}'s body is never closed`);
};
/** The domain tag a derivation hashes, as the contract spells it; a fixed name's 32 bytes are written out with their
 * tag named above them, and `fixedBytesOf` checks the bytes are its SHA-256. */
const tagOf = (name: string): string => {
  const m =
    bodyOf(name).match(/pad\(32, "([^"]+)"\)/) ??
    bodyOf(name).match(/\/\/ SHA-256 of "([^"]+)" zero-padded to 32 bytes/);
  if (!m) throw new Error(`${name} hashes no tag`);
  return m[1]!;
};
/** The 32 bytes a fixed name returns, read off its literal. */
const fixedBytesOf = (name: string): string => {
  const m = bodyOf(name).match(/return Bytes\[([^\]]+)\];/);
  if (!m) throw new Error(`${name} is not written out as 32 bytes`);
  return m[1]!
    .split(',')
    .map((b) => Number(b.trim()).toString(16).padStart(2, '0'))
    .join('');
};
/** One circuit's body on one line, as the formatter's line breaks inside a call do not change what it hashes. */
const flatBodyOf = (name: string): string =>
  bodyOf(name)
    .replace(/\s+/gu, ' ')
    .replace(/([[(]) /gu, '$1')
    .replace(/ ([\])])/gu, '$1');
/** SHA-256 of a tag padded with zeros to 32 bytes, as the fixed names were first derived. */
const sha256OfTag = (tag: string): string => {
  const padded = new Uint8Array(32);
  padded.set(new TextEncoder().encode(tag));
  return createHash('sha256').update(padded).digest('hex');
};

/* The eight names the contract writes out as bytes, each checked against the value every account on a version in
 * force holds its entries under (the frozen facts), never derived here. */
const FIXED = [
  'allVaults',
  'noVault',
  'companyWide',
  'companyLabelKey',
  'anchorKey',
  'anchorSeatKey',
  'lastRecoveryKey',
  'policyBarKey'
] as const;
const IN_FORCE = versionsInForce();

/* Every key expression the contract inserts under, per map. Read off the source below, never assumed. */
const SIGNER_ROLES_WRITES = [
  'disclose(retiredSeatKeyOf(leaf))',
  'companyLabelKey()',
  'disclose(policyKeyOf(forVault, assetKey))',
  'disclose(policyOnKeyOf(forVault))',
  'totalKey',
  'charged',
  'anchorKey()',
  'anchorSeatKey()',
  'anchorKey()',
  'anchorSeatKey()',
  'lastRecoveryKey()'
];
/* The opening writes a proposal under its id; a hold, its release and a charge rewrite a run's state under the same id. */
const PER_PROPOSAL_WRITES = { proposals: ['proposal'], proposalState: ['id', 'id', 'id', 'terms.proposal'] } as const;

/** The first argument of every `<map>.insert(`, read to the comma at its own depth. */
const insertsInto = (map: string): string[] => {
  const out: string[] = [];
  let at = SRC.indexOf(`${map}.insert(`);
  while (at >= 0) {
    let i = at + map.length + '.insert('.length;
    let depth = 0;
    const start = i;
    for (; i < SRC.length; i++) {
      const ch = SRC[i];
      if (ch === '(' || ch === '[' || ch === '<') depth++;
      else if (ch === ')' || ch === ']' || ch === '>') depth--;
      else if (ch === ',' && depth === 0) break;
    }
    out.push(SRC.slice(start, i).trim());
    at = SRC.indexOf(`${map}.insert(`, i);
  }
  return out;
};

describe('every insert into the shared and per-proposal maps is one this file knows', () => {
  it("signerRoles: each removed seat's retirement, the label, the policy's keys, the anchor and its seat from anchor and recoverAnchor, and the latest recovery's head, and nothing else", () => {
    /* RED WHEN a new writer of signerRoles appears: it must be listed here, and its key checked below. */
    expect(insertsInto('signerRoles')).toEqual(SIGNER_ROLES_WRITES);
  });

  it("seatWraps: a wrap is written only under the writer's own key, worked out in the circuit from the seat it proved", () => {
    /* RED WHEN a wrap's inner key is taken from the caller: one writer could replace another's wrap. */
    expect(insertsInto('seatWraps.lookup(to)')).toEqual(['disclose(sealWriterOf(kernel.self().bytes, opened.sk))']);
    expect(bodyOf('sealToSeat')).toContain('const opened = openedSeat();');
  });

  it("the policy's writers derive every key in the circuit, from the vault, the token and the period, never from a caller", () => {
    /* RED WHEN setPolicy's token key is taken from anything but the device's asset and the company's one blinding. */
    expect(SRC).toContain('const assetKey = assetKeyOf(assetId(), assetBlindingOf(payKeyOfEpoch(0)));');
    /* RED WHEN clearRun's keys are read from an argument rather than derived. */
    expect(SRC).toContain('const policyKey = disclose(policyKeyOf(forVault, assetKeyOf(asset, assetBlinding())));');
    expect(SRC).toContain('const periodKey = disclose(periodKeyOf(policyKey, commitment, inPeriod));');
    expect(SRC).toContain('const legCharged = disclose(chargedKeyOf(periodKey, forLeg));');
    expect(SRC).toContain('const charged = disclose(chargedKeyOf(periodKey, forRoot));');
    /* RED WHEN the key a period's or a leg's total is written under is anything but one of those two. */
    expect(SRC).toContain('const totalKey = free ? legCharged : periodKey;');
  });

  it('the anchor and a recovery write one head and one seat under their fixed keys, each derived in the circuit', () => {
    /* RED WHEN the anchor or a recovery writes under a key or a value taken from its caller. */
    expect(SRC).toContain(
      'signerRoles.insert(anchorKey(), anchorHeadOf(before, anchorHeldOf(records, judged, root, tag)));'
    );
    expect(bodyOf('recoverAnchor')).toContain(
      'const head = anchorHeadOf(before, anchorRecoveredOf(records, judged, root, tag, resumed));'
    );
    expect(bodyOf('recoverAnchor')).toContain('signerRoles.insert(anchorKey(), head);');
    expect(SRC.match(/signerRoles\.insert\(anchorSeatKey\(\), tag\);/g)).toHaveLength(2);
    /* RED WHEN a recovery writes anything but the head it moved the anchor to as the latest recovery's head. */
    expect(bodyOf('recoverAnchor')).toContain('signerRoles.insert(lastRecoveryKey(), head);');
    /* RED WHEN the seat's tag is taken from the caller rather than worked out from the seat the circuit proved. */
    const mayMove = SRC.slice(
      SRC.indexOf('circuit anchorMayMove('),
      SRC.indexOf('\n}\n', SRC.indexOf('circuit anchorMayMove('))
    );
    expect(mayMove).toContain('return disclose(anchorTagOf(kernel.self().bytes, caller.pk, caller.blinding));');
    expect(bodyOf('anchor')).toContain('const caller = openedSeat();');
    expect(bodyOf('recoverAnchor')).toContain('const caller = openedSeat();');
  });

  it('the per-proposal maps: each written only under a proposal id the circuit computed or read back open', () => {
    /* RED WHEN a new writer of a per-proposal map appears, or one writes under another key. */
    expect(insertsInto('proposals')).toEqual(PER_PROPOSAL_WRITES.proposals);
    expect(insertsInto('proposalState')).toEqual(PER_PROPOSAL_WRITES.proposalState);
    /* The id `propose` writes under is the commitment `proposalIdOf` computes, nothing a caller hands in. */
    expect(SRC).toContain('const id = disclose(proposalIdOf(payload, forVault, salt));');
    expect(SRC).toContain('const id = disclose(proposalIdOf(payloadHash, noVault(), proposalSalt()));');
    /* RED WHEN a hold, its release or a charge writes under an id it did not first read as an open proposal. */
    for (const c of ['holdRun', 'releaseHold']) expect(bodyOf(c)).toContain('recordOf(id)');
    expect(bodyOf('clearRun')).toContain('const state = requireRunOpen(terms).state;');
  });

  it('approvals: an approval and an agreement to release a hold are nullifiers under different tags', () => {
    const tag = (name: string) => {
      const at = SRC.indexOf(`circuit ${name}(`);
      return SRC.slice(at, SRC.indexOf('\n}\n', at)).match(/pad\(32, "([^"]+)"\)/)![1];
    };
    /* RED WHEN the two share a tag: one signer's approval of a run would then count as their release of its hold, or the reverse. */
    expect(tag('releaseNullifier')).not.toBe(tag('approvalNullifierOf'));
    /* And both are written the same way: a nullifier computed in the circuit, never a caller's value. */
    expect(SRC.match(/approvals\.lookup\([a-z]+\)\.insert\(/g)).toHaveLength(3);
    expect(SRC.match(/approvals\.lookup\(id\)\.insert\(nul\);/g)).toHaveLength(2);
    /* The third is the raise's: the raiser's approval nullifier, from the secret key of the seat each raise proved. */
    expect(SRC).toContain('approvals.lookup(proposal).insert(disclose(approvalNullifier(sk, proposal)));');
    expect(bodyOf('propose')).toMatch(/const caller = seat\(\);[\s\S]*countRaiser\(id, caller\.sk\);/);
    expect(bodyOf('proposeCompanyChange')).toMatch(/const caller = seat\(\);[\s\S]*countRaiser\(id, caller\.sk\);/);
  });
});

describe('the derivations are separated by their tags', () => {
  const DERIVATIONS = [
    'companyLabelKey',
    'sealWriterOf',
    'anchorKey',
    'proposalIdOf',
    'policyKeyOf',
    'policyOnKeyOf',
    'periodKeyOf',
    'chargedKeyOf',
    'anchorHeadOf',
    'anchorHeldOf',
    'retrySaltOf',
    'periodTotalTag',
    'legTakenTag',
    'anchorSeatKey',
    'anchorTagOf',
    'anchorRecoveredOf',
    'recoverAnchorPayload',
    'lastRecoveryKey',
    'approvalNullifierOf',
    'retiredSeatKeyOf'
  ];

  it("every derivation has its own tag, and the anchor's is the one ruled", () => {
    const tags = DERIVATIONS.map(tagOf);
    /* RED WHEN two derivations share a tag, the anchor's above all. */
    expect(new Set(tags).size).toBe(tags.length);
    expect(tagOf('anchorKey')).toBe('midnight-accounts:roles:anchor');
    /* And no tag is another's prefix padded out: each fits 32 bytes as written. */
    for (const t of tags) expect(new TextEncoder().encode(t).length).toBeLessThanOrEqual(32);
  });

  it('the eight fixed names are the SHA-256 of their own tags, written out, and no two are equal', () => {
    for (const fixed of FIXED) {
      /* RED WHEN a fixed name's bytes are not the hash of the tag it names, so a value it was first written under moves. */
      expect(fixedBytesOf(fixed)).toBe(sha256OfTag(tagOf(fixed)));
      /* RED WHEN the compiled circuit returns anything but those bytes. */
      expect(hex(pureCircuits[fixed]())).toBe(fixedBytesOf(fixed));
      /* RED WHEN a fixed name moves off the value accounts on any version in force hold their entries under, even with its tag moved too. */
      for (const [version, facts] of IN_FORCE)
        expect(fixedBytesOf(fixed), `version ${version}`).toBe(recordedHexOf(facts.account, fixed));
    }
    /* RED WHEN two fixed names share a tag or a value: two writers of a shared map, or a scope standing for a vault. */
    expect(new Set(FIXED.map(tagOf)).size).toBe(FIXED.length);
    expect(new Set(FIXED.map(fixedBytesOf)).size).toBe(FIXED.length);
  });

  it('the derived keys hash their tag FIRST', () => {
    /* RED WHEN a writer's key stops hashing its own tag first, then the account and the writer's secret key. */
    expect(flatBodyOf('sealWriterOf')).toMatch(
      /persistentHash<Vector<3, Bytes<32>>>\(\[pad\(32, "midnight-accounts:seal-writer:"\), account, sk\]\)/
    );
    expect(flatBodyOf('proposalIdOf')).toMatch(
      /persistentCommit<Vector<3, Bytes<32>>>\(\s*\[pad\(32, "midnight-accounts:proposal-id:"\)/
    );
    /* RED WHEN a policy key stops hashing its own tag first. */
    expect(flatBodyOf('policyKeyOf')).toMatch(
      /persistentHash<Vector<3, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:roles:policy:"\), vault, assetKey/
    );
    expect(flatBodyOf('policyOnKeyOf')).toMatch(
      /persistentHash<Vector<2, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:roles:pol-on:"\), vault/
    );
    expect(flatBodyOf('periodKeyOf')).toMatch(
      /persistentHash<Vector<4, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:roles:period:"\), policyKey, commitment,/
    );
    expect(flatBodyOf('chargedKeyOf')).toMatch(
      /persistentHash<Vector<3, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:roles:charged:"\), periodKey, root/
    );
    /* RED WHEN a head stops hashing its own tag first, then the head before it, then the batch. */
    expect(flatBodyOf('anchorHeadOf')).toMatch(
      /persistentHash<Vector<3, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:anchor:"\), previous, batch/
    );
    /* RED WHEN what one anchor folds stops hashing its own tag first, then the batch, the approvals and the signer root. */
    expect(flatBodyOf('anchorHeldOf')).toMatch(
      /persistentHash<Vector<5, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:anchor:held:"\), batch, approvals as Field as Bytes<32>, signerRoot\.field as Bytes<32>, tag/
    );
    /* RED WHEN what a recovery folds stops hashing its own tag first, then as an anchor does, then the head it resumes from. */
    expect(flatBodyOf('anchorRecoveredOf')).toMatch(
      /persistentHash<Vector<6, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:recovered:"\), batch, approvals as Field as Bytes<32>, signerRoot\.field as Bytes<32>, tag,\s*resumesFrom/
    );
    /* RED WHEN what a recovery is approved for stops hashing its own tag first, then the head it resumes from, its latest time, the latest recovery's head and its batch. */
    expect(flatBodyOf('recoverAnchorPayload')).toMatch(
      /persistentHash<Vector<5, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:recover:"\), resumesFrom, latest as Field as Bytes<32>, lastRecovery, batch/
    );
    /* RED WHEN a seat's tag stops hashing its own tag first, then the account, the seat's key and its blinding. */
    expect(flatBodyOf('anchorTagOf')).toMatch(
      /persistentHash<Vector<4, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:anchor:seat:"\), account, pk, blinding/
    );
    /* RED WHEN a retry's salt stops hashing its own tag first, then its leg's root. */
    expect(flatBodyOf('retrySaltOf')).toMatch(
      /persistentHash<Vector<3, Bytes<32>>>\(\[\s*pad\(32, "midnight-accounts:retry-salt:"\), legRoot, fresh/
    );
  });
});

describe('and computed for real inputs, every key differs', () => {
  it("in signerRoles: the label, the anchor, the latest recovery and the policy's keys", () => {
    const keys = [
      pureCircuits.companyLabelKey(),
      pureCircuits.anchorKey(),
      pureCircuits.anchorSeatKey(),
      pureCircuits.lastRecoveryKey()
    ];
    for (const vault of [bytes(0xb0), bytes(0xb1)]) {
      keys.push(pureCircuits.policyOnKeyOf(vault));
      for (const assetKey of [bytes(0xc0), bytes(0xc1)]) {
        const policyKey = pureCircuits.policyKeyOf(vault, assetKey);
        keys.push(policyKey);
        for (const period of [0n, 1n]) {
          const periodKey = pureCircuits.periodKeyOf(policyKey, bytes(0xd0), period);
          keys.push(periodKey, pureCircuits.chargedKeyOf(periodKey, bytes(0xe0)));
        }
      }
    }
    /* RED WHEN any two derivations produce the same key. */
    expect(new Set(keys.map(hex)).size).toBe(keys.length);
  });

  it("and signerRoles' fixed keys are four distinct values", () => {
    const fixed = [
      pureCircuits.companyLabelKey(),
      pureCircuits.anchorKey(),
      pureCircuits.anchorSeatKey(),
      pureCircuits.lastRecoveryKey()
    ];
    expect(new Set(fixed.map(hex)).size).toBe(4);
  });
});
