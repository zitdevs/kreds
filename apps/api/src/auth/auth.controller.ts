import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";

import {
  Authorizations,
  Consents,
  IdentityRepository,
  ZitidLinkConflictError,
} from "@kreds/database";
import { gitHubUserId, PUBLIC_ACTIVITY_CONSENT } from "@kreds/domain";

import { AnalyticsIdentity } from "../analytics/analytics-identity.js";
import type { Env } from "../config/env.js";
import { GitHubOAuthService, type GrantedToken } from "./github-oauth.service.js";
import {
  OAUTH_STATE_COOKIE,
  SESSION_COOKIE,
  SessionService,
  type OAuthState,
} from "./session.service.js";
import { ZitidAccountNotLinkedError, ZitidRejectedError, ZitidService } from "./zitid.service.js";

/** How the GitHub leg of a sign-in ended. */
type SignInOutcome =
  | { readonly kind: "signed-in"; readonly hadPriorHistory: boolean }
  | { readonly kind: "mismatch" }
  | { readonly kind: "conflict" };

interface SessionUser {
  readonly id: string;
  /** The person's name. */
  readonly displayName: string;
  /** Their GitHub handle. Mutable, and never an identifier (09: Identity). */
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly gitHubUserId: number;
}

/**
 * Phase 1, in one endpoint pair: OAuth answers "who are you", and the answer is
 * attached to a GitHub identity that may already have a history.
 *
 * Signing in is also 26's Community path, "Connect GitHub -> join Community ->
 * public contribution discovery". The sign-in page shows the public-activity
 * consent directly above the button, and continuing is agreeing to it, so the
 * callback keeps the sign-in grant and records that consent. The two are one
 * act: no consent is recorded without a stored grant, and no grant is stored
 * for a round trip that showed no consent.
 */
@Controller("auth")
export class AuthController {
  private readonly appUrl: string;
  /**
   * `true` when the instance signs in through ZitID first. The GitHub leg is
   * then reachable only from the ZitID leg, and still runs through Kreds' own
   * OAuth App, which is what proves the GitHub identity.
   */
  private readonly throughZitid: boolean;

  constructor(
    private readonly oauth: GitHubOAuthService,
    private readonly sessions: SessionService,
    private readonly identities: IdentityRepository,
    config: ConfigService<Env, true>,
    // `null` when no `TOKEN_ENCRYPTION_KEY` is configured. Sign-in still works;
    // nothing is stored and no consent is recorded, and `/access/status` tells
    // the dashboard reading is not available here.
    @Optional() @Inject(Authorizations) private readonly authorizations: Authorizations | null,
    private readonly consents: Consents,
    private readonly zitid?: ZitidService,
    // Inert unless `ANALYTICS_*` is configured, which a self-hosted instance
    // never needs to do.
    @Optional() private readonly analytics?: AnalyticsIdentity,
  ) {
    this.appUrl = config.get("KREDS_APP_URL", { infer: true });
    this.throughZitid = config.get("AUTH_PROVIDER", { infer: true }) === "zitid";
  }

  /**
   * Start the flow. The state cookie is what makes the callback trustworthy,
   * and it carries the version of the consent text the sign-in page shows,
   * decided here rather than taken from the browser.
   */
  @Get("github")
  start(@Res() response: Response): void {
    if (this.throughZitid && this.zitid) {
      const state = this.sessions.issueState(
        response,
        "ZITID_SIGN_IN",
        PUBLIC_ACTIVITY_CONSENT.version,
      );
      response.redirect(this.zitid.socialStartUrl(state));
      return;
    }
    const state = this.sessions.issueState(response, "SIGN_IN", PUBLIC_ACTIVITY_CONSENT.version);
    response.redirect(this.oauth.authorizeUrl(state));
  }

  /**
   * ZitID sends the person back here with a one-time token.
   *
   * What ZitID says is checked with ZitID directly, server to server, and the
   * ZitID session is ended. Then the person goes through Kreds' own GitHub
   * authorize, exactly as a direct sign-in does, with a state that carries the
   * ZitID user and the GitHub account ZitID linked. That second leg is what
   * proves the identity (Law XXXV) and grants public-activity reading; ZitID's
   * own GitHub grant is never used for either.
   */
  @Get("callback/zitid")
  async zitidCallback(
    @Req() request: Request,
    @Res() response: Response,
    @Query("state") state?: string,
    @Query("ott") ott?: string,
  ): Promise<void> {
    if (!this.throughZitid || !this.zitid) throw new NotFoundException();

    const cookies = request.cookies as Record<string, string | undefined> | undefined;
    const opened = this.sessions.consumeState(
      response,
      cookies?.[OAUTH_STATE_COOKIE],
      state,
      "ZITID_SIGN_IN",
    );
    if (!opened) {
      throw new BadRequestException("This sign-in link is stale. Start again from Kreds.");
    }
    if (!ott) throw new BadRequestException("ZitID did not return a sign-in token.");

    let signedIn;
    try {
      signedIn = await this.zitid.resolveSignIn(ott);
    } catch (error) {
      if (error instanceof ZitidAccountNotLinkedError) {
        response.redirect(`${this.appUrl}/?signin=account_not_linked`);
        return;
      }
      if (error instanceof ZitidRejectedError) {
        throw new UnauthorizedException("ZitID could not confirm the sign-in.");
      }
      throw error;
    }

    const next = this.sessions.issueState(response, "SIGN_IN", opened.consentVersion ?? undefined, {
      zitidUserId: signedIn.zitidUserId,
      expectedGitHubUserId: signedIn.expectedGitHubUserId,
    });
    response.redirect(this.oauth.authorizeUrl(next));
  }

  /**
   * GitHub sends the person back here.
   *
   * The path matches the one already published in `.env.example` and the
   * self-hosting guide, so an instance configured against those docs works
   * without editing its OAuth App.
   */
  @Get("callback/github")
  async callback(
    @Req() request: Request,
    @Res() response: Response,
    @Query("code") code?: string,
    @Query("state") state?: string,
    @Query("error") error?: string,
  ): Promise<void> {
    // The person pressed Cancel on GitHub's consent screen. Not an error worth
    // a stack trace, just a sign-in that did not happen.
    if (error) {
      response.redirect(`${this.appUrl}/?signin=cancelled`);
      return;
    }

    const cookies = request.cookies as Record<string, string | undefined> | undefined;
    const opened = this.sessions.consumeState(response, cookies?.[OAUTH_STATE_COOKIE], state);
    // Under ZitID the GitHub leg only completes a ZitID leg. A plain state can
    // only predate the switch, and is as stale as any other.
    if (!opened || (this.throughZitid && !opened.zitid)) {
      throw new BadRequestException("This sign-in link is stale. Start again from Kreds.");
    }
    if (!code) throw new BadRequestException("GitHub did not return an authorization code.");
    const link = opened.zitid;

    const outcome = await this.oauth.withSignInGrant(
      code,
      async (profile, grant): Promise<SignInOutcome> => {
        // GitHub, asked through Kreds' own app, is the evidence. If it names
        // somebody other than the account ZitID linked, nobody signs in and
        // the grant is dropped unstored.
        if (link && profile.gitHubUserId !== link.expectedGitHubUserId) return { kind: "mismatch" };

        const gitHubProfile = {
          gitHubUserId: profile.gitHubUserId,
          login: profile.login,
          displayName: profile.displayName,
          email: profile.email,
          avatarUrl: profile.avatarUrl,
        };
        let claimed;
        try {
          claimed = link
            ? await this.identities.claimWithZitid({
                zitidUserId: link.zitidUserId,
                profile: gitHubProfile,
              })
            : await this.identities.claim(gitHubProfile);
        } catch (error) {
          if (error instanceof ZitidLinkConflictError) return { kind: "conflict" };
          throw error;
        }

        this.sessions.issueSession(response, {
          userId: claimed.user.id,
          gitHubUserId: profile.gitHubUserId,
        });

        await this.keepPublicActivityGrant(claimed.user.id, grant, opened);
        return { kind: "signed-in", hadPriorHistory: claimed.hadPriorHistory };
      },
    );

    if (outcome.kind !== "signed-in") {
      response.redirect(`${this.appUrl}/?signin=${outcome.kind}`);
      return;
    }
    if (link) this.registerForAnalytics(link.zitidUserId);
    // 09: Identity, "Your Kreds history starts before your Kreds account does."
    // The product shows a different first screen when work was already waiting.
    response.redirect(`${this.appUrl}/?welcome=${outcome.hadPriorHistory ? "returning" : "new"}`);
  }

  /**
   * Store the sign-in grant and record the consent it was given under.
   *
   * Never narrows a live grant: somebody who already granted private access
   * keeps that token and its reach, and still has their public consent
   * recorded, because they just agreed to it again.
   *
   * Stores nothing, and records nothing, when this instance has no key, when
   * GitHub granted nothing, or when the round trip showed no consent text.
   * The grant comes first, so a consent never exists without a token behind it.
   */
  private async keepPublicActivityGrant(
    userId: string,
    grant: GrantedToken,
    state: OAuthState,
  ): Promise<void> {
    if (!this.authorizations || !state.consentVersion || grant.scopes.length === 0) return;

    await this.authorizations.grant(grant.gitHubUserId, grant.token, grant.scopes, {
      keepBroader: true,
    });
    await this.consents.record({
      gitHubUserId: grant.gitHubUserId,
      userId,
      kind: "PUBLIC_ACTIVITY",
      version: state.consentVersion,
      at: new Date(),
    });
  }

  /**
   * Fire and forget, after the sign-in has fully succeeded. Only sign-ins
   * through ZitID are identified, and nothing about analytics, a failure
   * included, may change how a sign-in ends.
   */
  private registerForAnalytics(zitidUserId: string): void {
    try {
      this.analytics?.register(zitidUserId);
    } catch {
      // Best effort. Nothing is logged: the only detail would be the person.
    }
  }

  /**
   * Who the caller is, or `null`. The web app's session check.
   *
   * `analyticsId` is present only when this instance has identified analytics
   * configured and the account is linked to ZitID. It is the pseudonymous
   * Distinct ID, never the ZitID user id it is derived from.
   */
  @Get("session")
  async session(
    @Req() request: Request,
  ): Promise<{ user: SessionUser | null; analyticsId?: string }> {
    const cookies = request.cookies as Record<string, string | undefined> | undefined;
    const payload = this.sessions.readSession(cookies?.[SESSION_COOKIE]);
    if (!payload) return { user: null };

    // Read through to the database rather than trusting the cookie's copy. A
    // renamed handle or a revoked account should take effect immediately, not
    // whenever the session happens to expire.
    const account = await this.identities.findAccount(gitHubUserId(payload.gitHubUserId));
    if (!account || account.user.id !== payload.userId) return { user: null };

    const analyticsId = await this.analyticsIdFor(account.zitidUserId);
    return {
      user: {
        id: account.user.id,
        // The person's name, not their GitHub handle. Both are returned
        // because they are different things and the interface shows both.
        displayName: account.user.displayName,
        login: account.identity.login,
        avatarUrl: account.avatarUrl,
        gitHubUserId: payload.gitHubUserId,
      },
      ...(analyticsId ? { analyticsId } : {}),
    };
  }

  /** `null` rather than a failed session check, whatever analytics does. */
  private async analyticsIdFor(zitidUserId: string | null): Promise<string | null> {
    try {
      return (await this.analytics?.distinctIdFor(zitidUserId)) ?? null;
    } catch {
      return null;
    }
  }

  @Post("signout")
  signOut(@Res() response: Response): void {
    this.sessions.clearSession(response);
    response.status(204).send();
  }
}
