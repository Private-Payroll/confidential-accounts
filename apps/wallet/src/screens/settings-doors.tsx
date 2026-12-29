// The settings sections that lead to other pages, or say what is not built.
import type { ReactNode } from 'react';
import { Card, CardContent, Section } from 'vaults-ui';

import { RowItem, RowItems } from '../components/rows.js';
import { StatusBadge } from '../components/status.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';

/** A door only: an input that accepted a contact and dropped it would be trusted later. */
export function AddressBookRow(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="Contacts"
      title="Contacts"
      description="The people you pay, so an address is never typed twice."
    >
      <Card>
        <CardContent>
          <RowItems>
            <RowItem
              href={hrefOf('address-book')}
              leading={<Glyph icon={GLYPH.contacts} className="size-5 text-muted-foreground" />}
              title="Manage your contacts"
              subtitle="One book shared across your wallets"
              trailing={<StatusBadge>Coming soon</StatusBadge>}
            />
          </RowItems>
          <p className="m-0 mt-3 text-xs text-muted-foreground">
            A name in it will help you <em>find</em> an address. It will never stand in place of one on the screen that
            approves a payment.
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

/** Doors to the saved details and to what a company asking for them sees. */
export function YourDetailsRow(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="My profile"
      title="My profile"
      description="Facts about you — your name, your email — that you can hand to a company that needs them."
    >
      <Card>
        <CardContent>
          <RowItems>
            <RowItem
              href={hrefOf('profile')}
              leading={<Glyph icon={GLYPH.contacts} className="size-5 text-muted-foreground" />}
              title="What this wallet holds about you"
              subtitle="Encrypted here, on no server of ours"
            />
            <RowItem
              href={hrefOf('approve')}
              leading={<Glyph icon={GLYPH.passkey} className="size-5 text-muted-foreground" />}
              title="When a company asks"
              subtitle="What the screen looks like, and what it will not promise"
            />
          </RowItems>
          <p className="m-0 mt-3 text-xs text-muted-foreground">
            Nothing leaves this wallet without you approving it, one detail at a time — and what is sent, is sent. This
            wallet can stop sending a company anything new. It cannot reach into their records and take anything back.
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

/** No link: there is no page behind it yet. */
export function AgentRow(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="The agent"
      title="The agent"
      description="Asking for something in words, and having it built for you to approve."
    >
      <Card>
        <CardContent>
          <RowItems>
            <RowItem
              leading={<Glyph icon={GLYPH.earn} className="size-5 text-muted-foreground" />}
              title="Bring your own provider and key"
              subtitle="Configured here, in a round of its own"
              trailing={<StatusBadge>Coming soon</StatusBadge>}
            />
          </RowItems>
          <p className="m-0 mt-3 text-xs text-muted-foreground">
            Two things are already settled about it. The key you paste is a bearer credential — whoever reads it can
            spend your inference budget — so it goes through this wallet&rsquo;s sealed storage rather than into the
            browser&rsquo;s ordinary storage. And the agent <strong>constructs</strong> payments; it never approves one.
            Everything it builds arrives at the same approval screen, with the same rows, as everything else.
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

export function AdvancedRow(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="Advanced"
      title="Advanced"
      description="The two things that are dangerous to look at, behind their own door."
    >
      <Card>
        <CardContent>
          <RowItems>
            <RowItem
              href={hrefOf('advanced')}
              leading={<Glyph icon={GLYPH.settings} className="size-5 text-muted-foreground" />}
              title="The recovery phrase, and your recovery key"
              subtitle="Anyone who reads the phrase owns the account"
              trailing={<StatusBadge>Coming soon</StatusBadge>}
            />
          </RowItems>
        </CardContent>
      </Card>
    </Section>
  );
}
