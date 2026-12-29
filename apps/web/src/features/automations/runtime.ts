/**
 * Deferred automation runtime schemas and response adapters so startup never bundles
 * `@alpacawork/contract/automation-program` until an automation read or trial write runs.
 */
export {
  automationPassViewSchema,
  automationProgramListResultSchema,
  automationProgramViewResultSchema,
  automationTrialReceiptSchema,
} from "@alpacawork/contract/automation-program";
export { toAutomation, toList } from "./adapt";
