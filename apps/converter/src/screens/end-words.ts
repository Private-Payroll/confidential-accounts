/**
 * Chooses the words that say how a payment ended. The title says only what is certain about the money; a reason says
 * why.
 */
import type { ConversionEnd, WalletName, Way } from '../wallets/wallet.js';
import type { Named } from './payment-words.js';

export interface Note {
  readonly tone: 'info' | 'warn' | 'bad';
  readonly title?: string;
  readonly body: readonly string[];
}

export interface EndWords {
  readonly title: string;
  readonly lead: string | null;
  readonly note: Note | null;
}

type Text = (key: string, values?: Record<string, unknown>) => string;

export interface Ending {
  readonly end: ConversionEnd;
  readonly way: Way;
  readonly wallet: WalletName;
  readonly words: Named;
  /** True where the token has no name to be called by. */
  readonly nameless: boolean;
  /** How the payment is named, and when it was started where it was kept. */
  readonly which: string;
}

/** Why it ended that way, followed by the converter library's own sentence where there is one. */
export function reasons({ end }: Ending, t: Text): string[] {
  /* After a look, `not-saved` means that the clearing could not be saved: the payment is still kept. */
  const why = end.why === 'not-saved' && end.state === 'not-known' ? 'not-cleared' : end.why;
  return [...(why === null ? [] : [t(`why.${why}`)]), ...(end.says === null ? [] : [end.says])];
}

const reasonNote = (ending: Ending, t: Text): Note | null => {
  const body = reasons(ending, t);
  return body.length === 0 ? null : { tone: 'info', body };
};

function refused(ending: Ending, t: Text): EndWords {
  const { way, words, nameless } = ending;
  const lead = nameless ? `end.refused.${way}.body.nameless` : `end.refused.${way}.body`;
  return {
    title: t('end.refused.title'),
    lead: t(lead, { ...words }),
    note: {
      tone: 'warn',
      title: t('end.refused.fee.title'),
      body: [t(`end.refused.fee.${way}`), ...reasons(ending, t)]
    }
  };
}

/**
 * Not certain either way. The person is told not to start another payment, and what checking or sending the same one
 * again would do.
 */
function open(ending: Ending, t: Text): EndWords {
  const { end, wallet, which } = ending;
  if (end.next.includes('same'))
    return {
      title: t(end.state === 'not-known' ? 'end.not-arrived.unseen' : 'end.not-arrived.title'),
      lead: which,
      note: {
        tone: 'info',
        title: t('end.not-arrived.same.title'),
        body: [t('end.not-arrived.same.body'), ...reasons(ending, t)]
      }
    };
  if (end.state === 'may-still-land' && wallet === 'ours')
    return {
      title: t('end.not-arrived.title'),
      lead: which,
      note: {
        tone: 'info',
        title: t('end.not-arrived.ours.title'),
        body: [t('end.not-arrived.ours.body'), ...reasons(ending, t)]
      }
    };
  const title = t(end.why === 'stopped-waiting' ? 'end.maybe.waiting.title' : 'end.maybe.note.title');
  return {
    title: t('end.maybe.title'),
    lead: t('end.maybe.lead'),
    note: { tone: 'warn', title, body: [t('end.maybe.note.body'), ...reasons(ending, t)] }
  };
}

function noRecord({ way, words, which }: Ending, t: Text, why: readonly string[]): EndWords {
  const body = t(way === 'in' ? 'end.no-record.note.body' : 'end.no-record.note.back', { ...words });
  return {
    title: t('end.no-record.title'),
    lead: which,
    note: { tone: 'warn', title: t('end.no-record.note.title'), body: [body, ...why] }
  };
}

function alreadyOpen(ending: Ending, t: Text): EndWords {
  if (ending.end.why === 'unfinished-here')
    return {
      title: t('end.another-open.title'),
      lead: ending.which,
      note: { tone: 'info', title: t('end.another-open.note.title'), body: [t('end.another-open.note.body')] }
    };
  /* After a first ask, this payment was not started. After a look, nobody knows what became of it. */
  if (ending.end.next.includes('new'))
    return { title: t('end.other-open.title'), lead: t('why.another-open'), note: null };
  return noRecord(ending, t, []);
}

function notSent(ending: Ending, t: Text): EndWords {
  const { end, words, nameless } = ending;
  const lead = t(nameless ? 'end.not-sent.body.nameless' : 'end.not-sent.body', { ...words });
  if (end.why !== 'not-made') return { title: t('end.not-sent.title'), lead, note: reasonNote(ending, t) };
  return { title: t('end.not-sent.title'), lead, note: { tone: 'bad', body: reasons(ending, t) } };
}

export function endWords(ending: Ending, t: Text): EndWords {
  const said = wordsFor(ending, t);
  if (!ending.end.next.includes('clear')) return said;
  const note: Note = said.note ?? { tone: 'warn', body: [] };
  return { ...said, note: { ...note, body: [...note.body, t('end.clear.cost')] } };
}

function wordsFor(ending: Ending, t: Text): EndWords {
  const { end, way, wallet, words } = ending;
  switch (end.state) {
    case 'landed':
      return {
        title: t(`end.landed.${way}.title`, { ...words }),
        lead: t(wallet === 'ours' ? `end.landed.${way}.body.ours` : `end.landed.${way}.body`),
        note: null
      };
    case 'refused':
      return refused(ending, t);
    case 'never-landed':
      return {
        title: t('end.never-landed.title'),
        lead: t(ending.nameless ? 'end.never-landed.body.nameless' : 'end.never-landed.body', { ...words }),
        note: reasonNote(ending, t)
      };
    case 'not-sent':
      return notSent(ending, t);
    case 'no-record':
      return noRecord(ending, t, reasons(ending, t));
    case 'another-open':
      return alreadyOpen(ending, t);
    case 'may-still-land':
    case 'not-known':
      return open(ending, t);
  }
}
