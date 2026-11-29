/**
 * The Kreds persistence layer.
 *
 * Rows go in, `@kreds/domain` types come out. Nothing above this package sees
 * a database row, and nothing inside it decides economic questions: the schema
 * records what the domain already established.
 */

export { createDatabase, ping, type Database, type DatabaseOptions } from "./client.js";
export {
  IdentityRepository,
  type Account,
  type ClaimResult,
  type GitHubProfile,
  type ZitidClaim,
  ZitidLinkConflictError,
} from "./repositories/identity-repository.js";
export {
  InstallationRepository,
  type InstallationAccount,
  type InstallationWithRepositories,
  type RepositoryInput,
} from "./repositories/installation-repository.js";
export {
  EventStore,
  type RawDelivery,
  type RecordedDelivery,
  type RecordedDomainEvent,
} from "./repositories/event-store.js";
export {
  ContributionLedger,
  type AwardInput,
  type AwardResult,
  type EntryCursor,
  type InvalidationTrigger,
  type OwnEntry,
  type OwnSummary,
  type LeaderboardCursor,
  type LeaderboardRow,
} from "./repositories/contribution-ledger.js";
export { InsufficientBalanceError, Ledger, type PostedTransaction } from "./repositories/ledger.js";
export { runMigrations } from "./migrate.js";
export * as schema from "./schema/index.js";
export { Positions, type PositionQuery } from "./repositories/positions.js";
export {
  Authorizations,
  AuthorizationRevokedError,
  RateBudgetExhaustedError,
  type GrantOptions,
  type PollCandidate,
  type RateBudget,
} from "./repositories/authorizations.js";
export {
  Consents,
  UnpublishedConsentError,
  type ActiveConsent,
  type ActiveConsents,
  type ConsentRecordInput,
} from "./repositories/consents.js";
export {
  redacted,
  TokenCipher,
  TokenDecryptionError,
  TokenKeyError,
  type SealedToken,
} from "./crypto/token-cipher.js";
export {
  NetworkSubmissions,
  type DueSubmission,
  type NetworkCandidateInput,
  type NetworkCandidateKind,
  type NetworkDecisionRecord,
  type NetworkSubmission,
  type NetworkSubmissionStatus,
} from "./repositories/network-submissions.js";
