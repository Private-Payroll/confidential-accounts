/**
 * A company's proposals on the product's server: kept and never opened, their standing read from the chain. Each call is
 * built and proved on a signer's device; this server holds no viewing key or signer state.
 */
import express from 'express';

import { closedRoutes } from './proposal-closed-routes.js';
import { raiseRoutes } from './proposal-raise-routes.js';
import { type ProposalRelayDeps, relaySteps } from './proposal-relay-steps.js';
import { withdrawalRoutes } from './proposal-withdrawal-routes.js';

export const proposalRelayRoutes = (deps: ProposalRelayDeps): express.Router => {
  const r = express.Router();
  const steps = relaySteps(deps);

  withdrawalRoutes(r, deps, steps);
  raiseRoutes(r, deps, steps);
  closedRoutes(r, deps, steps);

  return r;
};
