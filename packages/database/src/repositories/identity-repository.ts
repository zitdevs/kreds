import { and, eq, isNull } from "drizzle-orm";
import {
  fromDate,
  gitHubLogin,
  gitHubUserId,
  userId as toUserId,
  type ActorType,
  type GitHubIdentity,
  type GitHubUserId,
  type IdentityStatus,
  type User,
} from "@kreds/domain";

import type { Database } from "../client.js";
import { gitHubIdentities, users } from "../schema/index.js";

interface IdentityRow {
  gitHubUserId: number;
  login: string;
  avatarUrl: string | null;
  actorType: ActorType;
  status: IdentityStatus;
  userId: string | null;
  claimedAt: Date | null;
  observedAt: Date;
}

/** Rows in, domain types out. Nothing above this layer sees a database row. */
function toDomain(row: IdentityRow): GitHubIdentity {
  return {
    gitHubUserId: gitHubUserId(row.gitHubUserId),
    login: gitHubLogin(row.login),
    actorType: row.actorType,
    status: row.status,
    ...(row.userId ? { userId: toUserId(row.userId) } : {}),
    claimedAt: row.claimedAt ? fromDate(row.claimedAt) : null,
    observedAt: fromDate(row.observedAt),
  };
}

/** What GitHub tells us about a person, either from OAuth or from a webhook payload. */
export interface GitHubProfile {
  readonly gitHubUserId: GitHubUserId;
  readonly login: string;
  readonly avatarUrl?: string | null;
  readonly displayName?: string | null;
  readonly email?: string | null;
}

export interface ClaimResult {
  readonly user: User;
  readonly identity: GitHubIdentity;
  /**
   * True when this sign-in attached an identity that already existed.
   *
   * 09: Identity: "Your Kreds history starts before your Kreds account does."
   * The product shows a different first screen in this case, because the person
   * arrives to a balance they earned rather than one they were handed.
   */
  readonly hadPriorHistory: boolean;
}

/** An identity together with the account that claimed it. */
export interface Account {
  readonly user: User;
  readonly identity: GitHubIdentity;
  /** Mirrored from GitHub, so it can be absent. */
  readonly avatarUrl: string | null;
  /**
   * The ZitID user this account signs in as, or `null` for one that has only
   * ever signed in through GitHub directly. Server-side only.
   */
  readonly zitidUserId: string | null;
}

/** What a ZitID sign-in hands to `claimWithZitid`. */
export interface ZitidClaim {
  /** The verified `sub` of the ZitID token. */
  readonly zitidUserId: string;
  /** What GitHub itself said, through Kreds' own OAuth App, about who signed in. */
  readonly profile: GitHubProfile;
}

/**
 * The ZitID user and the GitHub identity disagree with what is already linked:
 * the ZitID user belongs to another GitHub identity, or the account already
 * belongs to another ZitID user. Nothing was written.
 */
export class ZitidLinkConflictError extends Error {
  constructor() {
    super("This ZitID account is linked to a different Kreds account.");
    this.name = "ZitidLinkConflictError";
  }
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Postgres' `unique_violation`, whether or not the driver error was wrapped. */
function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

export class IdentityRepository {
  constructor(private readonly db: Database) {}

  /**
   * The identity and its account in one read.
   *
   * A session check needs both: the person's name lives on the account, the
   * handle and avatar are mirrored from GitHub onto the identity. Returning
   * them separately would make every caller do this join by hand.
   *
   * `null` when the identity is unknown or still unclaimed, which is the same
   * answer a caller needs in both cases: there is nobody signed in.
   */
  async findAccount(id: GitHubUserId): Promise<Account | null> {
    const [row] = await this.db
      .select({ identity: gitHubIdentities, account: users })
      .from(gitHubIdentities)
      .innerJoin(users, eq(gitHubIdentities.userId, users.id))
      .where(eq(gitHubIdentities.gitHubUserId, id))
      .limit(1);

    if (!row) return null;
    return {
      user: {
        id: toUserId(row.account.id),
        gitHubUserId: gitHubUserId(row.identity.gitHubUserId),
        displayName: row.account.displayName,
        createdAt: fromDate(row.account.createdAt),
      },
      identity: toDomain(row.identity),
      avatarUrl: row.identity.avatarUrl,
      zitidUserId: row.account.zitidUserId,
    };
  }

  async findByGitHubUserId(id: GitHubUserId): Promise<GitHubIdentity | null> {
    const [row] = await this.db
      .select()
      .from(gitHubIdentities)
      .where(eq(gitHubIdentities.gitHubUserId, id))
      .limit(1);
    return row ? toDomain(row) : null;
  }

  /**
   * Record an identity Kreds has seen acting on GitHub, without claiming it.
   *
   * Law XVII, Unclaimed Identity Can Have History: a GitHub identity may earn
   * before it has a Kreds account, so observing one is a normal write rather
   * than a special case. Law XVIII keeps it passive until someone signs in.
   *
   * The login is refreshed on every observation because GitHub handles change,
   * and a stale one in the interface is confusing. The row is still keyed on
   * the numeric id, so refreshing the display name changes nothing that
   * matters.
   *
   * Note what this does **not** do: it never sets `actorType`. Classification
   * comes from the registry described in 03: Pull Requests, which is not built
   * yet, so an observed identity stays `UNKNOWN` and therefore earns nothing.
   * That is the correct failure direction, and it is Law XVI's own reasoning:
   * crediting a bot cannot be cleanly undone, while crediting a human late can.
   */
  async observe(profile: GitHubProfile): Promise<GitHubIdentity> {
    const [row] = await this.db
      .insert(gitHubIdentities)
      .values({
        gitHubUserId: profile.gitHubUserId,
        login: profile.login,
        avatarUrl: profile.avatarUrl ?? null,
      })
      .onConflictDoUpdate({
        target: gitHubIdentities.gitHubUserId,
        // Contribution events name an actor by id and login only. An
        // observation without an avatar keeps the one already known, or every
        // ingested merge would blank the person's picture until they signed in
        // again. A sign-in, which does carry it, still refreshes it.
        set: profile.avatarUrl
          ? { login: profile.login, avatarUrl: profile.avatarUrl }
          : { login: profile.login },
      })
      .returning();

    if (!row) throw new Error(`failed to observe GitHub identity ${profile.gitHubUserId}.`);
    return toDomain(row);
  }

  /**
   * Record what an identity is.
   *
   * `observe` deliberately never sets this, because when it was written there
   * was no evidence to set it from. There is now, for the part that needs no
   * heuristic: GitHub states whether an account is a `Bot`, and Core reads that
   * and nothing subtler. Everything beyond it stays with the Risk Engine.
   *
   * `UNKNOWN` is refused rather than written. 03 requires an unclassified actor
   * to fail closed, and it already does that by default; overwriting a known
   * classification back to unknown would undo a decision rather than record
   * one, and is the shape a reclassification attack would take.
   *
   * @returns whether the stored classification changed. A change from `HUMAN`
   * is what 24 lists as a trigger that removes points already awarded, so the
   * caller needs to know it happened.
   */
  async classify(id: GitHubUserId, actorType: ActorType): Promise<boolean> {
    if (actorType === "UNKNOWN") return false;

    const [row] = await this.db
      .select({ actorType: gitHubIdentities.actorType })
      .from(gitHubIdentities)
      .where(eq(gitHubIdentities.gitHubUserId, id))
      .limit(1);
    if (!row || row.actorType === actorType) return false;

    await this.db
      .update(gitHubIdentities)
      .set({ actorType })
      .where(eq(gitHubIdentities.gitHubUserId, id));
    return true;
  }

  /**
   * Attach a Kreds account to a GitHub identity, creating the account if this
   * is the first sign-in.
   *
   * Three cases, and the middle one is the point of the whole design:
   *
   * 1. Already claimed. Return the existing account. Signing in again is not an
   *    event.
   * 2. Observed but unclaimed. Create the account and attach it. Whatever the
   *    identity earned while unclaimed is already attached to this row, so it
   *    comes along without being moved (Law XVII).
   * 3. Never seen. Create both.
   *
   * The whole thing runs in one transaction. A half-applied claim would leave
   * an account with no identity or an identity pointing at nothing, and the
   * second is indistinguishable from an unclaimed identity that has quietly
   * lost its history.
   */
  async claim(profile: GitHubProfile): Promise<ClaimResult> {
    return this.db.transaction((tx) => this.claimIn(tx, profile));
  }

  /**
   * `claim`, for a sign-in that came through ZitID, and the link between the
   * ZitID user and the account, in one transaction.
   *
   * The GitHub id is still the identity (09: Identity). The ZitID user id is a
   * second key on the account, written once and checked on every sign-in
   * after:
   *
   * - an account already linked to this ZitID user must be the one that holds
   *   this GitHub identity, or the sign-in is refused;
   * - otherwise the identity is claimed exactly as `claim` does, and the link
   *   is written where the account has none;
   * - an account already linked to a different ZitID user is refused.
   *
   * Never links by email: an address is contact, and GitHub lets people change
   * it. A refusal throws `ZitidLinkConflictError` and writes nothing.
   *
   * Two first sign-ins racing for the same person both try to write the link;
   * the unique constraint lets one through and aborts the other, which is then
   * read again and lands on the account the winner created.
   */
  async claimWithZitid(claim: ZitidClaim): Promise<ClaimResult> {
    try {
      return await this.db.transaction((tx) => this.claimWithZitidIn(tx, claim));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.db.transaction((tx) => this.claimWithZitidIn(tx, claim));
    }
  }

  private async claimWithZitidIn(tx: Transaction, claim: ZitidClaim): Promise<ClaimResult> {
    const { zitidUserId, profile } = claim;

    const [linked] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.zitidUserId, zitidUserId))
      .limit(1);
    if (linked) {
      const [held] = await tx
        .select({ gitHubUserId: gitHubIdentities.gitHubUserId })
        .from(gitHubIdentities)
        .where(
          and(
            eq(gitHubIdentities.userId, linked.id),
            eq(gitHubIdentities.gitHubUserId, profile.gitHubUserId),
          ),
        )
        .limit(1);
      if (!held) throw new ZitidLinkConflictError();
    }

    const result = await this.claimIn(tx, profile);
    if (linked) {
      // `claimIn` found the identity claimed by this same account.
      if (result.user.id !== linked.id) throw new ZitidLinkConflictError();
      return result;
    }

    const [written] = await tx
      .update(users)
      .set({ zitidUserId })
      .where(and(eq(users.id, result.user.id), isNull(users.zitidUserId)))
      .returning({ id: users.id });
    if (!written) throw new ZitidLinkConflictError();
    return result;
  }

  private async claimIn(tx: Transaction, profile: GitHubProfile): Promise<ClaimResult> {
    const [existing] = await tx
      .select()
      .from(gitHubIdentities)
      .where(eq(gitHubIdentities.gitHubUserId, profile.gitHubUserId))
      .limit(1);

    if (existing?.status === "CLAIMED" && existing.userId) {
      const [account] = await tx.select().from(users).where(eq(users.id, existing.userId)).limit(1);
      if (account) {
        // Mirror GitHub's current facts. Without this a rename never reaches
        // anyone who has already signed in, which is exactly the population
        // that sees it, and 09: Identity's whole point is that the handle is
        // display rather than identity: refreshing it moves nothing.
        //
        // The account's own `displayName` and `email` are left alone. Those
        // belong to the Kreds account rather than to GitHub, and overwriting
        // them on every sign-in would silently undo an edit the moment a
        // profile page exists.
        const [refreshed] = await tx
          .update(gitHubIdentities)
          .set({ login: profile.login, avatarUrl: profile.avatarUrl ?? null })
          .where(eq(gitHubIdentities.gitHubUserId, profile.gitHubUserId))
          .returning();

        return {
          user: {
            id: toUserId(account.id),
            gitHubUserId: gitHubUserId(existing.gitHubUserId),
            displayName: account.displayName,
            createdAt: fromDate(account.createdAt),
          },
          identity: toDomain(refreshed ?? existing),
          hadPriorHistory: false,
        };
      }
    }

    const [account] = await tx
      .insert(users)
      .values({
        displayName: profile.displayName?.trim() || profile.login,
        email: profile.email ?? null,
      })
      .returning();
    if (!account) throw new Error(`failed to create a Kreds account for ${profile.login}.`);

    const [identity] = await tx
      .insert(gitHubIdentities)
      .values({
        gitHubUserId: profile.gitHubUserId,
        login: profile.login,
        avatarUrl: profile.avatarUrl ?? null,
        status: "CLAIMED",
        userId: account.id,
        claimedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: gitHubIdentities.gitHubUserId,
        set: {
          login: profile.login,
          avatarUrl: profile.avatarUrl ?? null,
          status: "CLAIMED",
          userId: account.id,
          claimedAt: new Date(),
        },
      })
      .returning();
    if (!identity) throw new Error(`failed to claim GitHub identity ${profile.gitHubUserId}.`);

    return {
      user: {
        id: toUserId(account.id),
        gitHubUserId: gitHubUserId(identity.gitHubUserId),
        displayName: account.displayName,
        createdAt: fromDate(account.createdAt),
      },
      identity: toDomain(identity),
      hadPriorHistory: existing !== undefined && existing.status !== "CLAIMED",
    };
  }
}
