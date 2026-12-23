/**
 * Sends what a development page reports (uncaught errors, rejections, console errors and warnings, failed fetches) to the
 * service, redacted, changing nothing the page does. Import it first: only what is evaluated after it is watched.
 */
import { redactSecrets } from 'vaults-core/core/redact-secrets.js';
import { SERVICE_PORT, WALLET_PORT } from 'vaults-core/core/service-address.js';

/** Where the service takes them; the web application's development server passes it on. */
export const SINK_PATH = '/api/dev/web-console';

/** The address a page posts to: the path alone, or the service's own from the wallet, whose server passes nothing on. */
export const sinkUrlFor = (pageHref: string): string => {
  try {
    const at = new URL(pageHref);
    if (at.port !== String(WALLET_PORT)) return SINK_PATH;
    at.host = `localhost:${SERVICE_PORT}`;
    return new URL(SINK_PATH, at).href;
  } catch {
    return SINK_PATH;
  }
};

/** One thing the browser said. */
export type SinkEntry = {
  /**
   * `error`, `rejection`, `console.error`, `console.warn` or `fetch`.
   */
  readonly level: string;
  readonly message: string;
  readonly stack?: string;
};

/** What a post carries: the page's address, and what it said. */
export type SinkPost = { readonly page: string; readonly entries: readonly SinkEntry[] };

/** What this module touches of a window: all of it is in a browser, and a test hands in its own. */
export interface SinkWindow {
  addEventListener(type: string, handler: (event: unknown) => void, capture?: boolean): void;
  fetch(...args: unknown[]): Promise<unknown>;
  readonly console: { error(...args: unknown[]): void; warn(...args: unknown[]): void };
  readonly location: { readonly href: string };
  setTimeout(fn: () => void, ms: number): unknown;
}

/** A field of a value of any shape, or undefined when it holds none by that name. */
const fieldOf = (value: unknown, name: string): unknown =>
  (typeof value === 'object' && value !== null) || typeof value === 'function' ? Reflect.get(value, name) : undefined;

/** How much of a refusal's body is kept beside its status: longer than the service's sentences, short of an error page. */
const BODY_CHARS = 300;

/** How many entries are held before a post is forced, and how many are kept. */
const FLUSH_AT = 40;
const QUEUE_CAP = 200;
/** Long enough that a burst of console noise is one post, short enough to be there. */
const FLUSH_AFTER_MS = 250;

/**
 * The reason out of a refusal's body, with the service's code for it in front.
 * Warning: redacted before it is cut, never after: a key cut in half is too short for the redactor to see.
 */
const reasonOf = (body: string): string => {
  let text = body;
  try {
    const parsed: unknown = JSON.parse(body);
    const [error, code] = [fieldOf(parsed, 'error'), fieldOf(parsed, 'code')];
    if (typeof error === 'string') text = typeof code === 'string' ? `[${code}] ${error}` : error;
  } catch {
    /* not JSON, so whatever arrived is what the service said */
  }
  return redactSecrets(text).slice(0, BODY_CHARS);
};

/** What an argument to `console.error` looks like as text. */
const asText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

/** The body of a response's copy, or null for an answer that cannot be copied. */
const bodyOfACopy = (response: unknown): Promise<unknown> | null => {
  const clone = fieldOf(response, 'clone');
  if (typeof clone !== 'function') return null;
  const copy: unknown = Reflect.apply(clone, response, []);
  const text = fieldOf(copy, 'text');
  return typeof text === 'function' ? Promise.resolve(Reflect.apply(text, copy, [])) : null;
};

/**
 * Installs the sink on a window.
 * @param post where each post goes; the service by default, through the `fetch` of before the wrapper goes on
 */
export const installErrorSink = (w: SinkWindow, post?: (body: SinkPost) => void): void => {
  /* Taken before the wrapper goes on, so a post that fails is not itself recorded, posted and failed again. */
  const originalFetch = w.fetch.bind(w);
  const originalError = w.console.error.bind(w.console);
  const originalWarn = w.console.warn.bind(w.console);

  const send =
    post ??
    ((body: SinkPost) => {
      try {
        void originalFetch(sinkUrlFor(w.location.href), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: true
        }).catch(() => undefined);
      } catch {
        /* nothing the page can do about it, and nothing it should see */
      }
    });

  let queue: SinkEntry[] = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (queue.length === 0) return;
    const entries = queue;
    queue = [];
    try {
      send({ page: w.location.href, entries });
    } catch {
      /* never the app's problem */
    }
  };

  /* A window that closes right after its last line (the wallet's action window does) sends what it holds as it goes. */
  try {
    w.addEventListener('pagehide', () => flush());
  } catch {
    /* never the app's problem */
  }

  const record = (level: string, message: unknown, stack?: unknown) => {
    try {
      if (queue.length >= QUEUE_CAP) return;
      queue.push({
        level,
        message: redactSecrets(asText(message)),
        ...(stack === undefined ? {} : { stack: redactSecrets(String(stack)) })
      });
      if (queue.length >= FLUSH_AT) {
        flush();
        return;
      }
      if (!scheduled) {
        scheduled = true;
        w.setTimeout(flush, FLUSH_AFTER_MS);
      }
    } catch {
      /* recording may never change what the app does */
    }
  };

  /* Capturing: a script that fails to load fires at its element and does not bubble, and leaves the page blank. */
  w.addEventListener(
    'error',
    (event) => {
      const target = fieldOf(event, 'target');
      const loaded = target === w ? undefined : fieldOf(target, 'src') || fieldOf(target, 'href');
      if (loaded) {
        record('resource', `failed to load — ${asText(loaded)}`);
        return;
      }
      const error = fieldOf(event, 'error');
      const file = fieldOf(event, 'filename');
      const [line, column] = [fieldOf(event, 'lineno') ?? '?', fieldOf(event, 'colno') ?? '?'];
      const where = file ? ` (${asText(file)}:${asText(line)}:${asText(column)})` : '';
      const said = asText(error ?? fieldOf(event, 'message') ?? 'unknown error');
      record('error', `${said}${where}`, fieldOf(error, 'stack'));
    },
    true
  );

  w.addEventListener('unhandledrejection', (event) => {
    const reason = fieldOf(event, 'reason');
    record('rejection', asText(reason ?? 'unknown rejection'), fieldOf(reason, 'stack'));
  });

  /* ---- the console, original always called ---- */
  w.console.error = (...args: unknown[]) => {
    record('console.error', args.map(asText).join(' '));
    originalError(...args);
  };
  w.console.warn = (...args: unknown[]) => {
    record('console.warn', args.map(asText).join(' '));
    originalWarn(...args);
  };

  /* The body is read from a clone and never awaited here: the caller's own stream is untouched and its answer not held up. */
  const keepTheReason = (response: unknown, line: string) => {
    try {
      const body = bodyOfACopy(response);
      if (body === null) {
        record('fetch', line);
        return;
      }
      void body.then(
        (text) => record('fetch', typeof text === 'string' && text !== '' ? `${line} — ${reasonOf(text)}` : line),
        () => record('fetch', line)
      );
    } catch {
      record('fetch', line);
    }
  };

  /* ---- failed fetches: the status, the path, the reason, response untouched ---- */
  w.fetch = async (...args: unknown[]) => {
    const url = asText(fieldOf(args[0], 'url') ?? args[0]);
    let response: unknown;
    try {
      response = await originalFetch(...args);
    } catch (failure) {
      record('fetch', `${asText(failure)} — ${url}`);
      /* Thrown again, so the caller still catches what it would have caught. */
      throw failure;
    }
    if (fieldOf(response, 'ok') === false) keepTheReason(response, `${asText(fieldOf(response, 'status'))} ${url}`);
    return response;
  };
};

/* Both are fixed when the page is built, and `DEV` is false in every production build, so none carries the sink. */
const ARMED = import.meta.env.DEV && import.meta.env.VITE_DEV_ERROR_SINK === '1';

if (ARMED) installErrorSink(window);
