"use client";

/**
 * Shared motion for the console. Short, quiet movements (≤ 250ms, small offsets) so the UI feels
 * responsive without getting in the way. Everything falls back to no movement when the OS asks
 * for reduced motion: motion's MotionConfig handles JS animations, globals.css handles CSS ones.
 */
import { AnimatePresence, MotionConfig, motion, type HTMLMotionProps } from "motion/react";

export { AnimatePresence, motion };

export const EASE = [0.22, 1, 0.36, 1] as const;

export function MotionRoot({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.22, ease: EASE }}>
      {children}
    </MotionConfig>
  );
}

/** Fade and rise a few pixels on mount. */
export function FadeIn({ delay = 0, y = 6, className, children, ...rest }: HTMLMotionProps<"div"> & { delay?: number; y?: number }) {
  return (
    <motion.div initial={{ opacity: 0, y }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE, delay }} className={className} {...rest}>
      {children}
    </motion.div>
  );
}

/** Children of a Stagger that use `staggerItem` variants appear one after another. */
export const staggerParent = {
  hidden: {},
  show: { transition: { staggerChildren: 0.03, delayChildren: 0.02 } },
};
export const staggerItem = {
  hidden: { opacity: 0, y: 4 },
  show: { opacity: 1, y: 0, transition: { duration: 0.2, ease: EASE } },
};

/** Height-animated show/hide for expandable content. */
export function Collapse({ open, children, className }: { open: boolean; children: React.ReactNode; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="c"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.22, ease: EASE }}
          className={className}
          style={{ overflow: "hidden" }}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
