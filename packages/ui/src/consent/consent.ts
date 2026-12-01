/**
 * The cookie consent rules, kept free of React and of `window` so every one of
 * them can be tested in isolation.
 *
 * The choice is stored in first-party localStorage, not a cookie: nothing on
 * the server needs to read it, and a cookie would ride along on every request
 * for no reason. It is versioned, so a change to what we ask consent for can
 * ask everyone again by bumping `CONSENT_VERSION`.
 */

export const CONSENT_STORAGE_KEY = "kreds.consent";

/**
 * Bump when the banner starts asking for something new (another tool, another
 * purpose). Every stored choice from an older version is then ignored.
 */
export const CONSENT_VERSION = 1;

export type ConsentChoice = "granted" | "denied";

interface StoredConsent {
  readonly version: number;
  readonly analytics: ConsentChoice;
  readonly decidedAt: string;
}

export function serializeConsent(
  choice: ConsentChoice,
  decidedAt: Date,
  version: number = CONSENT_VERSION,
): string {
  const stored: StoredConsent = { version, analytics: choice, decidedAt: decidedAt.toISOString() };
  return JSON.stringify(stored);
}

/** The stored choice, or null when there is none for the current version. */
export function readConsent(
  raw: string | null,
  version: number = CONSENT_VERSION,
): ConsentChoice | null {
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Partial<Record<keyof StoredConsent, unknown>>;
  if (record.version !== version) return null;
  return record.analytics === "granted" || record.analytics === "denied" ? record.analytics : null;
}

export interface PrivacySignals {
  readonly globalPrivacyControl?: boolean;
  readonly doNotTrack?: string | null;
}

/**
 * Global Privacy Control or Do Not Track. Either one is an answer the visitor
 * already gave, so it counts as a rejection and the banner never asks.
 */
export function sendsPrivacySignal({ globalPrivacyControl, doNotTrack }: PrivacySignals): boolean {
  return globalPrivacyControl === true || doNotTrack === "1" || doNotTrack === "yes";
}

/** Exact hostname match. Previews and localhost never load Clarity. */
export function isClarityHost(hostname: string, hosts: readonly string[]): boolean {
  const normalised = hostname.toLowerCase();
  return hosts.some((host) => host.toLowerCase() === normalised);
}

export interface ConsentInputs {
  readonly stored: ConsentChoice | null;
  readonly privacySignal: boolean;
  readonly productionHost: boolean;
}

export interface ConsentDecision {
  readonly showBanner: boolean;
  readonly loadClarity: boolean;
  /** The effective choice, or null while the visitor has not answered. */
  readonly choice: ConsentChoice | null;
}

/**
 * What a page does on load.
 *
 * The banner still shows on a preview or on localhost, so it can be seen and
 * tested there; only the loading of Clarity is tied to the production host.
 */
export function resolveConsent({
  stored,
  privacySignal,
  productionHost,
}: ConsentInputs): ConsentDecision {
  if (privacySignal) return { showBanner: false, loadClarity: false, choice: "denied" };
  if (stored === null) return { showBanner: true, loadClarity: false, choice: null };
  return { showBanner: false, loadClarity: stored === "granted" && productionHost, choice: stored };
}
