import { describe, expect, it } from "vitest";

import { validateEnv } from "./env.js";

const REQUIRED = {
  KREDS_API_URL: "https://api.kreds.sh",
  KREDS_URL: "https://kreds.sh",
  KREDS_APP_URL: "https://app.kreds.sh",
  AUTH_SECRET: "a".repeat(32),
  DATABASE_URL: "postgres://kreds:kreds@localhost:5432/kreds",
  AUTH_GITHUB_ID: "Ov23liEXAMPLE",
  AUTH_GITHUB_SECRET: "shhh",
};

/** The same environment minus one or more names, without unused bindings. */
function without(...names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(REQUIRED).filter(([key]) => !names.includes(key)));
}

describe("an instance with no GitHub App still boots", () => {
  it("accepts an environment where the App is absent entirely", () => {
    expect(() => validateEnv({ ...REQUIRED })).not.toThrow();
  });

  /**
   * The failure this guards against, and it is not hypothetical: these values
   * live in a secrets manager that syncs to production, where a save triggers a
   * deploy. A secrets manager holds a key before it holds a value, so there is
   * always a moment where `GITHUB_APP_PRIVATE_KEY` exists and is empty.
   *
   * With `.min(1).optional()`, `optional()` forgives only `undefined`, so that
   * moment would refuse to boot the whole API and take identity down with it,
   * over a variable nobody had finished filling in.
   */
  it("treats a blank App variable as absent rather than refusing to boot", () => {
    expect(() =>
      validateEnv({
        ...REQUIRED,
        GITHUB_APP_ID: "",
        GITHUB_APP_PRIVATE_KEY: "",
        GITHUB_WEBHOOK_SECRET: "",
      }),
    ).not.toThrow();
  });

  it("treats a whitespace-only value the same way", () => {
    const env = validateEnv({ ...REQUIRED, GITHUB_WEBHOOK_SECRET: "   \n  " });
    expect(env.GITHUB_WEBHOOK_SECRET).toBeUndefined();
  });

  it("still reads a real value, trimmed", () => {
    const env = validateEnv({ ...REQUIRED, GITHUB_APP_ID: "  4682577  " });
    expect(env.GITHUB_APP_ID).toBe("4682577");
  });
});

describe("the values that are not optional stay required", () => {
  /**
   * The blank-is-absent rule applies only to the App. A blank AUTH_SECRET must
   * still stop the process: an instance that boots without a signing key issues
   * sessions nobody can trust.
   */
  it("refuses a blank session signing key", () => {
    expect(() => validateEnv({ ...REQUIRED, AUTH_SECRET: "" })).toThrow(/AUTH_SECRET/);
  });

  it("refuses a missing database", () => {
    expect(() => validateEnv(without("DATABASE_URL"))).toThrow(/DATABASE_URL/);
  });

  it("names every problem at once, rather than one per restart", () => {
    expect(() => validateEnv(without("AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"))).toThrow(
      /AUTH_GITHUB_ID[\s\S]*AUTH_GITHUB_SECRET/,
    );
  });
});

describe("the delegated-query poll interval", () => {
  /** Unset is a legitimate state: polling is off, and the scheduler says so. */
  it("is optional, and blank means unset", () => {
    expect(validateEnv(without()).DELEGATED_QUERY_POLL_INTERVAL_MS).toBeUndefined();
    expect(
      validateEnv({ ...without(), DELEGATED_QUERY_POLL_INTERVAL_MS: " " })
        .DELEGATED_QUERY_POLL_INTERVAL_MS,
    ).toBeUndefined();
  });

  it("reads a whole number of milliseconds", () => {
    expect(
      validateEnv({ ...without(), DELEGATED_QUERY_POLL_INTERVAL_MS: "600000" })
        .DELEGATED_QUERY_POLL_INTERVAL_MS,
    ).toBe(600_000);
  });

  /** An interval of zero would be a busy loop against GitHub, not a schedule. */
  it("refuses zero, negatives and fractions", () => {
    for (const value of ["0", "-1", "1.5", "soon"]) {
      expect(
        () => validateEnv({ ...without(), DELEGATED_QUERY_POLL_INTERVAL_MS: value }),
        value,
      ).toThrow(/DELEGATED_QUERY_POLL_INTERVAL_MS/);
    }
  });
});

/**
 * Law XII: "Self-hosting does not require Kreds Network participation." So
 * every Network variable is optional, and blank is the same as absent.
 */
describe("the Kreds Network connection", () => {
  it("is optional entirely, and blank means unset", () => {
    const env = validateEnv({
      ...without(),
      KREDS_NETWORK_URL: " ",
      KREDS_NETWORK_TOKEN: "",
      KREDS_NETWORK_RETRY_INTERVAL_MS: " ",
    });
    expect(env.KREDS_NETWORK_URL).toBeUndefined();
    expect(env.KREDS_NETWORK_TOKEN).toBeUndefined();
    expect(env.KREDS_NETWORK_RETRY_INTERVAL_MS).toBeUndefined();
  });

  it("reads a URL, a token and an interval", () => {
    const env = validateEnv({
      ...without(),
      KREDS_NETWORK_URL: "https://network.kreds.sh",
      KREDS_NETWORK_TOKEN: " issued-token ",
      KREDS_NETWORK_RETRY_INTERVAL_MS: "300000",
    });
    expect(env.KREDS_NETWORK_URL).toBe("https://network.kreds.sh");
    expect(env.KREDS_NETWORK_TOKEN).toBe("issued-token");
    expect(env.KREDS_NETWORK_RETRY_INTERVAL_MS).toBe(300_000);
  });

  it("refuses something that is not a URL", () => {
    expect(() => validateEnv({ ...without(), KREDS_NETWORK_URL: "network" })).toThrow(
      /KREDS_NETWORK_URL/,
    );
  });

  it("refuses a retry interval of zero, a negative or a fraction", () => {
    for (const value of ["0", "-1", "1.5"]) {
      expect(
        () => validateEnv({ ...without(), KREDS_NETWORK_RETRY_INTERVAL_MS: value }),
        value,
      ).toThrow(/KREDS_NETWORK_RETRY_INTERVAL_MS/);
    }
  });

  /** A refusal names the variable at fault, and never what it was set to. */
  it("never echoes a token in a refusal", () => {
    expect(() =>
      validateEnv({ ...without(), KREDS_NETWORK_URL: "nope", KREDS_NETWORK_TOKEN: "s3cret-token" }),
    ).toThrow(expect.objectContaining({ message: expect.not.stringContaining("s3cret-token") }));
  });
});

describe("the sign-in provider", () => {
  const ZITID = {
    AUTH_PROVIDER: "zitid",
    ZITID_ISSUER: "https://auth.kreds.sh/e/env_123/auth",
    ZITID_AUDIENCE: "env_123",
  };

  /**
   * Law XII: self-hosting needs no network, and no third party either. An
   * instance that says nothing signs in with GitHub directly and never talks
   * to ZitID.
   */
  it("defaults to GitHub directly, with no ZitID settings", () => {
    const env = validateEnv({ ...REQUIRED });
    expect(env.AUTH_PROVIDER).toBe("github");
    expect(env.ZITID_ISSUER).toBeUndefined();
  });

  it("reads ZitID settings, without a trailing slash on the issuer", () => {
    const env = validateEnv({ ...REQUIRED, ...ZITID, ZITID_ISSUER: `${ZITID.ZITID_ISSUER}/` });
    expect(env.AUTH_PROVIDER).toBe("zitid");
    expect(env.ZITID_ISSUER).toBe(ZITID.ZITID_ISSUER);
    expect(env.ZITID_AUDIENCE).toBe("env_123");
  });

  it("refuses ZitID without an issuer or an audience, naming both", () => {
    expect(() => validateEnv({ ...REQUIRED, AUTH_PROVIDER: "zitid" })).toThrow(
      /ZITID_ISSUER[\s\S]*ZITID_AUDIENCE/,
    );
  });

  it("refuses an unknown provider", () => {
    expect(() => validateEnv({ ...REQUIRED, AUTH_PROVIDER: "google" })).toThrow(/AUTH_PROVIDER/);
  });

  /** Kreds' own OAuth App still proves the GitHub identity under ZitID. */
  it("still requires Kreds' own GitHub OAuth App under ZitID", () => {
    expect(() => validateEnv({ ...without("AUTH_GITHUB_ID"), ...ZITID })).toThrow(/AUTH_GITHUB_ID/);
  });

  /** The tokens are signed with ZitID's keys; a plain-HTTP issuer could be impersonated. */
  it("refuses a plain-HTTP issuer in production", () => {
    expect(() =>
      validateEnv({
        ...REQUIRED,
        ...ZITID,
        NODE_ENV: "production",
        ZITID_ISSUER: "http://auth.kreds.sh/e/env_123/auth",
      }),
    ).toThrow(/ZITID_ISSUER/);
  });
});

/**
 * Identified product analytics. Off unless all three are set: a self-hosted
 * instance never talks to ZitDevs Analytics (Law XII).
 */
describe("ZitDevs Analytics", () => {
  const ANALYTICS = {
    ANALYTICS_ORIGIN: "https://analytics.zitdevs.com",
    ANALYTICS_WEBSITE_ID: "25cde335-408e-425b-be19-8b90ba66281c",
    ANALYTICS_TOKEN: `zap_${"a".repeat(64)}`,
  };

  it("is off by default, and blank means unset", () => {
    const env = validateEnv({
      ...REQUIRED,
      ANALYTICS_ORIGIN: " ",
      ANALYTICS_WEBSITE_ID: "",
      ANALYTICS_TOKEN: "",
    });
    expect(env.ANALYTICS_ORIGIN).toBeUndefined();
    expect(env.ANALYTICS_WEBSITE_ID).toBeUndefined();
    expect(env.ANALYTICS_TOKEN).toBeUndefined();
  });

  it("reads all three, trimmed, without a trailing slash on the origin", () => {
    const env = validateEnv({
      ...REQUIRED,
      ...ANALYTICS,
      ANALYTICS_ORIGIN: " https://analytics.zitdevs.com/ ",
      ANALYTICS_TOKEN: ` ${ANALYTICS.ANALYTICS_TOKEN} `,
    });
    expect(env.ANALYTICS_ORIGIN).toBe("https://analytics.zitdevs.com");
    expect(env.ANALYTICS_WEBSITE_ID).toBe(ANALYTICS.ANALYTICS_WEBSITE_ID);
    expect(env.ANALYTICS_TOKEN).toBe(ANALYTICS.ANALYTICS_TOKEN);
  });

  /** Half a configuration is a mistake, not a quieter feature. */
  it("refuses some without the others, naming what is missing", () => {
    expect(() =>
      validateEnv({ ...REQUIRED, ANALYTICS_ORIGIN: ANALYTICS.ANALYTICS_ORIGIN }),
    ).toThrow(/ANALYTICS_WEBSITE_ID[\s\S]*ANALYTICS_TOKEN/);
    expect(() => validateEnv({ ...REQUIRED, ANALYTICS_TOKEN: ANALYTICS.ANALYTICS_TOKEN })).toThrow(
      /ANALYTICS_ORIGIN[\s\S]*ANALYTICS_WEBSITE_ID/,
    );
  });

  /** The token is a bearer credential: never over plain HTTP, never to a path. */
  it("refuses an origin that is not a bare https origin", () => {
    for (const origin of [
      "http://analytics.zitdevs.com",
      "https://analytics.zitdevs.com/api",
      "https://analytics.zitdevs.com?x=1",
      "analytics.zitdevs.com",
    ]) {
      expect(
        () => validateEnv({ ...REQUIRED, ...ANALYTICS, ANALYTICS_ORIGIN: origin }),
        origin,
      ).toThrow(/ANALYTICS_ORIGIN/);
    }
  });

  it("refuses a website id that is not a UUID", () => {
    expect(() => validateEnv({ ...REQUIRED, ...ANALYTICS, ANALYTICS_WEBSITE_ID: "kreds" })).toThrow(
      /ANALYTICS_WEBSITE_ID/,
    );
  });

  it("refuses a token that is not an analytics token, without echoing it", () => {
    for (const token of ["zap_short", `zap_${"A".repeat(64)}`, `sk_${"a".repeat(64)}`]) {
      const refuse = () => validateEnv({ ...REQUIRED, ...ANALYTICS, ANALYTICS_TOKEN: token });
      expect(refuse, token).toThrow(/ANALYTICS_TOKEN/);
      expect(refuse, token).toThrow(
        expect.objectContaining({ message: expect.not.stringContaining(token) }),
      );
    }
  });
});
