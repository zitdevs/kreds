/**
 * The Kreds domain model.
 *
 * Pure TypeScript: no framework, no database, no I/O, no dependencies. Every
 * type and function here can be exercised without starting a server, which is
 * the point, the economic rules are the part most worth testing and the least
 * worth coupling to a framework.
 *
 * Everything in this package is subordinate to the Kreds Economic Constitution.
 * Where a name, an invariant or a default appears below, the law that governs
 * it is cited at its definition. See the Economic Constitution at
 * docs.kreds.sh/economy/constitution.
 *
 * Three things are deliberately absent:
 *
 * - **Operational thresholds.** Credit limits, trust tiers, decay windows and
 *   detection heuristics are unpublished policy. They are loaded as versioned
 *   configuration, never compiled in (Law XV).
 * - **Stored balances.** There is no `balance` field on any account. Balances
 *   are derived from ledger entries (Law II).
 * - **Any path from points to KRED.** Not a guard that refuses one, no path
 *   at all (Law XXVI).
 */

export type { Brand } from "./primitives/brand.js";

export {
  fromDate,
  fromIso,
  isBefore,
  timestamp,
  toIso,
  type Timestamp,
} from "./primitives/time.js";

export {
  KREDBITS_PER_KRED,
  ZERO_KREDBITS,
  addKredbits,
  backingRatio,
  convertsExactly,
  formatKred,
  fromKred,
  kredbits,
  splitKredbits,
  subtractKredbits,
  takeFee,
  type BackingRatio,
  type Kredbits,
} from "./primitives/money.js";

export {
  ZERO_POINTS,
  awardPoints,
  invalidatePoints,
  points,
  type InvalidationReason,
  type Points,
} from "./primitives/points.js";

export {
  accountId,
  contributionId,
  currencyId,
  debtId,
  economyId,
  gitHubInstallationId,
  gitHubLogin,
  gitHubUserId,
  idempotencyKey,
  ledgerEntryId,
  organizationId,
  pullRequestId,
  receivableId,
  repositoryId,
  reviewFundId,
  reviewId,
  rulesVersion,
  seasonId,
  transactionId,
  treasuryId,
  userId,
  type AccountId,
  type ContributionId,
  type CurrencyId,
  type DebtId,
  type EconomyId,
  type GitHubInstallationId,
  type GitHubLogin,
  type GitHubUserId,
  type IdempotencyKey,
  type LedgerEntryId,
  type OrganizationId,
  type PullRequestId,
  type ReceivableId,
  type RepositoryId,
  type ReviewFundId,
  type ReviewId,
  type RulesVersion,
  type SeasonId,
  type TransactionId,
  type TreasuryId,
  type UserId,
} from "./primitives/ids.js";

export {
  ACTOR_TYPES,
  IDENTITY_STATUSES,
  canPerformVoluntaryEconomicAction,
  canReceiveVerifiedEarnings,
  canReceiveVoluntaryTransfer,
  earnsEconomicRewards,
  type ActorType,
  type GitHubIdentity,
  type IdentityStatus,
  type User,
} from "./identity/identity.js";

export { classifyActor, type GitHubActor } from "./identity/classify.js";

export {
  isProducingActivity,
  type Installation,
  type InstallationAccountType,
  type InstallationScope,
  type InstallationStatus,
} from "./github/installation.js";

export {
  isStructurallyIndependentReviewer,
  trustTierIsRepresentable,
  type EconomicEligibility,
  type Organization,
  type PullRequest,
  type Repository,
  type RepositoryTrustTier,
  type Review,
  type ReviewState,
} from "./github/github.js";

export {
  RELEVANCE_SIGNALS,
  SUGGESTED_REFERENCES,
  relevanceOf,
  type RelevanceReferences,
  type RelevanceSignals,
  type RepositoryRelevance,
  type SignalContribution,
} from "./github/relevance.js";

export {
  EVENT_STATUSES,
  buildIdempotencyKey,
  type DomainEvent,
  type DomainEventType,
  type EventStatus,
  type PullRequestClosed,
  type PullRequestMerged,
  type RepositoryConnected,
  type RepositoryDisconnected,
  type ReviewSubmitted,
} from "./events/domain-event.js";

export {
  type Contribution,
  type ContributionKind,
  type ContributionScore,
} from "./contribution/contribution.js";

export {
  UNOBSERVED,
  isHealthySize,
  pointsFor,
  score,
  type QualityResult,
  type Signal,
  type SizeBands,
  type Unobserved,
} from "./contribution/quality.js";

export {
  holdsOfficialKred,
  mayIssueOfficialKred,
  type Currency,
  type CurrencyType,
  type Economy,
  type EconomyType,
} from "./economy/economy.js";

export {
  FUNDING_WATERFALL,
  type Account,
  type AccountType,
  type FundingSource,
  type ReviewFund,
  type ReviewLiabilityMode,
  type Treasury,
} from "./economy/account.js";

export {
  derivePosition,
  netPosition,
  type EconomicPosition,
  type NetPosition,
  type PositionSources,
} from "./economy/position.js";

export {
  ALL_OBSERVABLE,
  due,
  hasSettled,
  lockedInTheDark,
  settlementWindow,
  settlesAt,
  type Observability,
  type ObservabilityLookup,
  type SettlementWindow,
} from "./economy/settlement.js";

export {
  evaluateEligibility,
  qualifiesWithoutReview,
  repositoryContextOf,
  trustBandFor,
  type EligibilityInput,
  type EligibilityReason,
  type EligibilityResult,
  type MatrixOutcome,
  type MatrixRow,
  type RepositoryContext,
  type TrustBand,
} from "./economy/eligibility.js";

export {
  MOVES_NO_KRED,
  TRANSACTION_TYPES,
  entry,
  transaction,
  type EntryDirection,
  type EntrySourceType,
  type EntryStatus,
  type LedgerEntry,
  type Transaction,
  type TransactionType,
} from "./ledger/ledger.js";

export {
  claimsToExpire,
  ExpiryNotConfiguredError,
  inSettlementOrder,
  isOutstanding,
  outstandingOn,
  totalDebt,
  totalOutstanding,
  type ClaimExpiry,
  type Debt,
  type DebtScope,
  type Receivable,
  type ReceivableStatus,
} from "./claims/claims.js";

export {
  isSeasonActive,
  versionInForceAt,
  type Policy,
  type PolicyVersion,
  type Season,
} from "./policy/policy.js";

export {
  MAXIMUM_SUPPLY,
  SUPPLY_TERMS,
  reconcileSupply,
  type SupplyInputs,
  type SupplyReconciliation,
} from "./invariants/supply.js";

export {
  CLIENT_ROLES,
  ClientOriginatedEvidenceError,
  factKey,
  INGESTION_MODES,
  provenance,
  type ClientRole,
  type IngestionMode,
  type Provenance,
} from "./access/provenance.js";

export {
  FeatureRequiresOrganizationError,
  isAvailable,
  landingFor,
  ORGANIZATION_ONLY_FEATURES,
  PERSONAL_FEATURES,
  POSITION_SCOPES,
  requireFeature,
  type EventContext,
  type Feature,
  type Landing,
  type OrganizationOnlyFeature,
  type PersonalFeature,
  type PositionScope,
} from "./access/scope.js";

export {
  BindingNotVerifiedError,
  assertForwardOnly,
  decideBinding,
  isWithinBinding,
  RetroactiveScopeError,
  requireVerifiedAuthority,
  type BindingDecision,
  type BindingEvidence,
  type BindingRefusal,
  type OrganizationGrant,
} from "./access/binding.js";

export {
  assertMayBeCharged,
  consentingAuthorityFor,
  NoConsentingContextError,
  NO_SHARED_FUNDING,
  routeLiability,
  type ChargeContext,
  type ConsentingAuthority,
  type FundingAvailable,
  type LiabilityDecision,
  type LiabilityRoute,
} from "./access/consent.js";

export {
  ACTIVITY_CONSENT_KINDS,
  CURRENT_ACTIVITY_CONSENT,
  PRIVATE_ACTIVITY_CONSENT,
  PUBLIC_ACTIVITY_CONSENT,
  publishedActivityConsent,
  type ActivityConsentKind,
  type ActivityConsentTerms,
} from "./access/activity-consent.js";

export {
  capUnobserved,
  NOBODY_OBSERVED,
  OBSERVED_BY_REPOSITORY_HISTORY,
  NO_UNOBSERVED_ALLOWANCE,
  unobservedCaps,
  UnobservedCapsNotConfiguredError,
  wasObserved,
  type CappedAward,
  type CapReason,
  type ObservationContext,
  type UnobservedCaps,
  type UnobservedTally,
} from "./access/observation.js";

export {
  ANALYTICS_DISTINCT_ID_MAX_LENGTH,
  deriveAnalyticsDistinctId,
  isAnalyticsDistinctId,
  type Sha256,
} from "./analytics/distinct-id.js";
