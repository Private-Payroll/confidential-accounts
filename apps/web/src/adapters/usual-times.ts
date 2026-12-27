/**
 * How long each long step usually takes, in seconds. Proving is measured (98 to 112 seconds in a browser); every other
 * number for a company is an estimate from the same three-minute run.
 */
const USUAL_SECONDS_PROVING = 120;
const USUAL_SECONDS_SENDING = 30;
const USUAL_SECONDS_WAITING_FOR_NETWORK = 60;

export const COMPANY_PHASE = { sending: 'sending', waiting: 'waiting' } as const;
export type CompanyPhase = (typeof COMPANY_PHASE)[keyof typeof COMPANY_PHASE];

export const COMPANY_USUAL_SECONDS: Readonly<Record<CompanyPhase, number>> = {
  [COMPANY_PHASE.sending]: USUAL_SECONDS_SENDING,
  [COMPANY_PHASE.waiting]: USUAL_SECONDS_WAITING_FOR_NETWORK
};

/**
 * Null where it was not measured: `checking` is every step of the wallet's action but the vault's own, and how long it
 * takes depends on what the company's records owe, which may include recording them on the network.
 */
export const VAULT_USUAL_SECONDS = {
  checking: null,
  building: USUAL_SECONDS_PROVING,
  done: null
} as const satisfies Readonly<Record<string, number | null>>;

/** What one stage that ended leaves in the development console: which stage (its parts, such as the step and the phase), its measured seconds (to a tenth), and the usual figure the screen showed for it (null where it showed none). */
export type StageTimeRecord = {
  readonly stageTime: readonly string[];
  readonly measuredSeconds: number;
  readonly usualShownSeconds: number | null;
};

export const stageTimeRecord = (
  which: readonly string[],
  measuredSeconds: number,
  usualSeconds: number | null
): StageTimeRecord => ({
  stageTime: which,
  measuredSeconds: Math.round(measuredSeconds * 10) / 10,
  usualShownSeconds: usualSeconds
});

const sameParts = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((part, i) => part === b[i]);

/**
 * Keeps which stage is running (named in parts) and writes its record when the next one begins (or when `which` is
 * null: nothing is running any more, or the screen went away).
 */
export function stageTimeNoter(
  write: (record: StageTimeRecord) => void = (record) => {
    console.warn(record);
  }
) {
  let running: { which: readonly string[]; since: number; usual: number | null } | null = null;
  return (which: readonly string[] | null, since: number, usual: number | null, now: number = Date.now()): void => {
    if (!import.meta.env.DEV) return;
    if (running !== null && which !== null && sameParts(running.which, which)) return;
    if (running !== null)
      write(stageTimeRecord(running.which, ((which === null ? now : since) - running.since) / 1000, running.usual));
    running = which === null ? null : { which, since, usual };
  };
}
