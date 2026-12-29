// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatTimeAgo } from '../format/intl.js';
import { type PrivateAmount, privateAmount, type PublicAmount, publicAmount } from '../format/token-amount.js';
import { languagesFrom } from '../i18n/languages.js';
import * as kit from '../index.js';
import { KitProvider } from '../kit-provider.js';
import { Alert, AlertDescription } from './alert.js';
import { Amount, AmountFigureOnly } from './amount.js';
import { Balance } from './balance.js';
import { ComingSoon } from './coming-soon.js';
import { ConfirmInYourAccount } from './confirm-in-your-account.js';
import { CopyText } from './copy-text.js';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea
} from './input-group.js';
import { AmountState, PrivatePill } from './public-pill.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select.js';
import { Spinner } from './spinner.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.js';

afterEach(cleanup);

/* The tooltip's arrow measures itself with ResizeObserver, which a browser has and this test's page does not. */
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe(): void {
    /* nothing to measure */
  }
  unobserve(): void {
    /* nothing to measure */
  }
  disconnect(): void {
    /* nothing to measure */
  }
};

/* The application's own English file: the words below come from it, and from nothing in the kit. */
const EN: Readonly<Record<string, string>> = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/web/src/locales/en.json'), 'utf8')
);
const LANGUAGES = languagesFrom({ './locales/en.json': EN, './locales/de.json': {} });
const inKit = (ui: React.ReactNode, pick = 'en') =>
  render(
    <KitProvider languages={LANGUAGES} pick={pick}>
      {ui}
    </KitProvider>
  );

describe("an alert's text", () => {
  /* RED WHEN: the text is balanced, which at phone width wraps it near 60% of the box and leaves the rest empty. */
  it('uses the full width of the box', () => {
    inKit(
      <Alert>
        <AlertDescription>One line of text.</AlertDescription>
      </Alert>
    );
    const text = screen.getByText('One line of text.');
    expect(text.className).toContain('text-pretty');
    expect(text.className).not.toContain('text-balance');
  });
});

describe('an amount', () => {
  /* RED WHEN: the figure loses a digit, is not written left to right, or a private amount carries the Public pill. */
  it('is exact, left to right, and private with no pill', () => {
    const { container } = inKit(
      <Amount value={privateAmount(12_345_678_901_234_567_890n, 6, 'tUSD')} kind="payment" />
    );
    const figure = container.querySelector('[data-slot=amount] > span[dir=ltr]');
    expect(figure?.textContent).toBe('12,345,678,901,234.56789 tUSD');
    expect(container.querySelector('[data-slot=public-pill]')).toBeNull();
  });

  /* RED WHEN: a public amount has no Public pill, the pill's words are not the English file's, its explanation cannot be opened by a tap, or a payment's pill says the balance wording. Nothing tells Amount it is public but the amount itself. */
  it('carries the Public pill when public, without being told, and explains it on a tap', async () => {
    const { container } = inKit(<Amount value={publicAmount(1n, 0, 'NIGHT')} kind="payment" />);
    expect(container.querySelector('[data-slot=amount]')?.getAttribute('data-visibility')).toBe('public');
    const pill = container.querySelector<HTMLElement>('[data-slot=public-pill]')!;
    expect(pill.textContent).toBe(EN['kit.public.label']);
    expect(screen.queryAllByText(EN['kit.public.explanation.payment']!)).toEqual([]);
    await act(async () => {
      fireEvent.click(pill);
    });
    expect(screen.queryAllByText(EN['kit.public.explanation.payment']!).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(EN['kit.public.explanation.balance']!)).toEqual([]);
  });

  /*
   * RED WHEN: a payment not made yet is explained as one made ("who received it"), one made as one to come, or one to
   * come in the balance wording.
   */
  it('explains a payment not made yet as one to come, and only that one', async () => {
    expect(
      new Set([
        EN['kit.public.explanation.toBePaid'],
        EN['kit.public.explanation.payment'],
        EN['kit.public.explanation.balance']
      ]).size
    ).toBe(3);
    const { container } = inKit(<Amount value={publicAmount(1n, 0, 'NIGHT')} kind="to-be-paid" />);
    await act(async () => {
      fireEvent.click(container.querySelector('[data-slot=public-pill]')!);
    });
    expect(screen.queryAllByText(EN['kit.public.explanation.toBePaid']!).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(EN['kit.public.explanation.payment']!)).toEqual([]);
    expect(screen.queryAllByText(EN['kit.public.explanation.balance']!)).toEqual([]);
    cleanup();
    const made = inKit(<Amount value={publicAmount(1n, 0, 'NIGHT')} kind="payment" />);
    await act(async () => {
      fireEvent.click(made.container.querySelector('[data-slot=public-pill]')!);
    });
    expect(screen.queryAllByText(EN['kit.public.explanation.toBePaid']!)).toEqual([]);
  });

  /* RED WHEN: the language is not the one shown, so every language gets English grouping. */
  it('is written in the language shown', () => {
    const { container } = inKit(<Amount value={privateAmount(1_234_500n, 2, 'tUSD')} kind="payment" />, 'de');
    expect(container.querySelector('span[dir=ltr]')?.textContent).toBe('12.345 tUSD');
  });

  /* RED WHEN: a bare bigint or a number can be shown as an amount, an amount can be told its visibility, or an amount, private or public, can be shown without saying whether it is a payment or a balance. */
  it('cannot be shown unless it was made as an amount, and says whether it is a payment or a balance', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // @ts-expect-error an amount is made by publicAmount or privateAmount, never a bare bigint
    expect(() => inKit(<Amount value={1n} kind="payment" />)).toThrow(
      /made by publicAmount or privateAmount, and this is a value of type bigint/
    );
    // @ts-expect-error nor a number
    expect(() => inKit(<Amount value={1} kind="payment" />)).toThrow(
      /made by publicAmount or privateAmount, and this is a value of type number/
    );
    // @ts-expect-error whether an amount is public is read from it, and is never passed in
    inKit(<Amount value={privateAmount(1n, 0, 'tUSD')} visibility="public" kind="payment" />);
    // @ts-expect-error whether it is a payment or a balance is required, so the pill never guesses what public means
    expect(() => inKit(<Amount value={publicAmount(1n, 0, 'tUSD')} />)).toThrow(
      /a payment, a payment to be made or a balance, and this one is undefined/
    );
    // @ts-expect-error and on a private amount too
    expect(() => inKit(<Amount value={privateAmount(1n, 0, 'tUSD')} />)).toThrow(
      /a payment, a payment to be made or a balance, and this one is undefined/
    );
    vi.restoreAllMocks();
  });

  /*
   * RED WHEN: an amount or a balance takes a class from a screen, which could hide the Public pill inside it. Each line
   * is an error the typecheck must report.
   */
  it('takes no class from a screen', () => {
    // @ts-expect-error an amount takes no class
    inKit(<Amount value={privateAmount(1n, 0, 'tUSD')} kind="payment" className="x" />);
    // @ts-expect-error nor does a balance
    inKit(<Balance private={privateAmount(1n, 0, 'tUSD')} public={publicAmount(1n, 0, 'tUSD')} className="x" />);
  });

  /* RED WHEN: a value told it is public, or dressed as one, is shown as public: the pill is written only for an amount made public. */
  it('is public only when made public', () => {
    const { container } = inKit(
      <Amount value={privateAmount(1n, 0, 'tUSD')} {...{ visibility: 'public' }} kind="payment" />
    );
    expect(container.querySelector('[data-slot=public-pill]')).toBeNull();
    expect(container.querySelector('[data-slot=amount]')?.getAttribute('data-visibility')).toBe('private');
  });
});

describe('an amount anywhere but in Amount', () => {
  /*
   * RED WHEN: an amount written straight into a screen, as a child, an attribute or text, reaches the page as its digits,
   * a figure with no decimals and no Public pill, where the page should stop.
   */
  it('cannot reach the page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const amount = privateAmount(12_345_678_901_234_567_890n, 6, 'tUSD');
    // @ts-expect-error an amount is not something React can show
    expect(() => inKit(<span>{amount}</span>)).toThrow(/Objects are not valid as a React child/);
    // @ts-expect-error nor inside a list of children
    expect(() => inKit(<p>{[amount]}</p>)).toThrow(/Objects are not valid as a React child/);
    // @ts-expect-error nor as the value of an attribute
    expect(() => inKit(<span title={amount} />)).toThrow(/shown only by Amount/);
    // @ts-expect-error nor made into text
    expect(() => inKit(<span>{''.concat(amount)}</span>)).toThrow(/shown only by Amount/);
    expect(document.body.textContent).not.toContain('12345678901234567890');
    vi.restoreAllMocks();
  });
});

describe('an amount in a table that says its asset and state in columns of their own', () => {
  /* RED WHEN: the figure alone loses a digit, repeats the token's symbol, carries a pill, or is not written left to right. */
  it('writes the figure alone, exact, with no symbol and no pill', () => {
    const { container } = inKit(<AmountFigureOnly value={publicAmount(120_123_100n, 5, 'NIGHT')} />);
    const figure = container.querySelector('[data-slot=amount-figure]')!;
    expect(figure.textContent).toBe('1,201.231');
    expect(figure.getAttribute('dir')).toBe('ltr');
    expect(figure.getAttribute('data-visibility')).toBe('public');
    expect(container.querySelector('[data-slot=public-pill]')).toBeNull();
  });

  /* RED WHEN: the state is not read from the amount itself: a public amount without the Public pill and its explanation, or a private one without the Private pill. */
  it("says private or public from the amount, with the Public pill's explanation", async () => {
    const pub = inKit(<AmountState value={publicAmount(1n, 0, 'NIGHT')} kind="balance" />);
    expect(pub.container.querySelector('[data-slot=public-pill]')?.textContent).toBe(EN['kit.public.label']);
    await act(async () => {
      fireEvent.click(pub.container.querySelector('[data-slot=public-pill]')!);
    });
    expect(document.body.textContent).toContain(EN['kit.public.explanation.balance']);
    expect(document.body.textContent).not.toContain(EN['kit.public.explanation.payment']);
    expect(pub.container.querySelector('[data-slot=private-pill]')).toBeNull();
    cleanup();
    const priv = inKit(<AmountState value={privateAmount(1n, 0, 'NIGHT')} kind="balance" />);
    expect(priv.container.querySelector('[data-slot=private-pill]')?.textContent).toBe(EN['kit.balance.private']);
    expect(priv.container.querySelector('[data-slot=public-pill]')).toBeNull();
    cleanup();
    expect(inKit(<PrivatePill />).container.textContent).toBe(EN['kit.balance.private']);
  });
});

describe('how long ago', () => {
  /* RED WHEN: a time ago is said in the wrong unit, rounded up, as a time to come, or not in the language shown. */
  it('says seconds, minutes, hours and days ago, in the language shown', () => {
    const at = new Date('2026-09-29T10:00:00.000Z');
    const later = (ms: number) => new Date(at.getTime() + ms);
    expect(formatTimeAgo(at, at, 'en')).toBe('now');
    expect(formatTimeAgo(at, later(45_000), 'en')).toBe('45 seconds ago');
    expect(formatTimeAgo(at, later(6 * 60_000 + 59_000), 'en')).toBe('6 minutes ago');
    expect(formatTimeAgo(at, later(3 * 3_600_000), 'en')).toBe('3 hours ago');
    expect(formatTimeAgo(at, later(2 * 86_400_000), 'en')).toBe('2 days ago');
    expect(formatTimeAgo(at, later(-5_000), 'en')).toBe('now');
    expect(formatTimeAgo(at, later(6 * 60_000), 'de')).toBe('vor 6 Minuten');
  });
});

describe('a balance', () => {
  /*
   * RED WHEN: the two are added into one figure, the public line has no pill, the private line has one, or "Public" is on
   * the public line twice, as a label and as the pill.
   */
  it('shows private and public on two lines, never a total, and says Public once', () => {
    const { container } = inKit(
      <Balance private={privateAmount(150n, 2, 'tUSD')} public={publicAmount(25n, 2, 'tUSD')} />
    );
    const lines = [...container.querySelectorAll('dd')];
    expect(
      lines.map((d) => [
        d.querySelector('[data-visibility]')?.getAttribute('data-visibility') ?? d.getAttribute('data-visibility'),
        d.querySelector('span[dir=ltr]')?.textContent
      ])
    ).toEqual([
      ['private', '1.5 tUSD'],
      ['public', '0.25 tUSD']
    ]);
    expect(container.textContent).not.toContain('1.75');
    const labels = [...container.querySelectorAll('dt')];
    expect(labels[0]?.textContent).toBe(EN['kit.balance.private']);
    expect(labels.map((d) => d.querySelector('[data-slot=public-pill]') !== null)).toEqual([false, true]);
    expect(container.querySelectorAll('[data-slot=public-pill]').length).toBe(1);
    expect(container.textContent!.split(EN['kit.public.label']!).length - 1).toBe(1);
  });

  /*
   * RED WHEN: the public line of a balance explains itself as a payment, saying who received it and not that anyone can
   * see the account it is in.
   */
  it('explains its public line as a balance, not as a payment', async () => {
    const { container } = inKit(
      <Balance private={privateAmount(1n, 0, 'tUSD')} public={publicAmount(2n, 0, 'tUSD')} />
    );
    await act(async () => {
      fireEvent.click(container.querySelector<HTMLElement>('[data-slot=public-pill]')!);
    });
    expect(EN['kit.public.explanation.balance']).not.toBe(EN['kit.public.explanation.payment']);
    expect(screen.queryAllByText(EN['kit.public.explanation.balance']!).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(EN['kit.public.explanation.payment']!)).toEqual([]);
  });

  /*
   * RED WHEN: a public amount can be put on the private side or a private one on the public side, when typechecked or when
   * shown; or the balance grows a prop for a total.
   */
  it('takes a private amount on its private side and a public one on its public side, and no total', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const held: PrivateAmount = privateAmount(1n, 0, 'tUSD');
    const shown: PublicAmount = publicAmount(2n, 0, 'tUSD');
    // @ts-expect-error the two sides swapped do not typecheck
    expect(() => inKit(<Balance private={shown} public={held} />)).toThrow(
      /private amount on its private side and a public amount on its public side/
    );
    // @ts-expect-error nor a private amount on both sides
    expect(() => inKit(<Balance private={held} public={held} />)).toThrow(/public amount on its public side/);
    // @ts-expect-error nor a public amount on both sides
    expect(() => inKit(<Balance private={shown} public={shown} />)).toThrow(/private amount on its private side/);
    // @ts-expect-error there is no total
    inKit(<Balance private={held} public={shown} total={shown} />);
    vi.restoreAllMocks();
  });
});

describe('the Coming soon pill', () => {
  const explanation = 'An explanation given by the screen.';

  /* RED WHEN: the pill's words are not the English file's, it is not the theme's muted colour, or its explanation does not open on click and on hover. */
  it('reads Coming soon, in the muted colour, and explains itself on click or hover', async () => {
    inKit(<ComingSoon explanation={explanation} />);
    const pill = screen.getByRole('button', { name: EN['kit.comingSoon.label'] });
    expect(pill.className).toMatch(/\bbg-muted\b/);
    expect(pill.className).toMatch(/\btext-muted-foreground\b/);
    expect(screen.queryByText(explanation)).toBeNull();
    await act(async () => {
      fireEvent.click(pill);
    });
    expect(screen.getByText(explanation)).toBeTruthy();
    await act(async () => {
      fireEvent.click(pill);
    });
    expect(screen.queryByText(explanation)).toBeNull();
    await act(async () => {
      fireEvent.mouseEnter(pill);
    });
    expect(screen.getByText(explanation)).toBeTruthy();
  });
});

describe('the confirm step', () => {
  /* RED WHEN: its words are not the English file's, what is confirmed is not shown or not required, an answer is not reported, or it can be answered while busy. */
  it('asks, reports the answer, and waits while busy', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const summary = 'What the screen says is being confirmed.';
    // @ts-expect-error what is being confirmed is required, so no approval is asked for with nothing said about it
    void (<ConfirmInYourAccount onConfirm={onConfirm} onCancel={onCancel} />);
    const { rerender } = inKit(<ConfirmInYourAccount summary={summary} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('heading').textContent).toBe(EN['kit.confirm.title']);
    expect(screen.getByText(summary)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: EN['kit.confirm.confirm'] }));
    fireEvent.click(screen.getByRole('button', { name: EN['kit.confirm.cancel'] }));
    expect([onConfirm.mock.calls.length, onCancel.mock.calls.length]).toEqual([1, 1]);
    rerender(
      <KitProvider languages={LANGUAGES} pick="en">
        <ConfirmInYourAccount summary={summary} onConfirm={onConfirm} onCancel={onCancel} busy />
      </KitProvider>
    );
    for (const b of screen.getAllByRole('button')) expect(b.hasAttribute('disabled')).toBe(true);
  });
});

describe('the tabs across the top of a page', () => {
  /*
   * RED WHEN: the tabs are not a tab list the browser reads as one, the tab shown is not marked, a press or an arrow key
   * does not move to it, or more than the shown tab's panel is on the page.
   */
  it('are one tab list, mark the tab shown, and move by press and by arrow key', async () => {
    const { container } = inKit(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">first</TabsContent>
        <TabsContent value="b">second</TabsContent>
      </Tabs>
    );
    const list = container.querySelector<HTMLElement>('[data-slot=tabs-list]')!;
    expect(list.getAttribute('role')).toBe('tablist');
    const [a, b] = [...list.querySelectorAll<HTMLElement>('[data-slot=tabs-trigger]')];
    expect([a!.getAttribute('aria-selected'), b!.getAttribute('aria-selected')]).toEqual(['true', 'false']);
    expect(container.textContent).toContain('first');
    expect(container.textContent).not.toContain('second');
    await act(async () => {
      fireEvent.mouseDown(b!, { button: 0 });
    });
    expect(b!.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('second');
    b!.focus();
    await act(async () => {
      fireEvent.keyDown(b!, { key: 'ArrowLeft' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(a);
  });
});

describe('a spinner', () => {
  /* RED WHEN: the spinner says a word of its own instead of the one the application gives it, so it reads in English whatever language is shown. */
  it('is announced by the words it is given, and by none of its own', () => {
    const { container } = inKit(<Spinner aria-label={EN['accountTokens.waiting']!} />);
    const spinner = container.querySelector('[data-slot=spinner]')!;
    expect(spinner.getAttribute('role')).toBe('status');
    expect(spinner.getAttribute('aria-label')).toBe(EN['accountTokens.waiting']);
    const german = inKit(<Spinner aria-label="Warten" />, 'de');
    expect(german.container.querySelector('[data-slot=spinner]')!.getAttribute('aria-label')).toBe('Warten');
    expect(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'spinner.tsx'), 'utf8')).not.toMatch(
      /aria-label\s*=\s*["']/
    );
  });

  /* RED WHEN: the spinner turns for a person who asked their device for less motion. */
  it('keeps still for a person who asked for less motion', () => {
    const { container } = inKit(<Spinner aria-label={EN['accountTokens.waiting']!} />);
    expect(container.querySelector('[data-slot=spinner]')!.getAttribute('class')).toContain(
      'motion-reduce:animate-none'
    );
  });
});

describe('an input group', () => {
  /* RED WHEN: pressing the empty part of a group beside the field does not put the cursor in the field, or pressing a button in the group steals the focus for the field. */
  it('puts the cursor in its field when its edge is pressed, but not when a button in it is', () => {
    const pressed = vi.fn();
    const { container } = inKit(
      <InputGroup>
        <InputGroupInput aria-label="amount" />
        <InputGroupAddon align="inline-end">
          <InputGroupText>unit</InputGroupText>
          <InputGroupButton onClick={pressed}>x</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    );
    const field = container.querySelector('input')!;
    const addon = container.querySelector('[data-slot=input-group-addon]')!;
    fireEvent.click(addon);
    expect(document.activeElement).toBe(field);
    field.blur();
    fireEvent.click(container.querySelector('button')!);
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(field);
  });

  /* RED WHEN: a group around a text area is drawn without its field being the group's control. */
  it('can hold a text area as its field', () => {
    const { container } = inKit(
      <InputGroup>
        <InputGroupTextarea aria-label="note" />
      </InputGroup>
    );
    expect(container.querySelector('[data-slot=input-group] textarea[data-slot=input-group-control]')).not.toBeNull();
  });
});

describe("the kit's index", () => {
  /* RED WHEN: Select, Checkbox, Table or the copy control is left out of the index, so a screen in the application cannot import it by the kit's name. */
  it('exports the select, the checkbox, the table and the copy control, each with its parts', () => {
    const names = [
      'Select',
      'SelectContent',
      'SelectGroup',
      'SelectItem',
      'SelectLabel',
      'SelectSeparator',
      'SelectTrigger',
      'SelectValue',
      'Checkbox',
      'Table',
      'TableBody',
      'TableCaption',
      'TableCell',
      'TableFooter',
      'TableHead',
      'TableHeader',
      'TableRow',
      'CopyText'
    ];
    expect(names.filter((n) => (kit as Record<string, unknown>)[n] === undefined)).toEqual([]);
  });
});

describe('the copy control', () => {
  const written: string[] = [];
  const setClipboard = () => {
    written.length = 0;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (t: string) => {
          written.push(t);
        })
      }
    });
  };
  const press = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
    });
  };

  /* RED WHEN: pressing the control writes anything but the text it was given, or shows the text it was given in a field that can be edited. */
  it('writes its text to the clipboard and shows it read-only', async () => {
    setClipboard();
    inKit(<CopyText text="https://x.test/join#a" label="Copy link" copied="Link copied" refused="Not copied" />);
    expect((screen.getByLabelText('Copy link') as HTMLInputElement).value).toBe('https://x.test/join#a');
    expect((screen.getByLabelText('Copy link') as HTMLInputElement).readOnly).toBe(true);
    await press();
    expect(written).toEqual(['https://x.test/join#a']);
  });

  /* RED WHEN: the control does not say copied after a press, does not go back after its timer, or does not go back when its text changes. */
  it('says copied, then goes back after its timer and when its text changes', async () => {
    setClipboard();
    vi.useFakeTimers();
    const view = inKit(<CopyText text="a" label="Copy link" copied="Link copied" refused="Not copied" />);
    await press();
    expect(screen.getByRole('button').textContent).toBe('Link copied');
    await act(async () => {
      vi.advanceTimersByTime(1599);
    });
    expect(screen.getByRole('button').textContent).toBe('Link copied');
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('button').textContent).toBe('Copy link');
    await press();
    view.rerender(
      <KitProvider languages={LANGUAGES} pick="en">
        <CopyText text="b" label="Copy link" copied="Link copied" refused="Not copied" />
      </KitProvider>
    );
    expect(screen.getByRole('button').textContent).toBe('Copy link');
    vi.useRealTimers();
  });

  /* RED WHEN: a timer is still running after the control is gone. */
  it('clears its timer when it is removed', async () => {
    setClipboard();
    vi.useFakeTimers();
    const view = inKit(<CopyText text="a" label="Copy link" copied="Link copied" refused="Not copied" />);
    await press();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  /* RED WHEN: a browser that would not copy (a refused permission, or no clipboard on a page that is not secure) leaves the control saying nothing or saying copied, or the message stays after the next press copies. */
  it('says so under the field when the browser would not copy, and not once a press copies', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {
          throw new Error('denied');
        })
      }
    });
    inKit(<CopyText text="a" label="Copy link" copied="Link copied" refused="Not copied" />);
    expect(screen.queryByRole('alert')).toBeNull();
    await press();
    expect(screen.getByRole('alert').textContent).toBe('Not copied');
    expect(screen.getByRole('button').textContent).toBe('Copy link');
    setClipboard();
    await press();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button').textContent).toBe('Link copied');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await press();
    expect(screen.getByRole('alert').textContent).toBe('Not copied');
  });
});

describe('a choice from a list', () => {
  /* RED WHEN: a list drawn again without the item chosen tells whoever drew it that the person chose nothing. */
  it('is never reported as an empty one when its list is drawn again', async () => {
    const heard = vi.fn();
    const drawn = (value: string, items: readonly string[]) => (
      <form>
        <Select value={value} onValueChange={heard}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((i) => (
              <SelectItem key={i} value={i}>
                {i}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </form>
    );
    const view = render(drawn('a', ['a', 'b']));
    await act(async () => undefined);
    for (const [value, items] of [
      ['', ['b']],
      ['b', ['b']],
      ['a', ['b']],
      ['', []]
    ] as const) {
      view.rerender(drawn(value, items));
      await act(async () => undefined);
    }
    expect(heard).not.toHaveBeenCalledWith('');
  });
});
