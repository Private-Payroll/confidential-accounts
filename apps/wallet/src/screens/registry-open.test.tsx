// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { REGISTRY, registryOf } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import type { AttributeDefinition } from 'midnight-identity/profile/definition';
import { define } from 'midnight-identity/profile/definition';
import { verify } from 'midnight-identity/profile/disclosure';
import { emptyProfile, recordIssued, selfAssert } from 'midnight-identity/profile/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { disclosureIn, messageFrom } from '../testing/a-message.js';
import { aBrowserWith, aLineKeptFor, keepDetails } from '../testing/open-wallet.js';
import { Approve } from './approve.js';
import { ProfileScreen } from './profile.js';

/** Adding a detail is adding an entry. The registry here holds two that no screen has heard of, an issued one among
 * them, and is handed to the real screens as it is. */

const THROWAWAY: AttributeDefinition = define({
  name: 'sanctions-status',
  version: 1,
  source: 'stated',
  validate: {
    of: 'enum',
    members: [
      { value: 'not-listed', label: 'Not on any list' },
      { value: 'listed', label: 'On a list' },
      { value: 'inconclusive', label: 'Could not be determined' }
    ]
  },
  selfAssertable: false,
  acceptedIssuers: ['a-checking-service'],
  multiple: false,
  sensitivity: 'sensitive',
  render: {
    label: 'Sanctions status',
    hint: 'Whether a check found you on a sanctions list. Only a checker can say this.',
    abbreviate: 'middle'
  },
  provable: ['not-listed']
});

const EXTENDED = registryOf([...REGISTRY.all, THROWAWAY]);

/* The address-format codec runs on a Buffer, and jsdom has none — the same
 * two lines `balance.test.tsx` already carries, for the same reason. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);

const SECRET = secretFromWords(TEST_MNEMONIC);

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

const issued = (expiresAt: number | null) => ({
  by: 'issuer' as const,
  issuer: 'a-checking-service',
  signature: 'ab12',
  issuedAt: NOW - 86_400_000,
  expiresAt,
  reachableAt: 'https://a-checking-service.example/again'
});

describe('the shipped registry does not know it, and that is the baseline', () => {
  it('nothing outside this file has heard of it', () => {
    expect(REGISTRY.knows('sanctions-status')).toBe(false);
    expect(EXTENDED.knows('sanctions-status')).toBe(true);
    expect(EXTENDED.all).toHaveLength(REGISTRY.all.length + 1);
  });
});

describe('the FORM gets it right with no line changed in the form', () => {
  it("shows the entry's own label and hint", async () => {
    render(<ProfileScreen secret={SECRET} registry={EXTENDED} />);
    await screen.findByText('Sanctions status');
    expect(
      screen.getByText('Whether a check found you on a sanctions list. Only a checker can say this.')
    ).toBeTruthy();
  });

  it('OFFERS NO FIELD, because the entry says a person may not state it', async () => {
    render(<ProfileScreen secret={SECRET} registry={EXTENDED} />);
    await screen.findByText('Sanctions status');
    /* The form has no idea WHY. It reads `selfAssertable`. */
    expect(document.querySelector('[data-add="sanctions-status"]')).toBeNull();
    expect(document.querySelector('[data-issued-only="sanctions-status"]')).not.toBeNull();
    /* And the shipped ones, which ARE self-assertable, still have theirs. */
    expect(document.querySelector('[data-add="given-name"]')).not.toBeNull();
  });

  it('a shipped attribute still renders a TEXT field and an enum would render a select', async () => {
    /* The form chooses by the kind of rule, so an entry it has never seen needs no new arm. */
    const selfAssertableEnum = registryOf([
      ...REGISTRY.all,
      define({
        ...THROWAWAY,
        name: 'a-self-enum',
        selfAssertable: true,
        render: { label: 'A self enum', hint: '', abbreviate: 'none' }
      })
    ]);
    render(<ProfileScreen secret={SECRET} registry={selfAssertableEnum} />);
    await waitFor(() => {
      if (!document.querySelector('[data-add="a-self-enum"]')) throw new Error('waiting');
    });
    expect(document.querySelector('[data-add="a-self-enum"] [data-kind="enum"]')).not.toBeNull();
    expect(document.querySelector('[data-add="given-name"] [data-kind="text"]')).not.toBeNull();
  });
});

describe('the ISSUER path, exercised before any issuer exists', () => {
  it('a CLAIM about it is held, with no value invented for the attribute', async () => {
    const profile = recordIssued(
      emptyProfile(NOW),
      EXTENDED,
      'sanctions-status',
      { of: 'predicate', predicate: 'not-listed', result: true },
      '',
      issued(NOW + 30 * 86_400_000),
      NOW
    );
    await keepDetails(SECRET, profile);
    render(<ProfileScreen secret={SECRET} registry={EXTENDED} />);

    await screen.findByText('not-listed: yes');
    /* an issued record NEVER appears without its date. */
    const mark = document.querySelector('[data-about="sanctions-status"] [data-provenance="issuer"]');
    expect(mark?.textContent).toContain('a-checking-service');
    expect(mark?.textContent).toContain('August 11, 2025');
    /* where to ask again, so decision 4 does not mean losing it for good. */
    expect(screen.getByText('https://a-checking-service.example/again')).toBeTruthy();
  });

  it('AND IT LOOKS NOTHING LIKE A SELF-ASSERTED ONE', async () => {
    let profile = recordIssued(
      emptyProfile(NOW),
      EXTENDED,
      'sanctions-status',
      { of: 'predicate', predicate: 'not-listed', result: true },
      '',
      issued(null),
      NOW
    );
    profile = selfAssert(profile, EXTENDED, 'given-name', 'Sarah', '', NOW);
    await keepDetails(SECRET, profile);
    render(<ProfileScreen secret={SECRET} registry={EXTENDED} />);

    await screen.findByText('Sarah');
    const self = document.querySelector('[data-about="given-name"] [data-provenance]');
    const other = document.querySelector('[data-about="sanctions-status"] [data-provenance]');
    expect(self?.getAttribute('data-provenance')).toBe('self');
    expect(other?.getAttribute('data-provenance')).toBe('issuer');
    expect(self?.textContent).toContain('Nobody has checked it');
  });

  it('a claim cannot be edited, and the screen says why', async () => {
    const profile = recordIssued(
      emptyProfile(NOW),
      EXTENDED,
      'sanctions-status',
      { of: 'predicate', predicate: 'not-listed', result: true },
      '',
      issued(null),
      NOW
    );
    await keepDetails(SECRET, profile);
    render(<ProfileScreen secret={SECRET} registry={EXTENDED} />);
    await screen.findByText('not-listed: yes');
    expect(screen.getByText(/There is no text in it to change/u)).toBeTruthy();
  });
});

describe('the APPROVAL SCREEN gets it right with no line changed in the approval screen', () => {
  const wire = (attribute: string) => ({
    schema: 'midnight-identity/disclosure-request/v1',
    requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
    purpose: 'To pay you.',
    wants: [{ attribute, required: true, reason: 'Our regulator makes us.' }],
    nonce: 'n1',
    expiresAt: NOW + 600_000
  });

  const openWith = (data: unknown, registry = EXTENDED) => {
    const sent: { message: unknown; target: string }[] = [];
    const opener = {
      postMessage: (message: unknown, target: string) => {
        sent.push({ message, target });
      }
    };
    const handlers: ((event: MessageEvent) => void)[] = [];
    const view: ChannelWindow = {
      opener: opener as ChannelWindow['opener'],
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => {
        /* torn down by cleanup */
      }
    };
    vi.stubEnv('VITE_APP_ORIGIN', 'https://payroll-a.example');
    render(
      <Approve
        identity={identity}
        secret={SECRET}
        registry={registry}
        view={view}
        now={() => NOW}
        embedder="https://payroll-a.example"
      />
    );
    for (const h of handlers) {
      h(messageFrom(opener, 'https://payroll-a.example', data));
    }
    return sent;
  };

  it('renders a row for it, labelled and marked sensitive, from the entry alone', async () => {
    const profile = recordIssued(
      emptyProfile(NOW),
      EXTENDED,
      'sanctions-status',
      { of: 'predicate', predicate: 'not-listed', result: true },
      '',
      issued(null),
      NOW
    );
    await keepDetails(SECRET, profile);
    openWith(wire('sanctions-status'));
    const row = await waitFor(() => {
      const found = document.querySelector('[data-row="sanctions-status"]');
      if (!found) throw new Error('no row yet');
      return found;
    });
    expect(row.getAttribute('data-sensitivity')).toBe('sensitive');
    expect(row.getAttribute('data-required')).toBe('yes');
    expect(row.textContent).toContain('Sanctions status');
    expect(row.textContent).toContain('Our regulator makes us.');
  });

  it('OFFERS NO WAY TO TYPE IT IN, because the entry says so', async () => {
    openWith(wire('sanctions-status'));
    await waitFor(() => {
      if (!document.querySelector('[data-row="sanctions-status"]')) throw new Error('waiting');
    });
    expect(document.querySelector('[data-fill="sanctions-status"]')).toBeNull();
    expect(screen.getByText(/not something you can state about yourself/u)).toBeTruthy();
  });

  it('THE WHOLE WAY THROUGH: the claim is chosen, signed, and VERIFIES', async () => {
    const profile = recordIssued(
      emptyProfile(NOW),
      EXTENDED,
      'sanctions-status',
      { of: 'predicate', predicate: 'not-listed', result: true },
      '',
      issued(NOW + 30 * 86_400_000),
      NOW
    );
    await keepDetails(SECRET, profile);
    const sent = openWith(wire('sanctions-status'));

    const option = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('[data-row="sanctions-status"] [data-option] input');
      if (!found) throw new Error('no option yet');
      return found;
    });
    fireEvent.click(option);
    /* The button is written in the OBSERVED origin's words now. The
     * same button, found where it is. */
    const written = aLineKeptFor(SECRET, 'https://payroll-a.example');
    fireEvent.click(screen.getByText('Send these to https://payroll-a.example'));

    await waitFor(() => {
      if (sent.length < 2) throw new Error('nothing answered yet');
    });
    await written();
    const response = sent[sent.length - 1]!;
    expect(response.target).toBe('https://payroll-a.example');

    const body = disclosureIn(sent);
    /* The claim crossed as a PREDICATE, with its issuer and its date, and
     * with no value invented for the attribute it is about. */
    expect(body.payload.disclosed).toHaveLength(1);
    expect(body.payload.disclosed[0]!.about).toBe('sanctions-status');
    expect(body.payload.disclosed[0]!.says).toEqual({ of: 'predicate', predicate: 'not-listed', result: true });
    expect(body.payload.disclosed[0]!.asserted).toMatchObject({
      by: 'issuer',
      issuer: 'a-checking-service'
    });

    /* And the recipient's own check passes — the same function the payroll
     * product will run. */
    expect(
      verify(body, {
        atOrigin: 'https://payroll-a.example',
        expectingNonce: 'n1',
        payingAddress: body.payload.address,
        networkId: NETWORK,
        now: NOW
      })
    ).toEqual({ ok: true });

    /* AND IS REFUSED AT A SECOND RECIPIENT. */
    expect(
      verify(body, {
        atOrigin: 'https://payroll-b.example',
        expectingNonce: 'n1',
        payingAddress: body.payload.address,
        networkId: NETWORK,
        now: NOW
      })
    ).toMatchObject({ ok: false, code: 'origin-mismatch' });
  });

  it('the SHIPPED registry shows the same name as unknown, and invents nothing', async () => {
    /* A name this wallet does not know gets a row that says so: it is not dropped, and it does not become a detail. */
    openWith(wire('sanctions-status'), REGISTRY);
    const row = await waitFor(() => {
      const found = document.querySelector('[data-row="sanctions-status"]');
      if (!found) throw new Error('no row yet');
      return found;
    });
    expect(row.hasAttribute('data-unknown')).toBe(true);
    expect(row.textContent).toContain('will not invent it');
    expect(REGISTRY.knows('sanctions-status')).toBe(false);
  });
});
