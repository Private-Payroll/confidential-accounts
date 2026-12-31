/** Holds what a browser loads before any page is opened to a number of bytes, and heavy packages out of it, as an application is built. */
/** One file of a build's output, as the bundler hands it to a plugin: a script, with what it imports, or anything else. */
export type BuiltFile =
  | {
      type: 'chunk';
      fileName: string;
      code: string;
      isEntry: boolean;
      imports: readonly string[];
      viteMetadata?: { importedCss?: ReadonlySet<string> };
      /** The source files it holds. */
      moduleIds?: readonly string[];
    }
  | { type: 'asset'; fileName: string; source: string | Uint8Array };

const bytesOf = (f: BuiltFile): number =>
  f.type === 'chunk'
    ? Buffer.byteLength(f.code)
    : typeof f.source === 'string'
      ? Buffer.byteLength(f.source)
      : f.source.length;

/** The files of the first download, and their size in bytes. */
export function firstDownloadOf(bundle: Readonly<Record<string, BuiltFile>>): { files: string[]; bytes: number } {
  const files = new Set<string>();
  const take = (name: string): void => {
    const f = bundle[name];
    if (f === undefined || files.has(name)) return;
    files.add(name);
    if (f.type !== 'chunk') return;
    for (const css of f.viteMetadata?.importedCss ?? []) take(css);
    for (const i of f.imports) take(i);
  };
  for (const f of Object.values(bundle)) if (f.type === 'chunk' && f.isEntry) take(f.fileName);
  return { files: [...files].sort(), bytes: [...files].reduce((n, name) => n + bytesOf(bundle[name]!), 0) };
}

/**
 * Whether a build file is a worker's script or WebAssembly, which the bundler hands over as an asset
 * and which loads only when the worker starts.
 */
export const isWorkers = (f: BuiltFile): boolean => f.type === 'asset' && /\.(m?js|wasm)$/.test(f.fileName);

/** Which of these packages have code in the first download, by name. */
function heldInTheFirst(bundle: Readonly<Record<string, BuiltFile>>, packages: readonly string[]): string[] {
  const modules = firstDownloadOf(bundle).files.flatMap((name) => {
    const f = bundle[name]!;
    return f.type === 'chunk' ? (f.moduleIds ?? []) : [];
  });
  return packages.filter((name) => modules.some((id) => id.includes(`/node_modules/${name}/`)));
}

/** What an application holds its first download to. */
interface FirstDownloadLimits {
  /** The most bytes it may be. */
  readonly budget: number;
  /** The most bytes any other file of the build may be: the bundler's own warning where none is said. */
  readonly fileLimit?: number;
  /** The packages that load later, in a worker or when they are asked for, and never with the page. */
  readonly keptOut?: readonly string[];
}

/** What stops the build: the first download over its budget or holding a package kept out of it, and each file over the
 * file limit, in bytes; a font and a worker's files are held to no file limit. */
export function overBudget(
  bundle: Readonly<Record<string, BuiltFile>>,
  { budget, fileLimit = Number.POSITIVE_INFINITY, keptOut = [] }: FirstDownloadLimits
): string[] {
  const over: string[] = [];
  const first = firstDownloadOf(bundle);
  if (first.bytes > budget)
    over.push(`the first download is ${first.bytes} bytes, over its budget of ${budget}: ${first.files.join(', ')}`);
  for (const name of heldInTheFirst(bundle, keptOut))
    over.push(`the first download holds ${name}, which is loaded in a worker or when it is asked for`);
  for (const f of Object.values(bundle))
    if (bytesOf(f) > fileLimit && !/\.woff2?$/.test(f.fileName) && !isWorkers(f))
      over.push(`${f.fileName} is ${bytesOf(f)} bytes, over the limit of ${fileLimit} for one file`);
  return over;
}

/** The bundler's plugin that stops a build over these limits, in the few parts of a plugin it has. */
interface BudgetPlugin {
  readonly name: string;
  readonly apply: 'build';
  readonly enforce: 'post';
  configResolved(config: { readonly build: { readonly chunkSizeWarningLimit: number } }): void;
  generateBundle(
    this: { error(message: string): never },
    options: unknown,
    bundle: Readonly<Record<string, BuiltFile>>
  ): void;
}

/** The plugin for these limits. */
export function firstDownloadBudget(limits: FirstDownloadLimits): BudgetPlugin {
  let ownLimit = 0;
  return {
    name: 'first-download-budget',
    apply: 'build',
    /* Counted as it is served, once every other plugin has written its part. */
    enforce: 'post',
    configResolved(c) {
      ownLimit = c.build.chunkSizeWarningLimit * 1000;
    },
    generateBundle(_options, bundle) {
      const over = overBudget(bundle, { fileLimit: ownLimit, ...limits });
      if (over.length > 0) this.error(over.join('\n'));
    }
  };
}
