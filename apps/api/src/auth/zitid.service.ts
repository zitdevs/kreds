import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

import { gitHubUserId, type GitHubUserId } from "@kreds/domain";

import type { Env } from "../config/env.js";

/** ZitID's provider id for GitHub. */
const GITHUB_PROVIDER = "github";
/** ZitID signs with Ed25519. Anything else, symmetric algorithms above all, is refused. */
const ALGORITHMS = ["EdDSA"];
/** Every call to ZitID is server to server and should take well under a second. */
const TIMEOUT_MS = 5_000;

const verifiedSession = z.object({
  session: z.object({ token: z.string().min(1) }),
  user: z.object({ id: z.string().min(1) }),
});
const issuedToken = z.object({ token: z.string().min(1) });
const linkedAccounts = z.array(z.object({ providerId: z.string(), accountId: z.string() }));

/**
 * ZitID could not confirm who this is: a forged or used one-time token, a token
 * that fails verification, or an answer Kreds could not read. Never a reason a
 * person can fix by trying something else, so it is not explained further.
 */
export class ZitidRejectedError extends Error {
  constructor(reason: string) {
    super(`ZitID could not confirm the sign-in: ${reason}`);
    this.name = "ZitidRejectedError";
  }
}

/** The ZitID user has no GitHub account linked, or more than one. */
export class ZitidAccountNotLinkedError extends Error {
  constructor() {
    super("The ZitID account has no single GitHub account linked.");
    this.name = "ZitidAccountNotLinkedError";
  }
}

/** What the ZitID leg of a sign-in establishes. */
export interface ZitidSignIn {
  /** The verified `sub` of the environment's token. */
  readonly zitidUserId: string;
  /**
   * The GitHub account ZitID has linked to that user. A claim to be checked,
   * not evidence: Kreds' own OAuth App must name the same id before anybody is
   * signed in (Law XXXV).
   */
  readonly expectedGitHubUserId: GitHubUserId;
}

/**
 * The server half of signing in through a ZitID environment.
 *
 * The browser only ever carries a one-time token from ZitID back to Kreds.
 * Everything else is asked of ZitID directly: the token is traded for a
 * session, the session for a signed JWT that is verified against the
 * environment's published keys, and the session for its linked accounts. The
 * ZitID session is then signed out, because Kreds' own cookie is the only
 * session a person holds here.
 *
 * No ZitID token is ever logged, returned or stored.
 */
@Injectable()
export class ZitidService {
  private readonly logger = new Logger(ZitidService.name);
  private readonly issuer: string | null;
  private readonly audience: string | null;
  private readonly apiUrl: string;
  private readonly appUrl: string;
  private keys: JWTVerifyGetKey | null = null;

  constructor(config: ConfigService<Env, true>) {
    this.issuer = config.get("ZITID_ISSUER", { infer: true }) ?? null;
    this.audience = config.get("ZITID_AUDIENCE", { infer: true }) ?? null;
    this.apiUrl = config.get("KREDS_API_URL", { infer: true });
    this.appUrl = config.get("KREDS_APP_URL", { infer: true });
  }

  private configured(): { issuer: string; audience: string } {
    if (!this.issuer || !this.audience) {
      throw new Error("ZitID is not configured: set ZITID_ISSUER and ZITID_AUDIENCE.");
    }
    return { issuer: this.issuer, audience: this.audience };
  }

  /**
   * Where the browser goes to sign in with GitHub through ZitID.
   *
   * ZitID appends `ott` to `callbackURL`, and only for an origin the
   * environment trusts, so the API's origin must be one of them. A failure
   * goes to the app's sign-in with `signin=zitid` and ZitID's own `error` code.
   */
  socialStartUrl(state: string): string {
    const { issuer } = this.configured();
    const callback = new URL(`${this.apiUrl}/auth/callback/zitid`);
    callback.searchParams.set("state", state);
    const params = new URLSearchParams({
      provider: GITHUB_PROVIDER,
      callbackURL: callback.toString(),
      errorCallbackURL: `${this.appUrl}/?signin=zitid`,
    });
    return `${issuer}/social/start?${params.toString()}`;
  }

  /**
   * Trade the one-time token for who signed in, then end the ZitID session.
   *
   * @throws ZitidRejectedError when ZitID cannot confirm the person.
   * @throws ZitidAccountNotLinkedError when they have no single GitHub account.
   */
  async resolveSignIn(oneTimeToken: string): Promise<ZitidSignIn> {
    const { issuer } = this.configured();
    const session = await this.verifyOneTimeToken(issuer, oneTimeToken);
    try {
      const zitidUserId = await this.verifiedSubject(issuer, session.token);
      if (zitidUserId !== session.userId) {
        throw new ZitidRejectedError("the token names another user than the session");
      }
      const expectedGitHubUserId = await this.linkedGitHubAccount(issuer, session.token);
      return { zitidUserId, expectedGitHubUserId };
    } finally {
      await this.signOut(issuer, session.token);
    }
  }

  private async verifyOneTimeToken(
    issuer: string,
    oneTimeToken: string,
  ): Promise<{ token: string; userId: string }> {
    const body = await this.call(`${issuer}/one-time-token/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: oneTimeToken }),
    });
    const parsed = verifiedSession.safeParse(body);
    if (!parsed.success) throw new ZitidRejectedError("unreadable session");
    return { token: parsed.data.session.token, userId: parsed.data.user.id };
  }

  private async verifiedSubject(issuer: string, sessionToken: string): Promise<string> {
    const { audience } = this.configured();
    const parsed = issuedToken.safeParse(
      await this.call(`${issuer}/token`, { headers: bearer(sessionToken) }),
    );
    if (!parsed.success) throw new ZitidRejectedError("unreadable token response");

    this.keys ??= createRemoteJWKSet(new URL(`${issuer}/jwks`), { timeoutDuration: TIMEOUT_MS });
    try {
      const { payload } = await jwtVerify(parsed.data.token, this.keys, {
        issuer,
        audience,
        algorithms: ALGORITHMS,
        requiredClaims: ["sub", "exp"],
      });
      if (typeof payload.sub !== "string" || payload.sub === "") {
        throw new ZitidRejectedError("token has no subject");
      }
      return payload.sub;
    } catch (error) {
      if (error instanceof ZitidRejectedError) throw error;
      // jose's error code names the failed check, never the token itself.
      const code = (error as { code?: unknown }).code;
      throw new ZitidRejectedError(`token failed verification (${String(code ?? "unknown")})`);
    }
  }

  private async linkedGitHubAccount(issuer: string, sessionToken: string): Promise<GitHubUserId> {
    const parsed = linkedAccounts.safeParse(
      await this.call(`${issuer}/list-accounts`, { headers: bearer(sessionToken) }),
    );
    if (!parsed.success) throw new ZitidRejectedError("unreadable linked accounts");

    const github = parsed.data.filter((account) => account.providerId === GITHUB_PROVIDER);
    if (github.length !== 1) throw new ZitidAccountNotLinkedError();

    // 09: Identity is keyed on the GitHub numeric id, so that is what ZitID
    // must have stored. A login or anything else is refused, not interpreted.
    const accountId = github[0]?.accountId ?? "";
    const id = /^[1-9]\d*$/.test(accountId) ? Number(accountId) : NaN;
    if (!Number.isSafeInteger(id)) throw new ZitidRejectedError("GitHub account id is not numeric");
    return gitHubUserId(id);
  }

  /** Best effort: a ZitID session left open expires on its own, and must not fail a sign-in. */
  private async signOut(issuer: string, sessionToken: string): Promise<void> {
    try {
      await this.call(`${issuer}/sign-out`, {
        method: "POST",
        headers: { ...bearer(sessionToken), "Content-Type": "application/json" },
        body: "{}",
      });
    } catch (error) {
      this.logger.warn(`Could not sign the ZitID session out: ${describe(error)}`);
    }
  }

  /** One JSON call to ZitID: bounded in time, never following a redirect. */
  private async call(url: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { Accept: "application/json", ...init.headers },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ZitidRejectedError(`ZitID did not answer (${describe(error)})`);
    }
    if (!response.ok) {
      // The path and status only. The body may echo what was sent.
      this.logger.warn(`ZitID ${new URL(url).pathname} answered ${response.status}`);
      throw new ZitidRejectedError(`ZitID answered ${response.status}`);
    }
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new ZitidRejectedError("ZitID answered with something other than JSON");
    }
  }
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** An error's name, never its message: a fetch error can carry the request. */
function describe(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}
