/** The rules about which ledger wrote a record, driven directly with no store, service or server. */
import { describe, expect, it } from 'vitest';

import {
  countProvenance,
  decideList,
  isMixed,
  type Marked,
  provenanceOf,
  refuseSelectionOverHistory,
  type WiringName
} from './provenance.js';

/** A record carrying nothing but its marker, which is all these rules read. */
const rec = (wiring?: WiringName | null): Marked => (wiring === undefined ? {} : { wiring });

/** A record as read off the wire, carrying a marker word this version never writes. */
const readWith = (word: string): Marked => {
  const read: Marked = {};
  Reflect.set(read, 'wiring', word);
  return read;
};

describe('what can be said about one record', () => {
  it('a record that says which ledger wrote it is believed', () => {
    // RED WHEN: provenanceOf stops reading `wiring` and answers a constant.
    expect(provenanceOf(rec('chain'))).toBe('chain');
    expect(provenanceOf(rec('simulated'))).toBe('simulated');
  });

  it("ABSENT IS NOT A CHAIN'S, AND IT IS NOT A REHEARSAL EITHER", () => {
    // RED WHEN: the final branch of provenanceOf answers 'chain' or 'simulated' instead of 'unknown'.
    expect(provenanceOf(rec())).toBe('unknown');
    expect(provenanceOf(rec(null))).toBe('unknown');
  });

  it('a word this version does not recognise is unknown rather than the nearest match', () => {
    // RED WHEN: provenanceOf falls through to 'chain' or 'simulated', or matches a prefix rather than the whole word.
    expect(provenanceOf(readWith('chain-testnet'))).toBe('unknown');
    expect(provenanceOf(readWith(''))).toBe('unknown');
    expect(provenanceOf(readWith('Chain'))).toBe('unknown');
  });
});

describe('counting a list', () => {
  it('every kind is counted, and a kind with none of it is a zero rather than a gap', () => {
    // RED WHEN: countProvenance adds keys as it meets them, so `.chain` reads undefined instead of 0.
    expect(countProvenance([rec('simulated'), rec()])).toEqual({ chain: 0, simulated: 1, unknown: 1 });
    expect(countProvenance([])).toEqual({ chain: 0, simulated: 0, unknown: 0 });
  });
});

describe('when a list is mixed', () => {
  it('a chain record beside one nothing vouches for is mixed', () => {
    // RED WHEN: isMixed drops either side of its conjunction.
    expect(isMixed({ chain: 1, simulated: 1, unknown: 0 })).toBe(true);
    expect(isMixed({ chain: 1, simulated: 0, unknown: 1 })).toBe(true);
  });

  it('A REHEARSAL BESIDE AN UNRECORDED ONE IS NOT MIXED, BECAUSE NEITHER CLAIMS A CHAIN', () => {
    // RED WHEN: isMixed becomes "more than one kind present", refusing a company every list of its own rehearsals.
    expect(isMixed({ chain: 0, simulated: 3, unknown: 2 })).toBe(false);
  });

  it('one kind on its own is never mixed', () => {
    // RED WHEN: isMixed answers on count rather than on kind.
    expect(isMixed({ chain: 4, simulated: 0, unknown: 0 })).toBe(false);
    expect(isMixed({ chain: 0, simulated: 0, unknown: 9 })).toBe(false);
    expect(isMixed({ chain: 0, simulated: 0, unknown: 0 })).toBe(false);
  });
});

describe('what a company is shown', () => {
  it('a list of one kind is served whole, and every row carries its own word', () => {
    // RED WHEN: decideList returns the rows untouched, so nothing on the wire says what any of them is.
    const verdict = decideList('simulated', [rec('simulated'), rec()]);
    expect(verdict.listed).toBe(true);
    if (!verdict.listed) throw new Error('unreachable');
    expect(verdict.rows.map((r) => r.provenance)).toEqual(['simulated', 'unknown']);
  });

  it('NOTHING IS DROPPED FROM A LIST THAT IS SERVED', () => {
    // RED WHEN: decideList filters the rows it cannot vouch for instead of marking them.
    const rows = [rec(), rec(), rec('simulated')];
    const verdict = decideList('chain', rows);
    expect(verdict.listed).toBe(true);
    if (!verdict.listed) throw new Error('unreachable');
    expect(verdict.rows).toHaveLength(rows.length);
  });

  it('a mixed list is refused whole, and nothing from it is served', () => {
    // RED WHEN: decideList serves a mixed list, or serves the chain half of it.
    const verdict = decideList('chain', [rec('chain'), rec()]);
    expect(verdict.listed).toBe(false);
    if (verdict.listed) throw new Error('unreachable');
    expect(verdict.refusal).toBe('records-from-more-than-one-ledger');
    expect(Object.keys(verdict)).not.toContain('rows');
  });

  it('the refusal counts what it refused, so the sentence is about real records', () => {
    // RED WHEN: the counts on a refusal are computed after the rows are dropped, or are another list's.
    const verdict = decideList('chain', [rec('chain'), rec('chain'), rec('simulated'), rec()]);
    if (verdict.listed) throw new Error('unreachable');
    expect(verdict.counts).toEqual({ chain: 2, simulated: 1, unknown: 1 });
  });

  it('THE REFUSAL NAMES THE STATE THAT RESOLVES IT AND NOT A THING TO RUN', () => {
    // RED WHEN: the message is replaced by a code, a short label, or an instruction to change a setting.
    const verdict = decideList('chain', [rec('chain'), rec()]);
    if (verdict.listed) throw new Error('unreachable');
    expect(verdict.message).toContain('not all written against the same ledger');
    expect(verdict.message).toContain('keeping the records that never reached a chain separate');
    expect(verdict.message).not.toMatch(/\.command|npm run|environment variable|config/i);
  });

  it('the same records are refused whichever ledger is running, because the danger is theirs', () => {
    // RED WHEN: decideList only refuses when `running` is the chain.
    const rows = [rec('chain'), rec()];
    expect(decideList('chain', rows).listed).toBe(false);
    expect(decideList('simulated', rows).listed).toBe(false);
  });

  it('an empty list is served rather than refused', () => {
    // RED WHEN: the refusal fires on a list with nothing in it, so a company with no runs cannot reach the page that creates one.
    expect(decideList('chain', []).listed).toBe(true);
  });
});

describe('refusing the selection over what has written the store', () => {
  it('records nothing recorded refuse a chain selection', () => {
    // RED WHEN: the check answers null while the store has been written with an unrecorded record.
    expect(refuseSelectionOverHistory('chain', ['chain', 'unknown'])).not.toBeNull();
  });

  it('IT CANNOT FIRE WHILE THE PRODUCT IS REHEARSING', () => {
    // RED WHEN: the `running === 'chain'` condition is removed, refusing the product its own ordinary state.
    expect(refuseSelectionOverHistory('simulated', ['unknown'])).toBeNull();
  });

  it('MARKED REHEARSALS DO NOT REFUSE A CHAIN SELECTION', () => {
    // RED WHEN: the check widens from "nothing recorded" to "anything not a chain's".
    expect(refuseSelectionOverHistory('chain', ['simulated'])).toBeNull();
  });

  it('a store with nothing unrecorded in it starts', () => {
    // RED WHEN: the check fires on any history rather than on an unrecorded one.
    expect(refuseSelectionOverHistory('chain', ['chain'])).toBeNull();
  });

  it('the refusal says what it found and what would resolve it', () => {
    // RED WHEN: the sentence loses what it found, or names a file or a setting.
    const said = refuseSelectionOverHistory('chain', ['unknown']) ?? '';
    expect(said).toContain('records that do not say which ledger wrote them');
    expect(said).toContain('records that each say which ledger produced them');
    expect(said).not.toMatch(/\.command|npm run|environment variable/i);
  });
});

describe('refusing a store two ledgers have written to', () => {
  it('one ledger, or none, starts', () => {
    // RED WHEN: the check fires on a store with a single writer, which is every store this product has produced.
    expect(refuseSelectionOverHistory('chain', [])).toBeNull();
    expect(refuseSelectionOverHistory('simulated', ['simulated'])).toBeNull();
    expect(refuseSelectionOverHistory('chain', ['chain'])).toBeNull();
    expect(refuseSelectionOverHistory('simulated', ['unknown', 'simulated'])).toBeNull();
  });

  it('TWO LEDGERS HAVING WRITTEN HERE IS REFUSED, AND IT STAYS TRUE AFTER THE RECORDS GO', () => {
    // RED WHEN: the check is dropped, or reads a count of records instead of the history.
    expect(refuseSelectionOverHistory('simulated', ['simulated', 'chain'])).toContain('more than one ledger');
  });

  it('the refusal names both of them, in the order they were seen', () => {
    // RED WHEN: the sentence is written without the names, or names the unrecorded word as a ledger.
    expect(refuseSelectionOverHistory('simulated', ['simulated', 'unknown', 'chain'])).toContain(
      'simulated and then chain'
    );
  });
});
