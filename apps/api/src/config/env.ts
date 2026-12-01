import { z } from "zod";

/**
 * An optional secret, where "not set" and "set to nothing" mean the same thing.
 *
 * `z.string().min(1).optional()` is not enough, and the difference matters. A
 * secrets manager holds a key before it holds a value: someone creates
 * `GITHUB_APP_PRIVATE_KEY`, saves, and pastes the key in a moment later. That
 * intermediate state syncs an empty string, `optional()` only forgives
 * `undefined`, and the whole API refuses to boot on a variable nobody has
 * finished filling in.
 *
 * Since these values are synced to production and a save triggers a deploy,
 * that failure would take identity down with it. An empty value means the same
 * thing as an absent one: this instance has no GitHub App yet.
 */
const optionalSecret = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).optional(),
);

/**
 * An optional interval in whole milliseconds, where blank means unset.
 *
 * Zero is refused rather than read as "as fast as possible": that would be a
 * busy loop against somebody else's service, not a schedule.
 */
const optionalInterval = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.coerce.number().int().positive().optional(),
);

/** `https://host[:port]` and nothing after it. */
function isBareHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * The environment this service needs, validated once at boot.
 *
 * Every name here already appears in the repository's `.env.example`, which is
 * published in the self-hosting guide. Inventing a second spelling for a
 * variable somebody has already put in their `.env` is how a self-hoster ends
 * up debugging a working configuration.
 *
 * Validation is strict and happens at startup rather than at first use. A
 * missing signing key should stop the process, not surface as a broken sign-in
 * an hour later.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),

    /** Public origin of the API itself. OAuth callbacks are built from this. */
    KREDS_API_URL: z.string().url(),
    /** The marketing site. Not where a sign-in lands. */
    KREDS_URL: z.string().url(),
    /**
     * The product. Where a finished sign-in returns to, and the one origin
     * allowed to read a session, since it is the only thing that needs one.
     */
    KREDS_APP_URL: z.string().url(),

    /**
     * Session signing key.
     *
     * Thirty-two bytes because `.env.example` tells people to generate it with
     * `openssl rand -base64 32`, and a key shorter than that quietly weakens
     * every session the instance issues.
     */
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),

    DATABASE_URL: z.string().url(),

    /**
     * The OAuth App. Identifies the person signing in, and never touches code.
     *
     * Trimmed, unlike `AUTH_SECRET`. These two are sent to GitHub and compared
     * there byte for byte, so a value pasted into a dashboard with a trailing
     * newline fails every exchange with `incorrect_client_credentials` while
     * looking correct in the interface. `AUTH_SECRET` is only ever compared
     * against itself, so whitespace in it is harmless and trimming it would
     * invalidate every session already issued under the untrimmed key.
     */
    AUTH_GITHUB_ID: z.string().trim().min(1),
    AUTH_GITHUB_SECRET: z.string().trim().min(1),

    /**
     * Who answers "who are you" before Kreds' own OAuth App does.
     *
     * `github`, the default, is the flow every self-hosted instance has always
     * had: the browser goes straight to GitHub and this instance never talks to
     * anyone else (Law XII). `zitid` sends the person through a ZitID environment
     * first, and then still through Kreds' own OAuth App above, which is what
     * proves the GitHub identity and grants public-activity reading. That is
     * why `AUTH_GITHUB_*` stay required either way.
     */
    AUTH_PROVIDER: z.enum(["github", "zitid"]).default("github"),
    /**
     * The ZitID environment's auth base, e.g.
     * `https://auth.kreds.sh/e/<environmentId>/auth`. It is the `iss` of every
     * token the environment signs, and the base of every endpoint Kreds calls.
     * Required only when `AUTH_PROVIDER` is `zitid`.
     */
    ZITID_ISSUER: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() !== ""
          ? value.trim().replace(/\/+$/, "")
          : undefined,
      z.string().url().optional(),
    ),
    /** The `aud` of the environment's tokens: its environment id. */
    ZITID_AUDIENCE: optionalSecret,

    /**
     * The GitHub App. Answers "what is happening in your repositories", which is
     * a different grant from the OAuth App above and a different set of secrets.
     *
     * All three are optional, deliberately, and this is the one place in the
     * schema where something is. An instance with no App configured is a
     * legitimate state: it is every deployment before an admin has created one,
     * including a self-hoster following the guide in order. Making these
     * required would mean the API refuses to boot the moment this code ships,
     * taking identity down with it over a feature nobody has switched on yet.
     *
     * The webhook endpoint refuses clearly when they are missing, so the failure
     * lands on the one request that needs them instead of on the whole process.
     */
    GITHUB_APP_ID: optionalSecret,
    /**
     * The App's private key, in PEM.
     *
     * Accepted in three shapes because dashboards mangle newlines differently:
     * real newlines, literal `\n` escapes, or the whole PEM base64 encoded.
     * See `readPrivateKey`.
     */
    GITHUB_APP_PRIVATE_KEY: optionalSecret,
    GITHUB_WEBHOOK_SECRET: optionalSecret,

    /**
     * The key that seals delegated authorization tokens at rest.
     *
     * 32 bytes of base64. Optional, and an instance without it simply cannot use
     * the delegated-query ingestion path: webhooks keep working, and no token is
     * stored anywhere. That is better than generating one, which would change on
     * restart and silently orphan every stored authorization.
     */
    TOKEN_ENCRYPTION_KEY: optionalSecret,

    /**
     * Contribution Point allowances for contexts with no independent observer.
     *
     * 24: those caps "are operational policy and are not published", and this
     * repository is public, so they cannot ship in it. An instance that does not
     * set them awards nothing in unobserved contexts rather than awarding without
     * a bound (Law XIX).
     */
    UNOBSERVED_POINTS_PER_DAY: z.coerce.number().int().nonnegative().optional(),
    UNOBSERVED_POINTS_PER_MONTH: z.coerce.number().int().nonnegative().optional(),

    /**
     * How much provider traffic one user may cause.
     *
     * A04 moved this decision to Kreds. Under organization webhooks GitHub
     * decided how much arrived; under delegated query one account with several
     * thousand repositories would consume the whole allowance and starve
     * everybody else.
     */
    DELEGATED_QUERY_REQUESTS_PER_WINDOW: z.coerce.number().int().positive().default(60),
    DELEGATED_QUERY_WINDOW_MS: z.coerce.number().int().positive().default(900_000),

    /**
     * How often Kreds sweeps the users who opted in and asks GitHub for their
     * activity, in milliseconds.
     *
     * Optional, and unset means no polling at all: the opt-in still stores a
     * grant, and nothing reads with it until an operator chooses a cadence. The
     * scheduler says so once at startup rather than staying quietly idle. Blank
     * counts as unset, for the same secrets-manager reason as `optionalSecret`.
     */
    DELEGATED_QUERY_POLL_INTERVAL_MS: optionalInterval,

    /**
     * The Official Kreds Network, and the token it issued this instance.
     *
     * Both optional, and both or neither. Law XII: "Self-hosting does not require
     * Kreds Network participation." An instance without them runs exactly as it
     * always has, on `OfflineNetworkClient`, and says so once at startup naming
     * whichever is missing. The token is never logged, by that warning or by
     * anything else.
     */
    KREDS_NETWORK_URL: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().url().optional(),
    ),
    KREDS_NETWORK_TOKEN: optionalSecret,

    /**
     * How often Core offers the Network again what is still open: candidates it
     * never answered, and candidates it deferred. Milliseconds.
     *
     * Unset means no retry sweep, announced once at startup, for the same reason
     * an unset poll interval is.
     */
    KREDS_NETWORK_RETRY_INTERVAL_MS: optionalInterval,

    /**
     * ZitDevs Analytics, for identified product analytics on the hosted
     * instance. All three or none, and none is the default: a self-hosted
     * instance never talks to it (Law XII).
     *
     * With them set, a sign-in through ZitID registers the person's
     * pseudonymous Distinct ID and ZitID user id with the analytics website,
     * server to server. Nothing else about the account is sent.
     *
     * `ANALYTICS_ORIGIN` must be a bare https origin, because the token is a
     * bearer credential sent to it. `ANALYTICS_TOKEN` is the website's
     * `zap_` token, and a refusal never repeats it.
     */
    ANALYTICS_ORIGIN: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() !== ""
          ? value.trim().replace(/\/+$/, "")
          : undefined,
      z
        .string()
        .refine(isBareHttpsOrigin, "must be an https origin, with no path, query or fragment")
        .optional(),
    ),
    ANALYTICS_WEBSITE_ID: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().uuid("must be the website's UUID").optional(),
    ),
    ANALYTICS_TOKEN: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z
        .string()
        .trim()
        .regex(/^zap_[0-9a-f]{64}$/, "must be the website's zap_ token")
        .optional(),
    ),
  })
  .superRefine((env, context) => {
    const analytics = ["ANALYTICS_ORIGIN", "ANALYTICS_WEBSITE_ID", "ANALYTICS_TOKEN"] as const;
    const missing = analytics.filter((name) => env[name] === undefined);
    if (missing.length > 0 && missing.length < analytics.length) {
      for (const name of missing) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: "required when any ANALYTICS_ variable is set",
        });
      }
    }

    if (env.AUTH_PROVIDER !== "zitid") return;
    if (!env.ZITID_ISSUER) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ZITID_ISSUER"],
        message: "required when AUTH_PROVIDER is zitid",
      });
    } else if (env.NODE_ENV === "production" && !env.ZITID_ISSUER.startsWith("https://")) {
      // Kreds fetches the signing keys from the issuer. Over plain HTTP anyone
      // on the path could serve their own and sign whatever they liked.
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ZITID_ISSUER"],
        message: "must be https in production",
      });
    }
    if (!env.ZITID_AUDIENCE) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ZITID_AUDIENCE"],
        message: "required when AUTH_PROVIDER is zitid",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const problems = parsed.error.issues
    .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  throw new Error(`Invalid environment:\n${problems}\n\nSee .env.example for every variable.`);
}
