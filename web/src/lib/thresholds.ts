/**
 * When sending is paused for bounces or complaints. These mirror the API's defaults
 * (server/src/lib/services.ts, reputation and domainReputation); only hard bounces count.
 *  - A custom domain is judged on its own over 7 days: warning emails from 3%, paused at 5%.
 *  - Inboxes on the shared domain are judged together over 24 hours: paused at 4%.
 *  - Complaints pause sending at 0.1% in both cases.
 */
export const THRESHOLDS = {
  domainBounceWarn: 0.03,
  domainBouncePause: 0.05,
  sharedBouncePause: 0.04,
  complaintPause: 0.001,
} as const;

/** One sentence for captions and footnotes. */
export const THRESHOLD_NOTE =
  "Only hard bounces count. A custom domain gets warning emails from 3% and is paused at 5% (over 7 days); inboxes on the shared domain are paused at 4% (over 24 hours). Complaints pause sending at 0.1%.";
