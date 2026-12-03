/**
 * A company's proposals on the product's server: relayed, never opened. Each call is built and proved on a signer's
 * device; this server holds no viewing key or signer state, and checks what it can without a key before paying the fee.
 */
import express from 'express';

import { approvalRoutes } from './proposal-approval-routes.js';
import { chainCallRoutes } from './proposal-chain-call-routes.js';
import { closedRoutes } from './proposal-closed-routes.js';
import { raiseRoutes } from './proposal-raise-routes.js';
import { type ProposalRelayDeps, relaySteps } from './proposal-relay-steps.js';
import { withdrawalRoutes } from './proposal-withdrawal-routes.js';

export const proposalRelayRoutes = (deps: ProposalRelayDeps): express.Router => {
  const r = express.Router();
  const steps = relaySteps(deps);

  approvalRoutes(r, deps, steps);
  withdrawalRoutes(r, deps, steps);
  raiseRoutes(r, deps, steps);
  chainCallRoutes(r, deps, steps);
  closedRoutes(r, deps, steps);

  return r;
};
