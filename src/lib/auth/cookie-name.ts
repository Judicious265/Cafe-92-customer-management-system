// Shared by the session code and the proxy. In production the __Host- prefix makes browsers
// require Secure, Path=/ and no Domain, which blocks cookie-injection from sibling subdomains.
export const SESSION_COOKIE =
  process.env.NODE_ENV === "production" ? "__Host-c92_session" : "c92_session";
