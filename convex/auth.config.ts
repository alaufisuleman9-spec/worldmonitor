const domain = process.env.CLERK_JWT_ISSUER_DOMAIN;
if (!domain) throw new Error('CLERK_JWT_ISSUER_DOMAIN is not set');

export default {
  providers: [
    {
      domain,
      // "convex" here is NOT an arbitrary string — it must exactly match
      // the name of the JWT template configured in the Clerk dashboard
      // (Clerk Dashboard > JWT Templates). Convex validates incoming JWTs
      // against this applicationID as the expected `aud` claim. If the
      // Clerk JWT template is ever renamed, this string must be updated
      // to match, or all authenticated requests will silently fail
      // identity resolution (ctx.auth.getUserIdentity() returns null
      // rather than throwing, so failures here manifest downstream as
      // "unauthenticated" errors, not auth-config errors).
      applicationID: "convex",
    },
  ],
};
