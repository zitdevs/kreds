import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { deriveAnalyticsDistinctId } from "@kreds/domain";

import type { Env } from "../config/env.js";

/** Already validated by `envSchema`: a bare https origin, a UUID, a `zap_` token. */
export interface AnalyticsSettings {
  readonly origin: string;
  readonly websiteId: string;
  readonly token: string;
}

type AnalyticsEnv = Pick<Env, "ANALYTICS_ORIGIN" | "ANALYTICS_WEBSITE_ID" | "ANALYTICS_TOKEN">;

export function analyticsSettingsFrom(env: AnalyticsEnv): AnalyticsSettings | null {
  const { ANALYTICS_ORIGIN: origin, ANALYTICS_WEBSITE_ID: websiteId, ANALYTICS_TOKEN: token } = env;
  return origin && websiteId && token ? { origin, websiteId, token } : null;
}

type Send = (url: URL, init: RequestInit) => Promise<Response>;

/** Analytics must never hold a sign-in up for longer than this. */
const TIMEOUT_MS = 2_000;
/** A bound on concurrent registrations, so a slow analytics side cannot grow memory. */
const MAX_IN_FLIGHT = 100;

const sha256 = (input: string) => new Uint8Array(createHash("sha256").update(input).digest());

function distinctIdOf(settings: AnalyticsSettings, zitidUserId: string): Promise<string | null> {
  return deriveAnalyticsDistinctId(settings.websiteId, zitidUserId, sha256);
}

/**
 * Tells ZitDevs Analytics which ZitID user a Distinct ID belongs to.
 *
 * Only the Distinct ID and the ZitID user id are sent, server to server; the
 * browser only ever holds the Distinct ID. Best effort by design: the returned
 * function never rejects and never logs, because nothing about analytics is
 * worth failing a sign-in over, or worth writing a person's id to a log for.
 */
export function createIdentityRegistrar(
  settings: AnalyticsSettings | null,
  send: Send = (url, init) => fetch(url, init),
): (zitidUserId: string) => Promise<void> {
  const inFlight = new Set<string>();

  return async (zitidUserId) => {
    if (!settings) return;
    if (inFlight.has(zitidUserId) || inFlight.size >= MAX_IN_FLIGHT) return;
    inFlight.add(zitidUserId);
    try {
      const distinctId = await distinctIdOf(settings, zitidUserId);
      if (!distinctId) return;
      await send(
        new URL(`/api/websites/${settings.websiteId}/analytics/identity`, settings.origin),
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${settings.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ distinctId, zitidUserId }),
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch {
      // Deliberately silent; see above.
    } finally {
      inFlight.delete(zitidUserId);
    }
  };
}

/** Identified product analytics for sign-ins through ZitID. Inert when unconfigured. */
@Injectable()
export class AnalyticsIdentity {
  private readonly settings: AnalyticsSettings | null;
  private readonly registrar: (zitidUserId: string) => Promise<void>;

  constructor(config: ConfigService<Env, true>) {
    this.settings = analyticsSettingsFrom({
      ANALYTICS_ORIGIN: config.get("ANALYTICS_ORIGIN", { infer: true }),
      ANALYTICS_WEBSITE_ID: config.get("ANALYTICS_WEBSITE_ID", { infer: true }),
      ANALYTICS_TOKEN: config.get("ANALYTICS_TOKEN", { infer: true }),
    });
    this.registrar = createIdentityRegistrar(this.settings);
  }

  /** Fire and forget. Returns at once; the request settles, or times out, on its own. */
  register(zitidUserId: string): void {
    void this.registrar(zitidUserId);
  }

  /** The Distinct ID the browser identifies with, or `null` when there is none to give. */
  async distinctIdFor(zitidUserId: string | null): Promise<string | null> {
    if (!this.settings || !zitidUserId) return null;
    return distinctIdOf(this.settings, zitidUserId);
  }
}
