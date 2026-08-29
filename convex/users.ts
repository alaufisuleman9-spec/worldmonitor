/**
 * Canonical per-Clerk-user record + locale capture.
 *
 * Populated by the client on first authenticated session via
 * `api.users.ensureRecord`. Source of truth for: locale (filtering),
 * timezone (display), country (analytics — client-reported, not
 * authoritative), first/last seen.
 *
 * Distinct from `customers` (paid-only, populated by Dodo webhook):
 * `users` covers EVERY Clerk-authenticated user, free or paid.
 *
 * This mutation is PUBLIC (called from the browser via ConvexClient)
 * but trusts ONLY `ctx.auth.getUserIdentity()` for identity, never the
 * request body. Email is server-derived — clients cannot supply it.
 *
 * Failure mode: returns `{ ok: false, reason }` instead of throwing,
 * so a transient validation or auth blip on session init never crashes
 * the auth path. Client retries on next session.
 */
import { mutation } from "./_generated/server";
import { v } from "convex/values";

// Validation invariants. Length-bounded BEFORE regex (defense in depth
// against memory-exhaustion via huge strings).
const MAX_LOCALE_TAG_LEN = 64;
const MAX_LOCALE_PRIMARY_LEN = 8;
const MAX_TIMEZONE_LEN = 64;

// BCP 47 tag: 2-3 letter language + optional regional/script subtags.
// Permissive on the suffix to accept extended tags like "zh-Hant-CN".
const LOCALE_TAG_RE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
// Lowercased primary subtag only.
const LOCALE_PRIMARY_RE = /^[a-z]{2,3}$/;
// ISO 3166-1 alpha-2.
const COUNTRY_RE = /^[A-Z]{2}$/;

// Rate limiting: cap how often a single userId can invoke ensureRecord.
// In-memory map is per-Convex-instance and best-effort — it protects
// against a buggy/hostile client hammering session-init, not a strict
// distributed limit. For a hard guarantee across instances, back this
// with a Convex table.
const RATE_LIMIT_WINDOW_MS = 10_000; // 10s
const RATE_LIMIT_MAX_CALLS = 3; // max calls per userId per window
const rateLimitState = new Map<string, { count: number; windowStart: number }>();

function isRateLimited(userId: string): boolean {
  const now = Date.now();
  const entry = rateLimitState.get(userId);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    rateLimitState.set(userId, { count: 1, windowStart: now });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX_CALLS;
}

function isValidTimezone(tz: string): boolean {
  // Use try/catch around `new Intl.DateTimeFormat(undefined, { timeZone })`
  // rather than `Intl.supportedValuesOf('timeZone').includes(...)`. The
  // latter may not be available in the Convex runtime AND can reject
  // valid IANA aliases. Constructor-based check is the canonical
  // validation pattern.
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const ensureRecord = mutation({
  args: {
    localeTag: v.string(),
    localePrimary: v.string(),
    timezone: v.optional(v.string()),
    country: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // ──── Validation ────
    if (
      args.localeTag.length > MAX_LOCALE_TAG_LEN ||
      !LOCALE_TAG_RE.test(args.localeTag)
    ) {
      console.warn(
        `[users:ensureRecord] invalid localeTag rejected: ${args.localeTag.slice(0, 64)}`,
      );
      return { ok: false as const, reason: "invalid-input" as const, field: "localeTag" };
    }
    if (
      args.localePrimary.length > MAX_LOCALE_PRIMARY_LEN ||
      !LOCALE_PRIMARY_RE.test(args.localePrimary)
    ) {
      console.warn(
        `[users:ensureRecord] invalid localePrimary rejected: ${args.localePrimary.slice(0, 64)}`,
      );
      return { ok: false as const, reason: "invalid-input" as const, field: "localePrimary" };
    }
    if (args.timezone !== undefined) {
      if (args.timezone.length > MAX_TIMEZONE_LEN || !isValidTimezone(args.timezone)) {
        console.warn(
          `[users:ensureRecord] invalid timezone rejected: ${args.timezone.slice(0, 64)}`,
        );
        return { ok: false as const, reason: "invalid-input" as const, field: "timezone" };
      }
    }
    if (args.country !== undefined && !COUNTRY_RE.test(args.country)) {
      console.warn(
        `[users:ensureRecord] invalid country rejected: ${args.country.slice(0, 64)}`,
      );
      return { ok: false as const, reason: "invalid-input" as const, field: "country" };
    }

    // ──── Auth ────
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return { ok: false as const, reason: "unauthenticated" as const };
    }
    const userId = identity.subject;

    // ──── Rate limit ────
    if (isRateLimited(userId)) {
      console.warn(`[users:ensureRecord] rate limit exceeded for userId: ${userId}`);
      return { ok: false as const, reason: "rate-limited" as const };
    }

    // Email may be empty for phone-only signups; treated as "no email
    // observed yet" — we'll fill it on a later call when one is added.
    const incomingEmail = (identity.email ?? "").trim();
    const incomingNormalizedEmail = incomingEmail.toLowerCase();
    // Clerk's identity token includes email_verified when an email is
    // present. Treated as unknown/false if absent rather than assumed true.
    const incomingEmailVerified = identity.email_verified === true;

    // ──── Upsert ────
    const now = Date.now();
    const existing = await ctx.db
      .query("users")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();

    if (existing) {
      const patch: Record<string, unknown> = {
        localeTag: args.localeTag,
        localePrimary: args.localePrimary,
        lastSeenAt: now,
      };
      if (args.timezone !== undefined) patch.timezone = args.timezone;
      if (args.country !== undefined) patch.country = args.country;
      if (incomingEmail.length > 0) {
        patch.email = incomingEmail;
        patch.normalizedEmail = incomingNormalizedEmail;
        patch.emailVerified = incomingEmailVerified;
      }
      await ctx.db.patch(existing._id, patch);
      return { ok: true as const, action: "patched" as const };
    }

    await ctx.db.insert("users", {
      userId,
      email: incomingEmail.length > 0 ? incomingEmail : undefined,
      normalizedEmail:
        incomingNormalizedEmail.length > 0 ? incomingNormalizedEmail : undefined,
      emailVerified: incomingEmail.length > 0 ? incomingEmailVerified : undefined,
      localeTag: args.localeTag,
      localePrimary: args.localePrimary,
      timezone: args.timezone,
      country: args.country,
      firstSeenAt: now,
      lastSeenAt: now,
    });
    return { ok: true as const, action: "inserted" as const };
  },
});
