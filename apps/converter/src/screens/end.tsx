/** How a payment ended, with exactly the presses its end offers. */
import { Button } from 'vaults-ui/components/button';
import { CopyText } from 'vaults-ui/components/copy-text';
import { useText } from 'vaults-ui/i18n/provider';

import { Heading, Mark, Note, Panel } from '../components/parts.js';
import type { ConversionEnd, Next, Way } from '../wallets/wallet.js';
import type { EndWords } from './end-words.js';

export interface EndProps {
  readonly end: ConversionEnd;
  readonly way: Way;
  readonly words: EndWords;
  readonly onNext: (next: Next) => void;
  readonly onDone: () => void;
  readonly onTurnBack: () => void;
  readonly onRead: () => void;
}

const Press = ({ main, label, onClick }: { main: boolean; label: string; onClick: () => void }) => (
  <Button
    size="lg"
    variant={main ? 'default' : 'ghost'}
    className={`w-full ${main ? 'h-11 text-base' : ''}`}
    onClick={onClick}
  >
    {label}
  </Button>
);

function Landed({ end, way, words, onDone, onTurnBack }: EndProps) {
  const t = useText();
  return (
    <Panel className="items-center text-center">
      <span className="pt-3 text-foreground">
        <Mark className="size-12" />
      </span>
      <div className="flex min-w-0 flex-col gap-1" role="status">
        <Heading>{words.title}</Heading>
        <p className="text-muted-foreground">{words.lead}</p>
      </div>
      {end.landed === null ? null : (
        <dl className="w-full text-start text-sm">
          <dt className="text-muted-foreground">{t('end.landed.transaction')}</dt>
          <dd className="font-mono text-xs break-all">
            <CopyText
              text={end.landed}
              label={t('end.landed.copy')}
              copied={t('end.landed.copied')}
              refused={t('end.landed.copy-refused')}
            />
          </dd>
        </dl>
      )}
      <div className="flex w-full flex-col gap-2">
        <Press main label={t('end.landed.done')} onClick={onDone} />
        {way === 'back' ? null : <Press main={false} label={t('end.landed.turn-back')} onClick={onTurnBack} />}
      </div>
    </Panel>
  );
}

function Presses({ end, onNext, onDone, onRead }: EndProps) {
  const t = useText();
  const here = end.state === 'another-open' && end.why === 'unfinished-here';
  return (
    <div className="flex flex-col gap-2">
      {end.next.map((next, at) => (
        <Press
          key={next}
          main={at === 0}
          label={t(next === 'look' && here ? 'end.next.check-here' : `end.next.${next}`)}
          onClick={() => onNext(next)}
        />
      ))}
      {end.state === 'no-record' ? <Press main={false} label={t('end.next.read')} onClick={onRead} /> : null}
      {end.state === 'not-sent' && end.next.includes('new') ? (
        <Press main={false} label={t('end.next.cancel')} onClick={onDone} />
      ) : null}
      {end.next.includes('new') ? null : <Press main={false} label={t('end.next.back-to-form')} onClick={onDone} />}
    </div>
  );
}

export function End(props: EndProps) {
  if (props.end.state === 'landed') return <Landed {...props} />;
  const { title, lead, note } = props.words;
  return (
    <Panel>
      <div className="flex min-w-0 flex-col gap-1" role="status">
        <Heading>{title}</Heading>
        {lead === null ? null : <p className="text-muted-foreground wrap-anywhere">{lead}</p>}
      </div>
      {note === null ? null : (
        <Note tone={note.tone} {...(note.title === undefined ? {} : { title: note.title })}>
          {note.body.map((line) => (
            <p key={line} className="wrap-anywhere">
              {line}
            </p>
          ))}
        </Note>
      )}
      <Presses {...props} />
    </Panel>
  );
}
