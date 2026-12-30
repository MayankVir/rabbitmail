"use client"

import { useEffect, useRef, type ComponentPropsWithoutRef } from "react"
import { animate, useInView, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

interface NumberTickerProps extends Omit<ComponentPropsWithoutRef<"span">, "children"> {
  value: number
  /** Seconds for the first count up from zero. Later changes take 70% of this. */
  duration?: number
  delay?: number
  decimalPlaces?: number
  /** Formats each frame, e.g. as a percentage. Defaults to a grouped number. */
  format?: (n: number) => string
}

// Fast at the start, gentle at the end: the number lands quickly without a slow crawl.
const EASE_OUT = [0.16, 1, 0.3, 1] as const

/**
 * Counts up to `value` once it scrolls into view, in about half a second. When the value changes
 * later (a refresh or a new date range) it moves from the number on screen to the new one instead of
 * starting again from zero. With reduced motion it shows the number straight away.
 */
export function NumberTicker({ value, duration = 0.55, delay = 0, decimalPlaces = 0, format, className, ...props }: NumberTickerProps) {
  const ref = useRef<HTMLSpanElement>(null)
  // The number currently on screen; null until the first count has started.
  const shown = useRef<number | null>(null)
  const inView = useInView(ref, { once: true })
  const reduceMotion = useReducedMotion()
  // Callers usually pass an inline formatter; only whether there is one should restart the count.
  const hasFormat = !!format

  const fmt = (n: number) =>
    format
      ? format(n)
      : n.toLocaleString("en-US", { minimumFractionDigits: decimalPlaces, maximumFractionDigits: decimalPlaces })
  const fmtRef = useRef(fmt)
  useEffect(() => {
    fmtRef.current = fmt
  })

  useEffect(() => {
    const el = ref.current
    if (!el || !inView) return
    const first = shown.current === null
    const from = shown.current ?? 0
    const show = (n: number) => {
      shown.current = n
      el.textContent = fmtRef.current(n)
    }
    if (reduceMotion || from === value) {
      show(value)
      return
    }
    const controls = animate(from, value, {
      duration: first ? duration : duration * 0.7,
      delay: first ? delay : 0,
      ease: EASE_OUT,
      // Whole numbers step through whole numbers only.
      onUpdate: (n) => show(hasFormat || decimalPlaces ? n : Math.round(n)),
      onComplete: () => show(value),
    })
    return () => controls.stop()
  }, [value, inView, reduceMotion, duration, delay, decimalPlaces, hasFormat])

  return (
    <span ref={ref} className={cn("inline-block tabular-nums", className)} {...props}>
      {fmt(0)}
    </span>
  )
}
