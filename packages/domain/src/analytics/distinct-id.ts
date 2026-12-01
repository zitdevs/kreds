/**
 * The pseudonymous id a signed-in person carries in ZitDevs Analytics.
 *
 * Product analytics, not economics: nothing here is evidence of work, and no
 * analytics event can ever become one (Law XXXV).
 *
 * The browser only ever sees this value, never the ZitID user id it is derived
 * from. The API registers both with the analytics service, server to server,
 * so the profile can be named there without the browser holding an account
 * identifier.
 *
 * The digest is injected rather than imported, because the API hashes with
 * Node's `crypto` and a browser with Web Crypto, and this package does no I/O.
 */

/** The analytics service refuses a Distinct ID longer than this. */
export const ANALYTICS_DISTINCT_ID_MAX_LENGTH = 50;

export type Sha256 = (input: string) => Uint8Array | Promise<Uint8Array>;

const PREFIX = "kreds:";
/** Versioned, so a future derivation cannot collide with this one. */
const DOMAIN = "kreds-analytics-v1";
/** 20 bytes, 40 hex characters: 46 in all with the prefix. */
const DIGEST_BYTES = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISTINCT_ID = new RegExp(`^${PREFIX}[0-9a-f]{${DIGEST_BYTES * 2}}$`);

/**
 * @returns `kreds:` and the first 20 bytes, in hex, of SHA-256 over the
 * website id and the ZitID user id, domain separated. `null` when either is not
 * a UUID, so a malformed id never becomes somebody's profile.
 */
export async function deriveAnalyticsDistinctId(
  websiteId: string,
  zitidUserId: string,
  sha256: Sha256,
): Promise<string | null> {
  if (!UUID.test(websiteId) || !UUID.test(zitidUserId)) return null;

  const digest = await sha256(
    JSON.stringify([DOMAIN, websiteId.toLowerCase(), zitidUserId.toLowerCase()]),
  );
  const hex = Array.from(digest.slice(0, DIGEST_BYTES), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${PREFIX}${hex}`;
}

/** True only for a value `deriveAnalyticsDistinctId` could have produced. */
export function isAnalyticsDistinctId(value: unknown): value is string {
  return typeof value === "string" && DISTINCT_ID.test(value);
}
