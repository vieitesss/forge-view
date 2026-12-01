// Payload shared by the review overlay (browser) and the feedback send route (server).
// Type-only: importing this file emits no code.

/** A rectangle in page coordinates (not viewport coordinates). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One comment on a region of a page. */
export interface RegionFeedback {
  /** Page URL at the time the comment was made. */
  url: string;
  viewport: { width: number; height: number };
  rect: Rect;
  /** Visible text inside the rectangle, trimmed and capped (about 1 KB). */
  text: string;
  /** Short CSS paths of the main element(s) the rectangle covers. */
  selectors: string[];
  comment: string;
  /** Base64 PNG of the region crop without the `data:` prefix, or null when capture was refused. */
  image: string | null;
}

/** One free-text comment about the whole page it was made on. */
export interface PageFeedback {
  /** Page URL the comment belongs to. */
  url: string;
  comment: string;
}

/** One free-text comment about the whole prototype. */
export interface GeneralFeedback {
  url: string;
  comment: string;
}

export interface FeedbackPayload {
  regions: RegionFeedback[];
  pages: PageFeedback[];
  general: GeneralFeedback[];
}
