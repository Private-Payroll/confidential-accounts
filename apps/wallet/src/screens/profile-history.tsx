// What this wallet has sent to others, and which of it has changed since.
import type { AddressShown, Disclosure, Profile, Stale } from 'midnight-identity/profile/model';
import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle, Section, useText } from 'vaults-ui';

import { StatusAlert, StatusBadge } from '../components/status.js';
import { day } from '../lib/day.js';
import { saysText } from './profile-words.js';

/** The detail holders were sent that has since changed. */
// What was sent cannot be updated or taken back, and no wording here may suggest it can.
export function StaleList({ stale }: { readonly stale: readonly Stale[] }): ReactNode {
  if (stale.length === 0) return null;
  return (
    <StatusAlert tone="warning" role={null} title="Some of these have changed since you sent them">
      <ul className="m-0 flex list-none flex-col gap-1 p-0" data-stale>
        {stale.map((row, at) => (
          <li key={`${row.recipient.origin}-${row.about}-${at}`} className="text-sm break-words">
            {`${row.recipient.name} (`}
            <span className="break-all">{row.recipient.origin}</span>
            {') holds '}
            <strong className="break-all">{saysText(row.theyHold)}</strong>
            {` from ${day(row.sentAt)}. `}
            {row.itNowSays === null ? (
              'You no longer hold that detail.'
            ) : (
              <>
                {'It now says '}
                <span className="break-all">{saysText(row.itNowSays)}</span>
                {'.'}
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="m-0 text-sm">
        This wallet cannot update them and cannot take anything back. If it matters, tell them yourself.
      </p>
    </StatusAlert>
  );
}

// Entries saying the same thing form one run whatever their dates; a sign-in only ever joins sign-ins.
const keyOf = (row: Disclosure): string =>
  row.kind === 'sign-in'
    ? 'sign-in'
    : `sent:${row.sent.map((one) => saysText(one.says)).join('|')}` + `/declined:${[...row.declined].join('|')}`;

interface Run {
  readonly key: string;
  readonly rows: readonly Disclosure[];
}

function runsOf(disclosures: readonly Disclosure[]): readonly Run[] {
  const runs: { key: string; says: string; rows: Disclosure[] }[] = [];
  for (const row of disclosures) {
    const says = keyOf(row);
    const open = runs.length === 0 ? undefined : runs[runs.length - 1];
    if (open !== undefined && open.says === says) open.rows.push(row);
    else runs.push({ key: row.nonce, says, rows: [row] });
  }
  return runs;
}

function sentenceOf(rows: readonly Disclosure[], from: string, to: string): string {
  const row = rows[0];
  if (row === undefined) return '';
  const when = from === to ? `On ${from}` : `Between ${from} and ${to}`;
  const many = rows.length > 1;
  // A sign-in is not a send of nothing.
  if (row.kind === 'sign-in') {
    return `${when} you signed in${many ? ` ${rows.length} times` : ''}. ` + 'Nothing about you was sent.';
  }
  const sent = row.sent.length === 0 ? 'nothing' : row.sent.map((one) => saysText(one.says)).join(', ');
  const declined = row.declined.length === 0 ? '' : `. You said no to: ${row.declined.join(', ')}`;
  return `${when} you sent${many ? ` the same thing ${rows.length} times` : ''}` + `: ${sent}${declined}`;
}

function KindMark({ row }: { readonly row: Disclosure }): ReactNode {
  if (row.kind === 'sign-in') return <StatusBadge tone="neutral">Signed in</StatusBadge>;
  return row.sent.length === 0 ? (
    <StatusBadge tone="neutral">Sent nothing</StatusBadge>
  ) : (
    <StatusBadge tone="accent">Sent</StatusBadge>
  );
}

function EventLine({ row }: { readonly row: Disclosure }): ReactNode {
  const on = day(row.at);
  const line = sentenceOf([row], on, on);
  return (
    <>
      <KindMark row={row} />
      {row.kind === 'sign-in' ? (
        <span data-sign-in-entry className="min-w-0 text-sm break-all">
          {line}
        </span>
      ) : (
        <span className="min-w-0 text-sm break-all">{line}</span>
      )}
    </>
  );
}

// A run shows as one line that opens; grouping never drops an entry.
function RunEntry({ run }: { readonly run: Run }): ReactNode {
  const first = run.rows[0];
  if (first === undefined) return null;
  if (run.rows.length === 1) {
    return (
      <li className="flex flex-wrap items-baseline gap-2" data-entries="1">
        <EventLine row={first} />
      </li>
    );
  }
  // The span does not depend on the order the entries were added in.
  const times = run.rows.map((row) => row.at);
  const line = sentenceOf(run.rows, day(Math.min(...times)), day(Math.max(...times)));
  return (
    <li data-entries={run.rows.length}>
      <details className="reveal">
        <summary>
          <span className="inline-flex flex-wrap items-baseline gap-2 align-middle">
            <KindMark row={first} />
            <span className="min-w-0 break-all">{line}</span>
          </span>
        </summary>
        <ul className="m-0 mt-2 flex list-none flex-col gap-1 border-l border-border py-0 pr-0 pl-3" data-run-entries>
          {run.rows.map((row) => (
            <li key={row.nonce} className="flex flex-wrap items-baseline gap-2">
              <EventLine row={row} />
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/** An address a site was shown: the one line there is of it, however often the site asked. */
function ShownLine({ line }: { readonly line: AddressShown }): ReactNode {
  const say = useText();
  const [first, last] = [day(line.first), day(line.last)];
  return (
    <li className="min-w-0 text-sm" data-address-shown>
      {say(first === last ? 'details.history.shown-once' : 'details.history.shown-again', { first, last })}{' '}
      <span className="font-mono break-all">{line.address}</span>
    </li>
  );
}

/** The record of what left this wallet. */
export function SentRecord({ profile }: { readonly profile: Profile }): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="What you have sent, and to whom"
      title="What you have sent, and to whom"
      description="What is sent, is sent. This is a record of what left this wallet, not a list of what anyone still holds, and not something this wallet can take back."
    >
      {profile.grants.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground" data-empty="grants">
          Nothing has been sent to anybody yet.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {profile.grants.map((grant) => (
            <li
              key={`${grant.recipient.origin}-${grant.subwallet}`}
              data-grant={grant.recipient.origin}
              className="rounded-md border border-border p-3"
            >
              <p className="m-0 text-base break-words text-foreground">{grant.recipient.name}</p>
              <p className="m-0 font-mono text-sm break-all text-muted-foreground">
                {`${grant.recipient.origin} · wallet ${grant.subwallet}`}
              </p>
              <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0" data-disclosures>
                {grant.disclosures.length === 0 && grant.shown === undefined && (
                  <li className="text-sm text-muted-foreground">Agreed, but nothing has been sent yet.</li>
                )}
                {grant.shown?.map((line) => (
                  <ShownLine key={line.address} line={line} />
                ))}
                {runsOf(grant.disclosures).map((run) => (
                  <RunEntry key={run.key} run={run} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={3}>
            What this wallet cannot do
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="m-0 text-sm text-muted-foreground">
            You cannot un-tell a company something. Anything above has already been given to them and they keep their
            own copy, which is normally what you want, because it is how they pay you. This wallet can stop sending them
            anything new; it cannot reach into their records.
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}
