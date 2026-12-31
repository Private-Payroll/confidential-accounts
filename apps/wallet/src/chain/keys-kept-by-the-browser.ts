/** One release's public key files, kept by the browser's own Cache Storage so that a proof downloads each once. Nothing a
 * person owns is in them, and whoever reads one checks it: a browser that keeps none changes only what is downloaded. */
import { StorageError, withinLimit } from 'midnight-identity/store';

const KEPT = 'proving-keys';

const isPage = (answer: Response): boolean => (answer.headers.get('content-type') ?? '').includes('text/html');

/** The files of one contract as one release certified them, by the hash of its manifest. */
export class KeysKept {
  readonly #contract: string;
  readonly #release: string;
  /** The files last answered from the browser and not from the host. */
  readonly #fromTheBrowser = new Set<string>();
  /** The files refused as kept here, which are not looked for again until the host's own is kept in their place. */
  readonly #refused = new Set<string>();
  /** The files being written down: a later ask for one is answered from here, so nobody waits for the write. */
  readonly #writing = new Map<string, { readonly whole: ArrayBuffer }>();
  #olderGone: Promise<void> | null = null;
  /** Set once the browser's store did not answer a read in its time: it is asked nothing more here. */
  #isSilent = false;

  constructor(contract: string, manifestHash: string) {
    this.#contract = `${KEPT}/${contract}/`;
    this.#release = this.#contract + manifestHash;
  }

  /** The file kept, read whole here: undefined where none is, its bytes cannot be read, or the browser does not answer in time. */
  async #whole(url: string): Promise<ArrayBuffer | undefined> {
    if (this.#isSilent) return undefined;
    try {
      return await withinLimit(this.#read(url));
    } catch (why) {
      // Only the download is longer for it: whoever asked reads the file from the host.
      if (why instanceof StorageError && why.code === 'held-up') this.#isSilent = true;
      return undefined;
    }
  }

  async #read(url: string): Promise<ArrayBuffer | undefined> {
    const cache = await caches.open(this.#release);
    return (await cache.match(url))?.arrayBuffer();
  }

  /** Changes what is kept, in its own time: nobody waits for it, and one that is slow or fails says nothing about a read. */
  async #change(change: (cache: Cache) => Promise<unknown>): Promise<void> {
    if (this.#isSilent) return;
    try {
      this.#olderGone ??= this.#dropOlder();
      await this.#olderGone;
      await change(await caches.open(this.#release));
    } catch {
      // What was not kept is downloaded again, and what was not dropped is refused again when it is read.
    }
  }

  async #dropOlder(): Promise<void> {
    const older = (await caches.keys()).filter((name) => name.startsWith(this.#contract) && name !== this.#release);
    await Promise.all(older.map((name) => caches.delete(name)));
  }

  /** Writes a file down for the next ask. One dropped before its write ended is taken out again after it. */
  #keep(url: string, whole: ArrayBuffer): void {
    const entry = { whole };
    this.#writing.set(url, entry);
    const isLatest = (): boolean => this.#writing.get(url) === entry;
    void this.#change(async (cache) => {
      await cache.put(url, new Response(whole));
      if (isLatest()) this.#refused.delete(url);
      else if (this.#refused.has(url)) await cache.delete(url);
    }).finally(() => {
      if (isLatest()) this.#writing.delete(url);
    });
  }

  /** A file from the browser, else from the host, which is asked whether one of its own that it kept has changed. */
  readonly read = async (asked: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = asked instanceof Request ? asked.url : String(asked);
    const kept = this.#writing.get(url)?.whole ?? (this.#refused.has(url) ? undefined : await this.#whole(url));
    if (kept !== undefined) {
      this.#fromTheBrowser.add(url);
      return new Response(kept);
    }
    this.#fromTheBrowser.delete(url);
    const answer = await fetch(url, { ...init, cache: 'no-cache' });
    if (answer.status !== 200 || isPage(answer)) return answer;
    const whole = await answer.arrayBuffer();
    this.#keep(url, whole);
    return new Response(whole);
  };

  /** Drops a file that was refused; answers whether it had come from the browser, so that the host may have a right one. */
  drop(url: string): boolean {
    this.#refused.add(url);
    this.#writing.delete(url);
    void this.#change((cache) => cache.delete(url));
    return this.#fromTheBrowser.delete(url);
  }
}
