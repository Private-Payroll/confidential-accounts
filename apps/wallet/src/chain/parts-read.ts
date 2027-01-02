/** What a running wallet knows of its three parts: each as it last stood with all the chain had for it, and when that was. */
import { BehaviorSubject } from 'rxjs';
import type { DustPass } from 'vaults-core/midnight/projections-dust-wallet.js';

import type { HeardAt } from './saved-wallet-state.js';
import { PARTS, standingOf, type StateOf, type WalletPart, type WalletParts } from './wallet-parts.js';

export interface PartKnown<Part extends WalletPart = WalletPart> {
  readonly state: StateOf<Part>;
  /** Epoch ms. */
  readonly at: number;
  /** Set once the part is to be read again: it stays as it was before, whatever its wallet goes on to say. */
  readonly isLeft?: true;
}

/** A part never known whole is not here. */
export type PartsKnown = { readonly [Part in WalletPart]?: PartKnown<Part> };

export class PartsRead {
  readonly known = new BehaviorSubject<PartsKnown>({});
  /** How far each part had read when it was last heard, in this wallet's own run. */
  readonly #heardTo = new Map<WalletPart, bigint>();
  readonly #left = new Set<WalletPart>();
  #readings: readonly DustPass[] = [];
  #isRestored = false;
  #agreedAt = 0;

  /** When the chain last said that all three hold everything it has, epoch ms; 0 when it has not. */
  get agreedAt(): number {
    return this.#agreedAt;
  }

  /** Whether it rests on a saved state that it has not yet read on from to the end. */
  get isUnproven(): boolean {
    return this.#isRestored && this.#agreedAt === 0;
  }

  /** The parts as they were saved, and the times they were saved with. */
  restored(state: WalletParts, asOf: HeardAt): void {
    this.#isRestored = true;
    for (const part of PARTS) this.#keep(part, state[part], asOf[part]);
  }

  /**
   * Records what each part reports. The library goes on calling a part complete after its reading has failed, so a
   * part's time moves only when its position does.
   */
  heard(state: WalletParts): void {
    for (const part of PARTS) {
      const { complete, applied } = standingOf(part, state[part]);
      if (!complete) continue;
      const isMoved = this.#heardTo.get(part) !== applied;
      this.#heardTo.set(part, applied);
      this.#keep(part, state[part], isMoved ? Date.now() : (this.known.value[part]?.at ?? Date.now()));
    }
  }

  /**
   * The last two passes over the DUST that read to different blocks, oldest first. Empty once the DUST is to be read
   * again.
   */
  get dustReadings(): readonly DustPass[] {
    return this.#readings;
  }

  /** A pass over the DUST has read all of it, whether or not it found anything. */
  passEnded(dust: StateOf<'dust'>): void {
    this.#keep('dust', dust, Date.now());
  }

  /** Keeps what one pass over the DUST found. */
  dustRead(reading: DustPass): void {
    if (this.#left.has('dust')) return;
    const others = this.#readings.filter(({ readTo }) => readTo !== reading.readTo);
    this.#readings = [...others.slice(-1), reading];
  }

  /** The chain has said, asked at `at`, that these hold all it has. */
  agreed(state: Partial<WalletParts>, at: number): void {
    for (const part of PARTS) {
      const now = state[part];
      if (now !== undefined) this.#keep(part, now, at);
    }
    if (state.dust !== undefined) this.#agreedAt = at;
  }

  /**
   * Marks these parts to be read again, so nothing they report from now on is taken as complete. @param late The pass
   * that showed the DUST must be read again. It is kept, because what it found spent is still true.
   */
  leave(parts: readonly WalletPart[], late?: DustPass): void {
    if (parts.includes('dust')) this.#readings = late === undefined ? [] : [late];
    for (const part of parts) {
      const last = this.known.value[part];
      this.#left.add(part);
      if (last !== undefined) this.known.next({ ...this.known.value, [part]: { ...last, isLeft: true } });
    }
  }

  /**
   * The time of each part that was unchanged both before and after it was written out; null for a part that changed.
   */
  timesOf(before: WalletParts, after: WalletParts): HeardAt {
    const timeOf = (part: WalletPart): number | null => {
      const last = this.known.value[part];
      if (last === undefined) return null;
      const { applied } = standingOf(part, last.state);
      const isAsKnown = [before, after].every((state) => standingOf(part, state[part]).applied === applied);
      return isAsKnown ? last.at : null;
    };
    return { shielded: timeOf('shielded'), unshielded: timeOf('unshielded'), dust: timeOf('dust') };
  }

  #keep<Part extends WalletPart>(part: Part, state: StateOf<Part>, at: number | null): void {
    if (at === null || this.#left.has(part)) return;
    this.known.next({ ...this.known.value, [part]: { state, at } });
  }
}
