/** The part of `CODES` naming the declarations of where a company's payments are proved and of its choice of service. */
export const SERVICE_CODES: Readonly<Record<string, string>> = {
  'apps/web/src/adapters/company-prover.ts#PROVER_PICK':
    "the three places a payment can be proved, by the wallet's word for each, compared and sent, never shown",
  'apps/web/src/adapters/company-prover.ts#PROVER_WHY':
    'why a choice of where payments are proved did not stand, one of a fixed set that a screen turns into its own words by key',
  'apps/web/src/adapters/company-prover.ts#WHY_OF_CODE':
    "the wallet's refusal codes for that choice, each to the page's code for it, read by the code and never shown",
  'apps/web/src/adapters/company-prover.ts#CODE':
    "the pattern of the wallet's refusal key for that choice, matched and never shown",
  'apps/web/src/adapters/company-prover.ts#PROVER_ACTED':
    'how a choice of where payments are proved ended, compared by the code',
  'apps/web/src/adapters/company-prover.ts#SECRET_ACTED': "how a vault's new secret ended, compared by the code",
  'apps/web/src/adapters/company-prover.ts#ALREADY_OPEN':
    "the wallet's refusal key for a change already open, compared and never shown",
  'apps/web/src/adapters/service-acts.ts#SERVICE_READ':
    "whether the company's choice of service was read, compared by the code",
  'apps/web/src/adapters/service-acts.ts#SERVICE_WHY':
    'why the wallet stopped a choice of service, one of a fixed set that a screen turns into its own words by key',
  'apps/web/src/adapters/service-acts.ts#WHY_OF_CODE':
    "the wallet's refusal codes for a choice of service, each to the page's code for it, read by the code and never shown",
  'apps/web/src/adapters/service-acts.ts#SERVICE_ACTED': 'how a choice of service ended, compared by the code',
  'apps/web/src/adapters/service-acts.ts#SERVICE_PROBLEM':
    'what is wrong with a choice of service asked of the page, one of a fixed set that a screen turns into its own words by key',
  'apps/web/src/adapters/service-acts.ts#SERVICE_CHOICE':
    "the three services a company can choose, by the wallet's word for each, compared and sent, never shown; each is shown by its key"
};
