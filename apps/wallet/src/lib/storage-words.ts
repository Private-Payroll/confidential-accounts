/** The words a person is told when the wallet's store refuses. */
import { StorageError } from 'midnight-identity/store';
import type { useText } from 'vaults-ui';

import { describeFailure } from './failure-text.js';

/** What a person is told of a failure: a refusal of the wallet's store in the screen's own words, by its code. */
export const whyIn = (say: ReturnType<typeof useText>, cause: unknown): string =>
  cause instanceof StorageError ? say(`store.${cause.code}.says`) : describeFailure(cause);
