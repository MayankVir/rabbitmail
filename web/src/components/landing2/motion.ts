/** The ease-out curve both reference sites use for their UI: quick start, long soft landing. */
export const EASE = [0.2, 0.7, 0.2, 1] as const;

/** Tailwind arbitrary value for the same curve. */
export const EASE_CSS = "ease-[cubic-bezier(0.2,0.7,0.2,1)]";
