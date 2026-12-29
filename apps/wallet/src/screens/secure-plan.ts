// The places a person can put a piece, and the plan offered first.
import type { Placement } from 'midnight-identity';
import { suggestDefault } from 'midnight-identity';

export type PlaceKind = 'cloud' | 'paper' | 'device' | 'key' | 'person' | 'file';

export const KINDS: Record<PlaceKind, { readonly label: string; readonly hint: string }> = {
  /* The hints ask who controls the place, never what it is: one login used in two ways is one holder. */
  cloud: { label: 'A cloud account of mine', hint: 'which account — e.g. “you@example.com”' },
  paper: { label: 'Printed on paper', hint: 'where it will live — e.g. “the safe at home”' },
  device: { label: 'Another device of mine', hint: 'which machine — e.g. “the old laptop”' },
  key: { label: 'A hardware key', hint: 'which key — e.g. “yubikey in the drawer”' },
  person: { label: 'Somebody I trust', hint: 'who — e.g. “my sister”' },
  file: { label: 'A file I keep', hint: 'which account or disk holds it — e.g. “you@example.com”' }
};

export interface Candidate {
  readonly id: number;
  readonly kind: PlaceKind;
  readonly detail: string;
  readonly isThisDevice?: boolean;
}

export type Row = Pick<Candidate, 'id' | 'kind' | 'detail'>;

/** The holder is the detail alone, so two rows that name one place collide. An empty one is refused by the plan's
 * own rules. */
export const holderOf = (row: { kind: PlaceKind; detail: string }): string =>
  row.detail.trim().toLowerCase().replace(/\s+/g, ' ');

export const labelOf = (row: { kind: PlaceKind; detail: string }): string =>
  row.detail.trim() ? `${KINDS[row.kind].label} — ${row.detail.trim()}` : KINDS[row.kind].label;

export const toPlacement = (row: Row): Placement => ({ label: labelOf(row), holder: holderOf(row) });

/** The candidates the default is chosen FROM — including the machine the
 * person is standing at, so `suggestDefault` can be seen dropping it. */
export const DEFAULT_CANDIDATES: readonly Candidate[] = [
  { id: 1, kind: 'cloud', detail: 'my own cloud drive' },
  { id: 2, kind: 'paper', detail: 'a safe place at home' },
  { id: 3, kind: 'person', detail: 'someone I would call' },
  { id: 4, kind: 'device', detail: 'this browser', isThisDevice: true }
];

/** The suggested plan, as the library picks it, wherever this device sits in the list. */
export function planFromCandidates(candidates: readonly Candidate[]): {
  rows: Row[];
  threshold: number;
} {
  const suggestion = suggestDefault(
    candidates.map((c) => ({
      ...toPlacement(c),
      isThisDevice: c.isThisDevice ?? false
    }))
  );
  const rows = candidates
    .filter((c) => suggestion.placements.some((p) => p.holder === holderOf(c)))
    .map(({ id, kind, detail }) => ({ id, kind, detail }));
  return { rows, threshold: suggestion.threshold };
}

const ALL_KINDS: readonly PlaceKind[] = ['cloud', 'paper', 'device', 'key', 'person', 'file'];
/** The kinds of place as a list to choose from. */
export const PLACE_KINDS = ALL_KINDS.map((kind) => ({ kind, label: KINDS[kind].label }));
export const isPlaceKind = (value: string): value is PlaceKind => ALL_KINDS.some((kind) => kind === value);

/** The bytes a person typed from a card, which is written in groups. */
export const normalise = (typed: string): string => typed.replace(/\s+/g, '');
