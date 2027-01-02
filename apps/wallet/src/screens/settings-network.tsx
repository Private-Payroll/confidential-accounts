// The settings section about the network and the hosts the wallet calls.
import type { ReactNode } from 'react';
import { Card, CardContent, Section } from 'vaults-ui';

import { loadTermsSeen } from '../chain/terms.js';
import { RowItem, RowItems } from '../components/rows.js';
import { INDEXER_HOST, NETWORK, NODE_RPC_URL } from '../config.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { day } from '../lib/day.js';
import { ORIGIN, RP_ID } from '../page-origin.js';

/** Read-only: a changeable network or indexer would put money or addresses at risk. */
export function NetworkAndHosts(): ReactNode {
  const terms = loadTermsSeen();
  return (
    <Section
      list={false}
      box={false}
      aria-label="Network and hosts"
      title="Network and hosts"
      description="What this wallet is connected to. All of it is fixed, and none of it is a preference."
    >
      <HostsCard />

      <TermsCard terms={terms} />

      <NetworkNotes />
    </Section>
  );
}

// Subtitles stay short because a row truncates them; the full sentences are in the notes below.
function HostsCard(): ReactNode {
  return (
    <Card>
      <CardContent>
        <RowItems>
          <RowItem
            leading={<Glyph icon={GLYPH.network} className="size-5 text-muted-foreground" />}
            title="Network"
            subtitle="Part of every address this wallet shows"
            trailing={<span className="font-mono">{NETWORK}</span>}
          />
          <RowItem
            title="Balances are read from"
            subtitle="When you ask, and at times by itself"
            trailing={<span className="font-mono break-all">{INDEXER_HOST}</span>}
          />
          <RowItem
            title="Payments are submitted through"
            subtitle="Only when you send"
            trailing={<span className="font-mono break-all">{new URL(NODE_RPC_URL).host}</span>}
          />
          <RowItem
            title="Proof key material comes from"
            subtitle="Checked against pinned fingerprints"
            trailing={<span className="font-mono break-all">{ORIGIN}</span>}
          />
          <RowItem
            leading={<Glyph icon={GLYPH.passkey} className="size-5 text-muted-foreground" />}
            title="Your passkeys are bound to"
            subtitle="It will not work from anywhere else"
            trailing={<span className="font-mono break-all">{RP_ID}</span>}
          />
        </RowItems>
      </CardContent>
    </Card>
  );
}

function TermsCard({ terms }: { readonly terms: ReturnType<typeof loadTermsSeen> }): ReactNode {
  return (
    <Card>
      <CardContent>
        <h3 className="m-0 mb-1 text-sm font-semibold text-foreground">The network’s terms</h3>
        {terms === null ? (
          <p className="m-0 text-sm text-muted-foreground">
            Not fetched yet. They are shown once, on the first real send screen, and the hash is recorded here then.
            Fetching them is a call to the indexer, which is why nothing does it before you ask to send.
          </p>
        ) : (
          <>
            <p className="m-0 text-sm text-muted-foreground">
              Shown in this browser on {day(terms.seenAt)}. The hash below is what the indexer reported for the document
              at that moment.
            </p>
            <p className="m-0 mt-2 font-mono text-xs break-all text-foreground">{terms.hash}</p>
            <p className="m-0 mt-2 text-sm">
              <a
                className="text-primary underline-offset-4 hover:underline"
                href={terms.url}
                target="_blank"
                rel="noreferrer noopener"
              >
                The terms document
              </a>
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function NetworkNotes(): ReactNode {
  return (
    <div className="max-w-prose text-xs text-muted-foreground">
      <p className="m-0">
        Whoever runs {INDEXER_HOST} learns each address this wallet asks it about. This wallet asks when you check a
        balance, pay or act for a company. It also asks by itself in two cases. After a wallet is brought back it looks
        for money in every account, so the indexer can tell that those addresses are one person&rsquo;s. After you pay
        it looks for how the payment ended. Sending dials the node. A payment from your own wallet is proved in this
        browser, with key files served by this wallet&rsquo;s own origin and checked against pinned fingerprints first.
        No third party is asked to prove it. A company payment is proved here too, unless your company chose a server.
        That server sees who is paid and how much.
      </p>
      <p className="mt-2 mb-0">
        There is no network switcher and no indexer field you can edit, and the reasons are different. The network name
        is part of every address this wallet prints, so a wallet showing one network while signing for another would be
        found out by somebody else&rsquo;s money. And an indexer you could point anywhere is an indexer whose operator
        is handed every address you own.
      </p>
    </div>
  );
}
