/**
 * Runtime feature flags.
 *
 * Prefer explicit environment variables for coarse on/off toggles so rollouts
 * can be controlled without a code deploy.
 */

/**
 * Mobile edge-to-edge header refactor:
 * Removes the permanent top padding band on mobile and replaces it with a
 * scroll-start spacer + local clearance for welcome/summary/offline states.
 * Enabled by default; set the environment variable to "false" to roll back.
 */
export const EDGE_TO_EDGE_MOBILE_HEADER =
  process.env.NEXT_PUBLIC_EDGE_TO_EDGE_MOBILE_HEADER !== 'false';

// Only the Chat route on a touch-only phone can use this layout. Rebuild to roll back.
export const MOBILE_CHAT_V2 = process.env.NEXT_PUBLIC_MOBILE_CHAT_V2 !== 'false';

// Desktop Chat only. Set to false at build time to restore the original desktop UI.
export const DESKTOP_CHAT_V2 = process.env.NEXT_PUBLIC_DESKTOP_CHAT_V2 !== 'false';
