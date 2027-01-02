/** What the page shows while a payment runs. */
import { Button } from 'vaults-ui/components/button';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';

import { Heading, Panel } from '../components/parts.js';
import type { RunStep, WalletName, Wanted, Way } from '../wallets/wallet.js';
import { named } from './payment-words.js';
import { Steps, useLaceSteps } from './steps.js';
import type { Tokens } from './tokens-view.js';

export interface ProgressProps {
  readonly what: Wanted;
  readonly step: RunStep;
  readonly wallet: WalletName;
  readonly tokens: Tokens;
  readonly onStop: () => void;
}

function leadKey(step: RunStep, wallet: WalletName, way: Way): string {
  if (step === 'looking') return 'run.looking.lead';
  /*
   * Our wallet runs inside this page, so the page must stay open while it sends. By then Lace already has the payment.
   */
  if (step === 'waiting') return wallet === 'ours' ? 'run.ours.leaving' : 'run.lace.sent';
  return wallet === 'ours' ? `run.ours.lead.${way}` : 'run.lace.lead';
}

function LaceSteps({ step }: { step: RunStep }) {
  return <Steps steps={useLaceSteps(step)} />;
}

export function Progress({ what, step, wallet, tokens, onStop }: ProgressProps) {
  const t = useText();
  const words = named(what, tokens, useLanguage(), t);
  const lace = wallet === 'lace';
  return (
    <Panel>
      <div className="flex flex-col gap-1" role="status">
        <Heading>{step === 'looking' ? t('run.looking.title') : t(`what.${what.way}`, { ...words })}</Heading>
        <p className="text-muted-foreground">{t(leadKey(step, wallet, what.way))}</p>
      </div>
      {lace && step !== 'looking' ? <LaceSteps step={step} /> : null}
      {step === 'waiting' ? null : (
        <div className="flex flex-col gap-2">
          {lace ? <p className="text-sm text-muted-foreground">{t('run.no-window')}</p> : null}
          <Button size="lg" variant="outline" className="h-11 w-full" onClick={onStop}>
            {t('run.stop')}
          </Button>
        </div>
      )}
    </Panel>
  );
}
