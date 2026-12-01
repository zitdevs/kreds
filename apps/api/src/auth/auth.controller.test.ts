import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ZitidLinkConflictError } from "@kreds/database";
import { PUBLIC_ACTIVITY_CONSENT } from "@kreds/domain";

import { AuthController } from "./auth.controller.js";
import { GitHubOAuthService } from "./github-oauth.service.js";
import { OAUTH_STATE_COOKIE, SESSION_COOKIE, SessionService } from "./session.service.js";
import { ZitidService } from "./zitid.service.js";

const ENV: Record<string, string> = {
  AUTH_SECRET: "a".repeat(48),
  AUTH_GITHUB_ID: "Ov23liEXAMPLE",
  AUTH_GITHUB_SECRET: "shhh",
  KREDS_API_URL: "https://api.kreds.sh",
  KREDS_APP_URL: "https://app.kreds.sh",
};
const config = { get: (key: string) => ENV[key] } as never;

const ISAAC = 4242;
const SIGN_IN_SCOPES = "read:org,read:user";

function fakeResponse() {
  const cookies = new Map<string, string>();
  const response = {
    cookie: vi.fn((name: string, value: string) => cookies.set(name, value)),
    clearCookie: vi.fn((name: string) => cookies.delete(name)),
    redirect: vi.fn(),
  };
  return { response: response as unknown as Response, cookies, redirect: response.redirect };
}

function harness(options: { cipherConfigured?: boolean } = {}) {
  const sessions = new SessionService(config);
  const oauth = new GitHubOAuthService(config);
  const order: string[] = [];
  const authorizations = {
    grant: vi.fn(async () => {
      order.push("grant");
    }),
  };
  const consents = {
    record: vi.fn(async () => {
      order.push("consent");
    }),
  };
  const identities = {
    claim: vi.fn(async () => ({ user: { id: "user-isaac" }, hadPriorHistory: false })),
  };
  const controller = new AuthController(
    oauth,
    sessions,
    identities as never,
    config,
    options.cipherConfigured === false ? null : (authorizations as never),
    consents as never,
  );
  return { controller, sessions, authorizations, consents, identities, order };
}

/** GitHub's token endpoint and `/user`, answering for Isaac. */
/** `null`: GitHub names no scopes at all. */
function gitHub(scope: string | null = SIGN_IN_SCOPES) {
  const fetchMock = vi.fn(async (url: string) => {
    if (String(url).includes("/login/oauth/access_token")) {
      return new Response(
        JSON.stringify({
          access_token: "gho_signin",
          token_type: "bearer",
          ...(scope === null ? {} : { scope }),
        }),
        { status: 200 },
      );
    }
    if (String(url) === "https://api.github.com/user") {
      return new Response(JSON.stringify({ id: ISAAC, login: "isaac" }), { status: 200 });
    }
    throw new Error(`unexpected request to ${String(url)}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** What GitHub sends back to the callback after `start`, cookies included. */
function startedBy(h: ReturnType<typeof harness>) {
  const started = fakeResponse();
  h.controller.start(started.response);
  const state = new URL(started.redirect.mock.calls[0]?.[0] as string).searchParams.get("state");
  return {
    request: {
      cookies: { [OAUTH_STATE_COOKIE]: started.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request,
    state: state as string,
  };
}

/** A round trip whose state was sealed with a version of the test's choosing. */
function startedWithVersion(h: ReturnType<typeof harness>, version?: string) {
  const issuing = fakeResponse();
  const state = h.sessions.issueState(issuing.response, "SIGN_IN", version);
  return {
    request: {
      cookies: { [OAUTH_STATE_COOKIE]: issuing.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request,
    state,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("starting sign-in", () => {
  it("asks GitHub for the sign-in grant only", () => {
    const { controller } = harness();
    const { response, redirect } = fakeResponse();
    controller.start(response);

    const url = new URL(redirect.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("scope")).toBe("read:user read:org");
  });

  /** The version is the server's decision, sealed into the state with the purpose. */
  it("seals the current public-activity consent version into the state", () => {
    const h = harness();
    const { request, state } = startedBy(h);

    const opened = h.sessions.consumeState(
      fakeResponse().response,
      (request.cookies as Record<string, string>)[OAUTH_STATE_COOKIE],
      state,
    );
    expect(opened?.consentVersion).toBe(PUBLIC_ACTIVITY_CONSENT.version);
  });
});

describe("completing sign-in", () => {
  it("signs the person in, stores the sign-in grant and records their consent", async () => {
    gitHub();
    const h = harness();
    const { request, state } = startedBy(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-1", state);

    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(h.authorizations.grant).toHaveBeenCalledWith(
      ISAAC,
      "gho_signin",
      ["read:org", "read:user"],
      { keepBroader: true },
    );
    expect(h.consents.record).toHaveBeenCalledWith({
      gitHubUserId: ISAAC,
      userId: "user-isaac",
      kind: "PUBLIC_ACTIVITY",
      version: PUBLIC_ACTIVITY_CONSENT.version,
      at: expect.any(Date),
    });
    // The consent follows a stored token, never the other way round.
    expect(h.order).toEqual(["grant", "consent"]);
    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=new");
  });

  /**
   * What is recorded is what the state says the person was shown, not whatever
   * happens to be current when they come back.
   */
  it("records the version sealed in the state", async () => {
    gitHub();
    const h = harness();
    const { request, state } = startedWithVersion(h, "public-activity-v1-as-shown");

    await h.controller.callback(request, fakeResponse().response, "code-2", state);

    expect(h.consents.record).toHaveBeenCalledWith(
      expect.objectContaining({ version: "public-activity-v1-as-shown" }),
    );
  });

  /**
   * A round trip started before Kreds asked for consent showed no text, so
   * nobody agreed to anything: sign in, store nothing.
   */
  it("stores nothing for a round trip that carried no consent", async () => {
    gitHub();
    const h = harness();
    const { request, state } = startedWithVersion(h);
    const { response, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-3", state);

    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(h.authorizations.grant).not.toHaveBeenCalled();
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  /**
   * No `TOKEN_ENCRYPTION_KEY`: nothing can be kept, so nothing is recorded as
   * active either. Sign-in still works; the dashboard says reading is not
   * available on this instance.
   */
  it("still signs in, storing and recording nothing, without an encryption key", async () => {
    gitHub();
    const h = harness({ cipherConfigured: false });
    const { request, state } = startedBy(h);
    const { response, cookies, redirect } = fakeResponse();

    await h.controller.callback(request, response, "code-4", state);

    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(h.consents.record).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=new");
  });

  it("records no consent when GitHub granted nothing to store", async () => {
    gitHub(null);
    const h = harness();
    const { request, state } = startedBy(h);

    await h.controller.callback(request, fakeResponse().response, "code-5", state);

    expect(h.authorizations.grant).not.toHaveBeenCalled();
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  it("records no consent when the token could not be stored", async () => {
    gitHub();
    const h = harness();
    h.authorizations.grant.mockRejectedValueOnce(new Error("database down"));
    const { request, state } = startedBy(h);

    await expect(
      h.controller.callback(request, fakeResponse().response, "code-6", state),
    ).rejects.toThrow("database down");
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  it("refuses a state that does not match, before asking GitHub anything", async () => {
    const fetchMock = gitHub();
    const h = harness();
    const { request } = startedBy(h);

    await expect(
      h.controller.callback(request, fakeResponse().response, "code-7", "attacker-state"),
    ).rejects.toThrow(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  it("refuses a state issued for the private grant", async () => {
    gitHub();
    const h = harness();
    const issuing = fakeResponse();
    const state = h.sessions.issueState(
      issuing.response,
      "PRIVATE_INGESTION",
      "public-activity-v1",
    );
    const request = {
      cookies: { [OAUTH_STATE_COOKIE]: issuing.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request;

    await expect(
      h.controller.callback(request, fakeResponse().response, "code-8", state),
    ).rejects.toThrow(BadRequestException);
    expect(h.authorizations.grant).not.toHaveBeenCalled();
  });

  it("sends a person who pressed Cancel back, recording nothing", async () => {
    const h = harness();
    const { response, redirect } = fakeResponse();

    await h.controller.callback(
      { cookies: {} } as unknown as Request,
      response,
      undefined,
      undefined,
      "access_denied",
    );

    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?signin=cancelled");
    expect(h.consents.record).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------ */
/* Signing in through ZitID                                                 */
/* ------------------------------------------------------------------------ */

const ISSUER = "https://auth.kreds.sh/e/env_123/auth";
const AUDIENCE = "env_123";
const ZITID_USER = "8a6f1f0e-5b1a-4c7e-9a43-0d6b9b6f0001";
const OTT = "ott-handed-by-zitid";
const ZITID_SESSION = "zitid-session-token";
const KID = "zitid-key-1";

const ZITID_ENV: Record<string, string> = {
  ...ENV,
  AUTH_PROVIDER: "zitid",
  ZITID_ISSUER: ISSUER,
  ZITID_AUDIENCE: AUDIENCE,
};
const zitidConfig = { get: (key: string) => ZITID_ENV[key] } as never;

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwk: JWK;

beforeAll(async () => {
  keys = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  jwk = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: "EdDSA", use: "sig" };
});

interface TokenOverrides {
  readonly issuer?: string;
  readonly audience?: string;
  readonly subject?: string;
  readonly expiresAt?: number;
}

/** A token as ZitID's environment would sign it, with whatever the test changes. */
function zitidToken(over: TokenOverrides = {}): Promise<string> {
  return new SignJWT({ email: "isaac@example.com", email_verified: true })
    .setProtectedHeader({ alg: "EdDSA", kid: KID })
    .setIssuer(over.issuer ?? ISSUER)
    .setAudience(over.audience ?? AUDIENCE)
    .setSubject(over.subject ?? ZITID_USER)
    .setIssuedAt()
    .setExpirationTime(over.expiresAt ?? Math.floor(Date.now() / 1000) + 900)
    .sign(keys.privateKey);
}

interface FakeZitid {
  /** What `/token` answers with. Defaults to a valid token. */
  readonly token?: () => Promise<string>;
  /** The linked accounts `/list-accounts` returns. Defaults to one GitHub account, Isaac's. */
  readonly accounts?: readonly { providerId: string; accountId: string }[];
  /** The GitHub id Kreds' own OAuth App reports. Defaults to Isaac. */
  readonly gitHubUser?: number;
}

/**
 * ZitID's environment and GitHub, answering through one mocked `fetch`. Each
 * request is recorded with its options, so tests can check how Kreds called.
 */
function zitidAndGitHub(fake: FakeZitid = {}) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const bearer = new Headers(init?.headers).get("authorization");

    if (url === `${ISSUER}/one-time-token/verify`) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { token?: string };
      if (body.token !== OTT) {
        return new Response(JSON.stringify({ message: "Invalid token" }), { status: 400 });
      }
      return new Response(
        JSON.stringify({ session: { token: ZITID_SESSION }, user: { id: ZITID_USER } }),
        { status: 200 },
      );
    }
    if (url === `${ISSUER}/token`) {
      if (bearer !== `Bearer ${ZITID_SESSION}`) return new Response("{}", { status: 401 });
      return new Response(JSON.stringify({ token: await (fake.token ?? zitidToken)() }), {
        status: 200,
      });
    }
    if (url === `${ISSUER}/jwks`) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    }
    if (url === `${ISSUER}/list-accounts`) {
      if (bearer !== `Bearer ${ZITID_SESSION}`) return new Response("[]", { status: 401 });
      const accounts = fake.accounts ?? [{ providerId: "github", accountId: String(ISAAC) }];
      return new Response(JSON.stringify(accounts.map((a, i) => ({ id: `acc-${i}`, ...a }))), {
        status: 200,
      });
    }
    if (url === `${ISSUER}/sign-out`) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (url.includes("/login/oauth/access_token")) {
      return new Response(
        JSON.stringify({ access_token: "gho_signin", token_type: "bearer", scope: SIGN_IN_SCOPES }),
        { status: 200 },
      );
    }
    if (url === "https://api.github.com/user") {
      return new Response(JSON.stringify({ id: fake.gitHubUser ?? ISAAC, login: "isaac" }), {
        status: 200,
      });
    }
    throw new Error(`unexpected request to ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const called = (path: string) => calls.filter((call) => call.url === `${ISSUER}${path}`);
  return { fetchMock, calls, called };
}

function zitidHarness(options: { analytics?: FakeAnalytics } = {}) {
  const sessions = new SessionService(zitidConfig);
  const oauth = new GitHubOAuthService(zitidConfig);
  const zitid = new ZitidService(zitidConfig);
  const authorizations = { grant: vi.fn(async () => undefined) };
  const consents = { record: vi.fn(async () => undefined) };
  const identities = {
    claim: vi.fn(async () => ({ user: { id: "user-isaac" }, hadPriorHistory: false })),
    claimWithZitid: vi.fn(async () => ({ user: { id: "user-isaac" }, hadPriorHistory: false })),
  };
  const controller = new AuthController(
    oauth,
    sessions,
    identities as never,
    zitidConfig,
    authorizations as never,
    consents as never,
    zitid,
    options.analytics as never,
  );
  return { controller, sessions, authorizations, consents, identities };
}

type ZitidHarness = ReturnType<typeof zitidHarness>;

const DISTINCT_ID = "kreds:e395d20e44176459bfef57508503bb84658c9fa3";

/** `AnalyticsIdentity` as the controller sees it. */
function fakeAnalytics() {
  return {
    register: vi.fn<(zitidUserId: string) => void>(),
    distinctIdFor: vi.fn(async (zitidUserId: string | null) => (zitidUserId ? DISTINCT_ID : null)),
  };
}
type FakeAnalytics = ReturnType<typeof fakeAnalytics>;

/** The browser leaving for ZitID, and what ZitID sends back to the callback. */
function sentToZitid(h: ZitidHarness) {
  const started = fakeResponse();
  h.controller.start(started.response);
  const location = new URL(started.redirect.mock.calls[0]?.[0] as string);
  const callback = new URL(location.searchParams.get("callbackURL") as string);
  return {
    location,
    callback,
    request: {
      cookies: { [OAUTH_STATE_COOKIE]: started.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request,
    state: callback.searchParams.get("state") as string,
  };
}

/** The ZitID leg completed: the browser on its way to Kreds' own GitHub authorize. */
async function backFromZitid(h: ZitidHarness) {
  const { request, state } = sentToZitid(h);
  const response = fakeResponse();
  await h.controller.zitidCallback(request, response.response, state, OTT);
  const location = new URL(response.redirect.mock.calls[0]?.[0] as string);
  return {
    location,
    request: {
      cookies: { [OAUTH_STATE_COOKIE]: response.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request,
    state: location.searchParams.get("state") as string,
  };
}

describe("starting sign-in through ZitID", () => {
  it("sends the browser to ZitID's GitHub sign-in, not to GitHub", () => {
    const h = zitidHarness();
    const { location, callback, state } = sentToZitid(h);

    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}/social/start`);
    expect(location.searchParams.get("provider")).toBe("github");
    expect(`${callback.origin}${callback.pathname}`).toBe(
      "https://api.kreds.sh/auth/callback/zitid",
    );
    expect(state).toBeTruthy();
    expect(location.searchParams.get("errorCallbackURL")).toBe(
      "https://app.kreds.sh/?signin=zitid",
    );
  });

  it("seals a ZitID state, with the consent version, that a GitHub callback refuses", () => {
    const h = zitidHarness();
    const { request, state } = sentToZitid(h);
    const cookie = (request.cookies as Record<string, string>)[OAUTH_STATE_COOKIE];

    expect(h.sessions.consumeState(fakeResponse().response, cookie, state)).toBeNull();
    expect(
      h.sessions.consumeState(fakeResponse().response, cookie, state, "ZITID_SIGN_IN")
        ?.consentVersion,
    ).toBe(PUBLIC_ACTIVITY_CONSENT.version);
  });
});

describe("coming back from ZitID", () => {
  it("confirms the ZitID user, signs ZitID out, and asks GitHub through Kreds' own app", async () => {
    const zitid = zitidAndGitHub();
    const h = zitidHarness();

    const { location, request, state } = await backFromZitid(h);

    expect(`${location.origin}${location.pathname}`).toBe(
      "https://github.com/login/oauth/authorize",
    );
    expect(location.searchParams.get("client_id")).toBe("Ov23liEXAMPLE");
    expect(location.searchParams.get("scope")).toBe("read:user read:org");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://api.kreds.sh/auth/callback/github",
    );
    // Kreds' cookie is the only session: ZitID's is ended straight away.
    expect(zitid.called("/sign-out")).toHaveLength(1);
    expect(new Headers(zitid.called("/sign-out")[0]?.init?.headers).get("authorization")).toBe(
      `Bearer ${ZITID_SESSION}`,
    );

    const cookie = (request.cookies as Record<string, string>)[OAUTH_STATE_COOKIE];
    expect(h.sessions.consumeState(fakeResponse().response, cookie, state)).toEqual({
      purpose: "SIGN_IN",
      consentVersion: PUBLIC_ACTIVITY_CONSENT.version,
      zitid: { zitidUserId: ZITID_USER, expectedGitHubUserId: ISAAC },
    });
  });

  it("never follows a redirect and never waits forever on ZitID", async () => {
    const zitid = zitidAndGitHub();
    await backFromZitid(zitidHarness());

    const toZitid = zitid.calls.filter(
      (call) => call.url.startsWith(ISSUER) && !call.url.endsWith("/jwks"),
    );
    expect(toZitid.length).toBeGreaterThanOrEqual(4);
    for (const call of toZitid) {
      expect(call.init?.redirect, call.url).toBe("error");
      expect(call.init?.signal, call.url).toBeInstanceOf(AbortSignal);
    }
  });

  it("never writes a ZitID token to the logs", async () => {
    zitidAndGitHub({ accounts: [] });
    const warn = vi.spyOn(Logger.prototype, "warn");
    const error = vi.spyOn(Logger.prototype, "error");
    const h = zitidHarness();
    const { request, state } = sentToZitid(h);
    await h.controller.zitidCallback(request, fakeResponse().response, state, OTT);

    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    for (const secret of [OTT, ZITID_SESSION]) expect(logged).not.toContain(secret);
  });

  it("refuses a stale state before calling ZitID", async () => {
    const zitid = zitidAndGitHub();
    const h = zitidHarness();
    const { request } = sentToZitid(h);

    await expect(
      h.controller.zitidCallback(request, fakeResponse().response, "attacker-state", OTT),
    ).rejects.toThrow(BadRequestException);
    await expect(
      h.controller.zitidCallback(
        { cookies: {} } as unknown as Request,
        fakeResponse().response,
        "anything",
        OTT,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(zitid.fetchMock).not.toHaveBeenCalled();
  });

  /** A GitHub sign-in state cannot be replayed as the ZitID leg. */
  it("refuses a state issued for the GitHub leg", async () => {
    const zitid = zitidAndGitHub();
    const h = zitidHarness();
    const issuing = fakeResponse();
    const state = h.sessions.issueState(issuing.response, "SIGN_IN", "public-activity-v1");
    const request = {
      cookies: { [OAUTH_STATE_COOKIE]: issuing.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request;

    await expect(
      h.controller.zitidCallback(request, fakeResponse().response, state, OTT),
    ).rejects.toThrow(BadRequestException);
    expect(zitid.fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a forged one-time token, and asks GitHub nothing", async () => {
    const zitid = zitidAndGitHub();
    const h = zitidHarness();
    const { request, state } = sentToZitid(h);
    const response = fakeResponse();

    await expect(
      h.controller.zitidCallback(request, response.response, state, "forged-ott"),
    ).rejects.toThrow(UnauthorizedException);
    expect(response.redirect).not.toHaveBeenCalled();
    expect(response.cookies.has(OAUTH_STATE_COOKIE)).toBe(false);
    expect(zitid.called("/token")).toHaveLength(0);
  });

  it("refuses a callback that carries no one-time token", async () => {
    zitidAndGitHub();
    const h = zitidHarness();
    const { request, state } = sentToZitid(h);

    await expect(
      h.controller.zitidCallback(request, fakeResponse().response, state, undefined),
    ).rejects.toThrow(BadRequestException);
  });

  const BAD_TOKENS: readonly [string, () => Promise<string>][] = [
    ["another issuer", () => zitidToken({ issuer: "https://auth.evil.sh/e/env_123/auth" })],
    ["another audience", () => zitidToken({ audience: "env_other" })],
    ["an expired token", () => zitidToken({ expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    [
      "a symmetric algorithm",
      () =>
        new SignJWT({})
          .setProtectedHeader({ alg: "HS256", kid: KID })
          .setIssuer(ISSUER)
          .setAudience(AUDIENCE)
          .setSubject(ZITID_USER)
          .setExpirationTime("15m")
          .sign(new TextEncoder().encode("s".repeat(32))),
    ],
    [
      "a key ZitID does not publish",
      async () => {
        const stranger = await generateKeyPair("EdDSA", { crv: "Ed25519" });
        return new SignJWT({})
          .setProtectedHeader({ alg: "EdDSA", kid: KID })
          .setIssuer(ISSUER)
          .setAudience(AUDIENCE)
          .setSubject(ZITID_USER)
          .setExpirationTime("15m")
          .sign(stranger.privateKey);
      },
    ],
    ["a token about somebody else", () => zitidToken({ subject: "someone-else" })],
  ];

  for (const [name, token] of BAD_TOKENS) {
    it(`refuses ${name}, and still signs the ZitID session out`, async () => {
      const zitid = zitidAndGitHub({ token });
      const h = zitidHarness();
      const { request, state } = sentToZitid(h);
      const response = fakeResponse();

      await expect(
        h.controller.zitidCallback(request, response.response, state, OTT),
      ).rejects.toThrow(UnauthorizedException);
      expect(response.redirect).not.toHaveBeenCalled();
      expect(zitid.called("/sign-out")).toHaveLength(1);
    });
  }

  const NOT_LINKED: readonly [string, { providerId: string; accountId: string }[]][] = [
    ["no GitHub account", [{ providerId: "credential", accountId: ZITID_USER }]],
    [
      "two GitHub accounts",
      [
        { providerId: "github", accountId: String(ISAAC) },
        { providerId: "github", accountId: "9999" },
      ],
    ],
  ];

  for (const [name, accounts] of NOT_LINKED) {
    it(`sends a ZitID user with ${name} back to sign-in, asking GitHub nothing`, async () => {
      const zitid = zitidAndGitHub({ accounts });
      const h = zitidHarness();
      const { request, state } = sentToZitid(h);
      const response = fakeResponse();

      await h.controller.zitidCallback(request, response.response, state, OTT);

      expect(response.redirect).toHaveBeenCalledWith(
        "https://app.kreds.sh/?signin=account_not_linked",
      );
      expect(response.cookies.has(OAUTH_STATE_COOKIE)).toBe(false);
      expect(zitid.called("/sign-out")).toHaveLength(1);
    });
  }

  it("refuses a GitHub account id that is not a GitHub numeric id", async () => {
    zitidAndGitHub({ accounts: [{ providerId: "github", accountId: "isaac" }] });
    const h = zitidHarness();
    const { request, state } = sentToZitid(h);

    await expect(
      h.controller.zitidCallback(request, fakeResponse().response, state, OTT),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe("finishing a sign-in that came through ZitID", () => {
  it("claims through ZitID, signs in, keeps the grant and records consent", async () => {
    zitidAndGitHub();
    const h = zitidHarness();
    const { request, state } = await backFromZitid(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-z1", state);

    expect(h.identities.claimWithZitid).toHaveBeenCalledWith({
      zitidUserId: ZITID_USER,
      profile: expect.objectContaining({ gitHubUserId: ISAAC, login: "isaac" }),
    });
    expect(h.identities.claim).not.toHaveBeenCalled();
    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(h.authorizations.grant).toHaveBeenCalledWith(
      ISAAC,
      "gho_signin",
      ["read:org", "read:user"],
      { keepBroader: true },
    );
    expect(h.consents.record).toHaveBeenCalledWith(
      expect.objectContaining({ version: PUBLIC_ACTIVITY_CONSENT.version }),
    );
    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=new");
  });

  /** Law XVII: history earned before the account still greets the person. */
  it("welcomes back an identity that was already earning", async () => {
    zitidAndGitHub();
    const h = zitidHarness();
    h.identities.claimWithZitid.mockResolvedValueOnce({
      user: { id: "user-isaac" },
      hadPriorHistory: true,
    });
    const { request, state } = await backFromZitid(h);
    const { response, redirect } = fakeResponse();

    await h.controller.callback(request, response, "code-z2", state);

    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=returning");
  });

  /**
   * ZitID said one GitHub account; GitHub, asked through Kreds' own app, says
   * another. The GitHub answer is the evidence (Law XXXV), and they disagree,
   * so nobody is signed in and nothing is kept.
   */
  it("refuses when GitHub names a different account than ZitID linked", async () => {
    zitidAndGitHub({ gitHubUser: 9999 });
    const h = zitidHarness();
    const { request, state } = await backFromZitid(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-z3", state);

    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?signin=mismatch");
    expect(cookies.has(SESSION_COOKIE)).toBe(false);
    expect(h.identities.claimWithZitid).not.toHaveBeenCalled();
    expect(h.authorizations.grant).not.toHaveBeenCalled();
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  it("refuses a link that conflicts with an existing account", async () => {
    zitidAndGitHub();
    const h = zitidHarness();
    h.identities.claimWithZitid.mockRejectedValueOnce(new ZitidLinkConflictError());
    const { request, state } = await backFromZitid(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-z4", state);

    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?signin=conflict");
    expect(cookies.has(SESSION_COOKIE)).toBe(false);
    expect(h.authorizations.grant).not.toHaveBeenCalled();
    expect(h.consents.record).not.toHaveBeenCalled();
  });

  /** With ZitID switched on, the GitHub leg cannot be reached without the ZitID leg. */
  it("refuses a plain GitHub sign-in state when ZitID is the provider", async () => {
    const zitid = zitidAndGitHub();
    const h = zitidHarness();
    const issuing = fakeResponse();
    const state = h.sessions.issueState(issuing.response, "SIGN_IN", "public-activity-v1");
    const request = {
      cookies: { [OAUTH_STATE_COOKIE]: issuing.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request;

    await expect(
      h.controller.callback(request, fakeResponse().response, "code-z5", state),
    ).rejects.toThrow(BadRequestException);
    expect(zitid.fetchMock).not.toHaveBeenCalled();
  });
});

describe("an instance that signs in with GitHub directly", () => {
  it("has no ZitID callback", async () => {
    const fetchMock = gitHub();
    const h = harness();

    await expect(
      h.controller.zitidCallback(
        { cookies: {} } as unknown as Request,
        fakeResponse().response,
        "state",
        OTT,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never claims through ZitID", async () => {
    gitHub();
    const h = harness();
    const claimWithZitid = vi.fn();
    Object.assign(h.identities, { claimWithZitid });
    const { request, state } = startedBy(h);

    await h.controller.callback(request, fakeResponse().response, "code-g1", state);

    expect(h.identities.claim).toHaveBeenCalled();
    expect(claimWithZitid).not.toHaveBeenCalled();
  });
});

describe("identified product analytics", () => {
  it("registers the ZitID user once the sign-in through ZitID has succeeded", async () => {
    zitidAndGitHub();
    const analytics = fakeAnalytics();
    const h = zitidHarness({ analytics });
    const { request, state } = await backFromZitid(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-a1", state);

    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(analytics.register).toHaveBeenCalledOnce();
    expect(analytics.register).toHaveBeenCalledWith(ZITID_USER);
    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=new");
  });

  it("registers nobody when the sign-in did not happen", async () => {
    for (const [fake, conflict] of [
      [{ gitHubUser: 9999 }, false],
      [{}, true],
    ] as const) {
      zitidAndGitHub(fake);
      const analytics = fakeAnalytics();
      const h = zitidHarness({ analytics });
      if (conflict) h.identities.claimWithZitid.mockRejectedValueOnce(new ZitidLinkConflictError());
      const { request, state } = await backFromZitid(h);

      await h.controller.callback(request, fakeResponse().response, "code-a2", state);

      expect(analytics.register).not.toHaveBeenCalled();
    }
  });

  /** Analytics is never a reason for a sign-in to fail. */
  it("signs the person in even when analytics throws", async () => {
    zitidAndGitHub();
    const analytics = fakeAnalytics();
    analytics.register.mockImplementation(() => {
      throw new Error("analytics exploded");
    });
    const h = zitidHarness({ analytics });
    const { request, state } = await backFromZitid(h);
    const { response, redirect, cookies } = fakeResponse();

    await h.controller.callback(request, response, "code-a3", state);

    expect(cookies.has(SESSION_COOKIE)).toBe(true);
    expect(redirect).toHaveBeenCalledWith("https://app.kreds.sh/?welcome=new");
  });

  it("registers nobody for a sign-in with GitHub directly", async () => {
    gitHub();
    const h = harness();
    const analytics = fakeAnalytics();
    const controller = new AuthController(
      new GitHubOAuthService(config),
      h.sessions,
      h.identities as never,
      config,
      h.authorizations as never,
      h.consents as never,
      undefined,
      analytics as never,
    );
    const started = fakeResponse();
    controller.start(started.response);
    const state = new URL(started.redirect.mock.calls[0]?.[0] as string).searchParams.get("state");
    const request = {
      cookies: { [OAUTH_STATE_COOKIE]: started.cookies.get(OAUTH_STATE_COOKIE) },
    } as unknown as Request;

    await controller.callback(request, fakeResponse().response, "code-a4", state as string);

    expect(h.identities.claim).toHaveBeenCalled();
    expect(analytics.register).not.toHaveBeenCalled();
  });
});

describe("the session's analytics id", () => {
  const PERSON = {
    user: { id: "user-isaac", displayName: "Isaac" },
    identity: { login: "isaac" },
    avatarUrl: null,
  };

  function signedIn(zitidUserId: string | null, analytics?: FakeAnalytics) {
    const sessions = new SessionService(config);
    const identities = { findAccount: vi.fn(async () => ({ ...PERSON, zitidUserId })) };
    const controller = new AuthController(
      new GitHubOAuthService(config),
      sessions,
      identities as never,
      config,
      null,
      {} as never,
      undefined,
      analytics as never,
    );
    const issuing = fakeResponse();
    sessions.issueSession(issuing.response, { userId: "user-isaac", gitHubUserId: ISAAC });
    const request = {
      cookies: { [SESSION_COOKIE]: issuing.cookies.get(SESSION_COOKIE) },
    } as unknown as Request;
    return { controller, request };
  }

  it("is the Distinct ID of an account linked to ZitID", async () => {
    const analytics = fakeAnalytics();
    const { controller, request } = signedIn(ZITID_USER, analytics);

    const session = await controller.session(request);

    expect(session.analyticsId).toBe(DISTINCT_ID);
    expect(analytics.distinctIdFor).toHaveBeenCalledWith(ZITID_USER);
    // The browser gets the derived id, never the ZitID user id.
    expect(JSON.stringify(session)).not.toContain(ZITID_USER);
    expect(session.user).toEqual({
      id: "user-isaac",
      displayName: "Isaac",
      login: "isaac",
      avatarUrl: null,
      gitHubUserId: ISAAC,
    });
  });

  it("is absent for an account with no ZitID link", async () => {
    const { controller, request } = signedIn(null, fakeAnalytics());
    const session = await controller.session(request);
    expect(session.user).not.toBeNull();
    expect(session).not.toHaveProperty("analyticsId");
  });

  it("is absent when analytics is not configured", async () => {
    const { controller, request } = signedIn(ZITID_USER);
    expect(await controller.session(request)).not.toHaveProperty("analyticsId");
  });

  it("is absent when signed out", async () => {
    const { controller } = signedIn(ZITID_USER, fakeAnalytics());
    expect(await controller.session({ cookies: {} } as unknown as Request)).toEqual({ user: null });
  });
});
