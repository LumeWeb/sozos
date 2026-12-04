/**
 * The focus ring, as a utility list. A base-layer rule is outranked by the utility
 * it is meant to sit beside; this is the class list a call site applies. A ring
 * that is occasionally missing is worse than one occasionally doubled.
 */
export const FOCUS_RING_CLASS =
  'focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-ring focus-visible:outline-offset-3'
