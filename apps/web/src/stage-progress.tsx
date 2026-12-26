import { useEffect, useState } from 'react';
import { formatNumber, useLanguage, useText } from 'vaults-ui';

const TICK_MS = 1000;

/** The clock, read again every second. */
export function useTicker(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** When the named stage was first drawn, by `now`; a new name (any part of it) starts the count again. */
export function useStageSince(now: number, ...name: readonly (string | null)[]): number {
  const [since, setSince] = useState({ name, at: now });
  const same = since.name.length === name.length && since.name.every((part, i) => part === name[i]);
  if (same) return since.at;
  setSince({ name, at: now });
  return now;
}

export const secondsSince = (now: number, startedAt: number): number =>
  Math.max(0, Math.floor((now - startedAt) / 1000));

/** What a stage is doing, how long it has run and how long it usually takes; one with no usual time says it depends on the
 * other signers, unless `usualLine` is false. */
export function StageProgress({
  stage,
  words,
  elapsedSeconds,
  usualSeconds,
  usualLine = true
}: {
  stage: string;
  words?: string;
  elapsedSeconds: number;
  usualSeconds: number | null;
  usualLine?: boolean;
}) {
  const t = useText();
  const language = useLanguage();
  const clock = t('stageProgress.clock', {
    minutes: formatNumber(Math.floor(elapsedSeconds / 60), language),
    seconds: formatNumber(elapsedSeconds % 60, language, { minimumIntegerDigits: 2 })
  });
  const usual =
    usualSeconds === null
      ? t('stageProgress.noUsual')
      : elapsedSeconds > usualSeconds
        ? t('stageProgress.longer')
        : usualSeconds < 60
          ? t('stageProgress.usualSeconds', { seconds: usualSeconds })
          : usualSeconds < 90
            ? t('stageProgress.usualMinute')
            : t('stageProgress.usualMinutes', { minutes: Math.round(usualSeconds / 60) });
  return (
    <div
      className="flex flex-col gap-1"
      data-stage-clock={stage}
      data-elapsed-seconds={elapsedSeconds}
      data-usual-seconds={usualSeconds ?? undefined}
    >
      {words === undefined ? null : (
        <p className="text-sm" data-phase-words>
          {words}
        </p>
      )}
      <p className="text-xs text-muted-foreground tabular-nums" data-elapsed>
        {t('stageProgress.running', { time: clock })}
      </p>
      {usualSeconds === null && !usualLine ? null : (
        <p className="text-xs text-muted-foreground" data-usual>
          {usual}
        </p>
      )}
    </div>
  );
}
