// The settings section about the recovery pieces.
import type { ReactNode } from 'react';
import { Button, Card, CardContent, Section } from 'vaults-ui';

import type { SecuredSetup } from '../accounts/pieces.js';
import { day, PieceRows } from '../components/piece-map.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert } from '../components/status.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';

function Security({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="Security"
      title="Security"
      description="Where the pieces that rebuild this account are, and when they were last proved."
    >
      <Card>
        <CardContent>{children}</CardContent>
      </Card>
    </Section>
  );
}

/** The full record of the recovery pieces. "Last proved" is a past fact, never a claim about today. */
export function Backup({
  setup,
  arrivedAt
}: {
  readonly setup: SecuredSetup | null;
  readonly arrivedAt: number | null;
}): ReactNode {
  if (setup === null) return <NoPieces arrivedAt={arrivedAt} />;

  return (
    <Security>
      <RowItems>
        <RowItem
          leading={<Glyph icon={GLYPH.secured} className="size-5 text-muted-foreground" />}
          title="How many pieces put it back"
          subtitle="The quorum, taken off the pieces themselves"
          trailing={
            <span className="font-medium">
              Any {setup.threshold} of {setup.pieces.length}
            </span>
          }
        />
        <RowItem
          leading={<Glyph icon={GLYPH.success} className="size-5 text-muted-foreground" />}
          title="Last proved"
          subtitle="The last time it was actually rebuilt from real pieces"
          trailing={<span className="font-medium">{day(setup.rebuiltAt)}</span>}
        />
      </RowItems>

      <p className="m-0 mt-3 text-xs text-muted-foreground">
        That is a dated past fact and nothing more. It is not a statement about today, and it is not the day the pieces
        were placed — it is the day the account was put back together from them and the result matched.
      </p>

      {setup.partial && (
        <StatusAlert
          tone="warning"
          role={null}
          className="mt-4"
          title="This list names only the pieces this browser has seen."
        >
          The record was written by a recovery, from the pieces that were actually fetched and used. There may be others
          placed elsewhere that this browser has never heard of, and their absence below says nothing about them.
        </StatusAlert>
      )}

      <PieceList setup={setup} />

      <OldSets older={setup.superseded} />

      <p className="m-0 mt-5">
        <Button asChild variant="outline">
          <a href={hrefOf('secure')}>Re-verify or cut a fresh set</a>
        </Button>
      </p>
    </Security>
  );
}

function NoPieces({ arrivedAt }: { readonly arrivedAt: number | null }): ReactNode {
  return (
    <Security>
      <p className="m-0 text-sm text-muted-foreground">
        {arrivedAt !== null
          ? 'This browser holds no record of any pieces. This account arrived here from ' +
            `another device on ${day(arrivedAt)}, and whether it is secured is written ` +
            'there rather than here — this browser cannot tell, and does not guess.'
          : 'This browser holds no record of any pieces. If nobody has cut this account ' +
            'into pieces and placed them, then losing this device loses the money in it, ' +
            'and nobody can put it back — including us.'}
      </p>
      <p className="m-0 mt-4">
        <Button asChild variant="default">
          <a href={hrefOf('secure')}>Cut this account into pieces</a>
        </Button>
      </p>
    </Security>
  );
}

function PieceList({ setup }: { readonly setup: SecuredSetup }): ReactNode {
  return (
    <>
      <h3 className="mt-5 mb-2 text-sm font-semibold text-foreground">Where the pieces are</h3>
      <PieceRows pieces={setup.pieces} />
      <p className="m-0 mt-3 text-xs text-muted-foreground">
        A piece that <em>cannot be checked</em> is not a piece that failed a check — paper cannot answer, ever, and that
        is its honest permanent answer. A piece that has <em>not yet been checked</em> is one that could be asked and
        has not been.
      </p>
    </>
  );
}

function OldSets({ older }: { readonly older: SecuredSetup['superseded'] }): ReactNode {
  return (
    <>
      {/* Cutting a fresh set adds a way in and never removes one. */}
      {older.length > 0 && (
        <StatusAlert
          tone="warning"
          role={null}
          className="mt-4"
          title={
            older.length === 1
              ? 'An earlier set was replaced, and its pieces still work.'
              : `${older.length} earlier sets were replaced, and their pieces still work.`
          }
        >
          <p className="m-0">
            Cutting a fresh set <strong>adds</strong> a way in and never removes one. The pieces below rebuild this
            account for as long as they exist, and nothing can switch them off.
          </p>
          {older.map((old) => (
            <p className="mt-2 mb-0 text-xs text-muted-foreground" key={old.supersededAt}>
              Replaced {day(old.supersededAt)} (any {old.threshold} of {old.pieces.length}):{' '}
              {old.pieces.map((piece) => piece.label).join('; ')}
            </p>
          ))}
        </StatusAlert>
      )}
    </>
  );
}
