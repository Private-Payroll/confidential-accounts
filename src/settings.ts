/** Every setting the service reads from its environment: its default, what it is for, and the example file they make. */
import { NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import { SERVICE_PORT } from 'vaults-core/core/service-address.js';
import { FEE_CEILING_SETTING } from 'vaults-core/midnight/fee-ceiling.js';
import { PAIR_NETWORK } from 'vaults-core/midnight/network.js';
import { z } from 'zod';

/** Where the fee payer answers. */
export const FEE_PAYER_URL_SETTING = 'MIDNIGHT_FEE_PAYER_URL';
/** The secret the fee payer expects. */
export const FEE_PAYER_SECRET_SETTING = 'MIDNIGHT_FEE_PAYER_SECRET';

/** The loopback port the fee payer answers on. The web process names the same one. */
export const FEE_PAYER_PORT_SETTING = 'MIDNIGHT_FEE_PAYER_PORT';
/** The file holding the seed of the wallet that pays, with no default: two processes paying from one wallet book the same coins. */
export const FEE_PAYER_SEED_SETTING = 'MIDNIGHT_FEE_PAYER_SEED_FILE';
/** The settings that name a login the service never holds: the schema owner's and the backup's. */
export const URLS_THE_SERVICE_NEVER_HOLDS = ['MIGRATION_DATABASE_URL', 'BACKUP_DATABASE_URL'] as const;
const [OWNER_URL_SETTING, BACKUP_URL_SETTING] = URLS_THE_SERVICE_NEVER_HOLDS;

/** Settings by name, as a process's environment holds them. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** What the example file says of a setting, besides its name and default. */
interface About {
  /** What it is for, a line at a time. */
  readonly says: readonly string[];
  /** The service does not start without it. */
  readonly required?: true;
  readonly secret?: true;
  /** What to write to turn on a setting that is off, shown commented out. */
  readonly shown?: string;
  /** The default in words, where the name itself would mean nothing to a reader. */
  readonly inWords?: string;
  /** Written as a line to fill in, though the service starts without it. */
  readonly toFillIn?: true;
  /** The service refuses to start while it holds this. */
  readonly refused?: true;
}

const about = z.registry<About>();
const text = (a: About) => z.string().optional().register(about, a);
const portOr = (port: number, a: About) => z.coerce.number().int().min(0).max(65535).default(port).register(about, a);
const on = (a: About) =>
  z
    .string()
    .optional()
    .transform((v) => v === '1')
    .register(about, { shown: '1', ...a });
/* The environment's reports go under logs/, in a file of this name. */
const report = (name: string, a: About) =>
  z
    .string()
    .default(`logs/${name}.txt`)
    .register(about, { inWords: 'a report under logs/', ...a });

const SERVE_FEE_PAYER_READS = "Set it in the script's environment: the script does not read this file.";
const FROM_THE_COMMAND =
  "Set it in the script's environment: of those scripts only scripts/serve-with-wallets.ts reads this file.";

const SETTINGS = z.object({
  DATABASE_URL: text({
    required: true,
    secret: true,
    says: [
      'The PostgreSQL database that keeps every company, session and sealed record: postgres://user:password@host:port/name.',
      'It holds one network and is stamped with it at the first start; apply every migration first with `npm run migrate`.',
      "This is the service's own login, made by provision_logins after the migrations. It must not own the tables or be a superuser."
    ]
  }),
  [OWNER_URL_SETTING]: text({
    refused: true,
    secret: true,
    says: [
      "The schema owner's url. It goes in .env.migration, which `npm run migrate` reads and the service never does."
    ]
  }),
  [BACKUP_URL_SETTING]: text({
    refused: true,
    secret: true,
    says: ["The backup login's url. It is never the service's to hold."]
  }),
  MIDNIGHT_PROVER_URL: text({
    required: true,
    says: [
      "The address of Midnight's proof server, such as http://localhost:6300. There is no default: a wrong guess would",
      'start and then fail at the first proof. The release to run is PROOF_SERVER_IMAGE in .github/checks/toolchain.mjs.'
    ]
  }),
  MIDNIGHT_NETWORK_ID: text({
    toFillIn: true,
    says: [
      `The Midnight network. Leave it empty for the one the wallet is built for, ${PAIR_NETWORK}; any other name stops the start,`,
      'because the network is part of every address the wallet and the service both write.'
    ]
  }),
  APP_ORIGIN: text({
    says: [
      'The origin the application is served from, such as https://app.example.com: the site a wallet signature must name.',
      'Without it nobody can sign in with a wallet. `npm run dev` sets it to the address it serves the application on.'
    ]
  }),
  WALLET_ORIGIN: text({
    says: [
      'The origin the wallet is served from. It must share a site with APP_ORIGIN, so one sign-in cookie reaches both.',
      '`npm run dev` sets it.'
    ]
  }),
  PORT: portOr(SERVICE_PORT, {
    says: [
      'The port the service listens on, on this machine only.',
      "The application's development server looks for the service on the default."
    ]
  }),
  TRUST_PROXY: text({
    says: [
      "What names the caller's address when a proxy stands in front: the proxy's own address, a range such as 10.0.0.0/8, or loopback.",
      'A bare number is read as an address, never as a count of proxies.',
      'Leave it unset with no proxy: a caller could then choose its own address and escape the limits on it.'
    ]
  }),
  [FEE_PAYER_URL_SETTING]: text({
    says: [
      "The fee payer that pays the network fee of the service's writes; without one the service only reads.",
      `https, or http on this machine. Set it with ${FEE_PAYER_SECRET_SETTING} or leave both unset.`
    ]
  }),
  [FEE_PAYER_SECRET_SETTING]: text({ secret: true, says: ['The secret the fee payer was started with.'] }),
  MIDNIGHT_PRIVATE_STATE_PASSWORD: text({
    secret: true,
    says: [
      'What encrypts the private state a write opens. A service that only reads does not need it.',
      'The service does not start with one the store would refuse as too weak, and says why.'
    ]
  }),
  MIDNIGHT_PARAMS_DIR: z
    .string()
    .default('.midnight/params')
    .register(about, { says: ['The folder the public proving parameters are kept in.'] }),
  MIDNIGHT_PARAM_SOURCE: text({
    says: ["The one address to fetch missing proving parameters from, in place of Midnight's own."]
  }),
  REFUSAL_LOG: report('REPORT-REFUSALS', { says: ['The file each refused request is written to, with its reason.'] }),
  WEB_CONSOLE_LOG: report('REPORT-WEB-CONSOLE', {
    says: ['The file a development page writes its errors to, when ALLOW_WEB_CONSOLE_SINK is on.']
  }),
  SERVE: z
    .string()
    .optional()
    .transform((v) => v !== '0')
    .register(about, { shown: '0', says: ['0 builds the service without listening, for a test.'] }),
  ALLOW_SIMULATED_COMPANY_ADDRESS: on({
    says: [
      'For development, and set by `npm run dev`: 1 lets a wallet open a company whose address no chain assigned.',
      'Never set it where real data is kept.'
    ]
  }),
  ALLOW_WEB_CONSOLE_SINK: on({
    says: [
      'For development, and set by `npm run dev`: 1 lets any page on this machine write to WEB_CONSOLE_LOG, signed in or not.'
    ]
  }),
  [FEE_CEILING_SETTING]: text({
    says: [
      'For the scripts that hold the wallet that pays: the most one transaction may spend, in SPECKs, digits only.',
      'They do not start without it.',
      FROM_THE_COMMAND
    ]
  }),
  MIDNIGHT_PROVER_PORT: portOr(6301, {
    says: [
      'For the scripts that hold a wallet: the port their own proof server answers on, on this machine.',
      FROM_THE_COMMAND
    ]
  }),
  [FEE_PAYER_PORT_SETTING]: text({
    says: [
      `For scripts/serve-fee-payer.ts, which does not start without it: the port it answers on, the one ${FEE_PAYER_URL_SETTING} names.`,
      SERVE_FEE_PAYER_READS
    ]
  }),
  [FEE_PAYER_SEED_SETTING]: text({
    says: [
      'For scripts/serve-fee-payer.ts, which does not start without it: the file holding the seed of the wallet that pays.',
      SERVE_FEE_PAYER_READS
    ]
  })
});

/* Fetched when it is used and never kept, so it is left out of what a process holds. */
const HELD = SETTINGS.omit({ MIDNIGHT_PRIVATE_STATE_PASSWORD: true });

/** The settings, parsed: each default filled in, a port a number and a switch true or false. */
export type Settings = z.output<typeof HELD>;

/* A blank value is an unset one, so a line copied from the example and left empty changes nothing. */
const given = (environment: Environment, name: string): string | undefined =>
  (environment[name]?.trim() ?? '') === '' ? undefined : environment[name];

/**
 * The settings `environment` holds, but for the private state password.
 * @param environment this process's own by default, as it is when this is called
 * @throws when a port is not one, naming its setting
 */
export function settingsFrom(environment: Environment = process.env): Settings {
  const read = HELD.safeParse(
    Object.fromEntries(Object.keys(HELD.shape).map((name) => [name, given(environment, name)]))
  );
  if (read.success) return read.data;
  /* A port is the only setting with a value that is refused here. */
  const names = [...new Set(read.error.issues.map((issue) => String(issue.path[0])))];
  throw new Error(`${names.join(' and ')} must be a port: a whole number from 0 to 65535. Nothing was started.`);
}

/** The private state password as this process's environment holds it now. */
export const privateStatePassword = (): string | undefined => given(process.env, 'MIDNIGHT_PRIVATE_STATE_PASSWORD');

/** The setting `environment` holds under a name only a network's record gives; this process's own by default. */
export const settingNamed = (name: string, environment: Environment = process.env): string | undefined =>
  environment[name];

const tokenSettingOf = (id: string) => networkRecord(id).endpoints?.projectToken?.setting ?? [];

/** The names network records give their project tokens. */
export const TOKEN_SETTINGS: ReadonlySet<string> = new Set(NETWORK_IDS.flatMap(tokenSettingOf));

const A_TOKEN: About = {
  required: true,
  secret: true,
  says: [
    `The project token ${PAIR_NETWORK} is reached with. packages/core/src/core/networks.json names the provider that issues it;`,
    "the wallet's build reads it from here too."
  ]
};

/* Each setting, the required ones first, with the value a process that names none is given. */
const described = (): (About & { readonly name: string; readonly unset: unknown })[] =>
  [
    ...Object.entries(SETTINGS.shape).map(([name, schema]) => {
      const said = about.get(schema);
      if (said === undefined) throw new Error(`${name} is a setting with nothing said of it.`);
      return { name, unset: schema.parse(undefined), ...said };
    }),
    ...[tokenSettingOf(PAIR_NETWORK)].flat().map((name) => ({ name, unset: undefined, ...A_TOKEN }))
  ].sort((a, b) => Number(b.required ?? false) - Number(a.required ?? false));

/** Every setting's name, in the order the example writes them. */
export const settingNames = (): string[] => described().map(({ name }) => name);

/** Why the service cannot start for want of a setting, naming every one it needs and does not have; empty when it has all. */
export function requiredSettingsMissing(environment: Environment = process.env): string {
  const missing = described().filter(({ name, required }) => required && given(environment, name) === undefined);
  if (missing.length === 0) return '';
  return (
    'The service cannot start, and nothing has been served.\n\n' +
    missing.map(({ name, says }) => `  ${name} is not set.\n${says.map((l) => `    ${l}\n`).join('')}\n`).join('') +
    `  Set ${missing.length === 1 ? 'it' : 'each'} in the environment or in .env, then start again.`
  );
}

const standing = ({ required, refused, secret, inWords, unset }: ReturnType<typeof described>[number]): string => {
  const need = refused ? 'Never here' : required ? 'Required' : 'Optional';
  const otherwise = inWords ?? (typeof unset === 'string' || typeof unset === 'number' ? unset : undefined);
  return `${need}${otherwise === undefined ? '' : `, ${otherwise} when unset`}${secret ? ', secret' : ''}.`;
};

/** The example settings file: every setting, whether it is required, its default and whether it is secret. */
export const exampleSettings = (): string =>
  [
    '# The settings of the service. Copy this file to .env and fill in what is required; keep .env out of the repository.',
    '# A name already set in the environment wins over the same name here. Put a value holding a # in quotes.',
    ...described().flatMap((s) => {
      const line = `${s.name}=${s.shown ?? (s.inWords === undefined ? (s.unset ?? '') : '')}`;
      return [
        '',
        `# ${s.name}: ${standing(s)}`,
        ...s.says.map((l) => `# ${l}`),
        ...(s.refused ? [] : [s.required || s.toFillIn ? line : `# ${line}`])
      ];
    }),
    ''
  ].join('\n');
