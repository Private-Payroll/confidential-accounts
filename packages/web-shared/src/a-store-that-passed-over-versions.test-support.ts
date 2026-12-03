/* A records store whose versions above the one believed were filed by a seat that left. */
import type {
  FiledPoolVersion,
  PassedOverVersion,
  SealedPool,
  SealedPoolStore
} from '../../../src/midnight/vault-pool.js';

/** Versions filed past the believed one are passed over by every read, and listed as filed. */
export class PassedOverStore implements SealedPoolStore {
  private readonly filed: { rec: SealedPool; believed: boolean }[] = [];
  file(rec: SealedPool, believed: boolean): void {
    this.filed.push({ rec, believed });
  }
  async get(): Promise<SealedPool | null> {
    return [...this.filed].reverse().find((f) => f.believed)?.rec ?? null;
  }
  filedPast(): number | undefined {
    const newest = this.filed.at(-1);
    return newest === undefined || newest.believed ? undefined : newest.rec.version;
  }
  async versions(): Promise<readonly (FiledPoolVersion | PassedOverVersion)[]> {
    return this.filed.map((f) =>
      f.believed ? { version: f.rec.version, sealed: f.rec } : { version: f.rec.version, neverEntered: true as const }
    );
  }
  async versionsAsFiled(): Promise<readonly FiledPoolVersion[]> {
    return this.filed.map((f) => ({ version: f.rec.version, sealed: f.rec }));
  }
  async put(_vault: string, rec: SealedPool): Promise<void> {
    this.file(rec, true);
  }
}
