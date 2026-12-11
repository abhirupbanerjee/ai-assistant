// __Host- prevents a generated sibling site from cookie-tossing the app session.
export const sessionTokenCookieName = process.env.SITE_HOSTING_ENABLED === 'true' && process.env.NODE_ENV === 'production'
  ? '__Host-next-auth.session-token' : '__Secure-next-auth.session-token';
