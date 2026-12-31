import { cn } from "@/lib/utils";

/** Each puff is [left, top, width, height] in % of a 2:1 box. The wide base keeps the bottom soft and flat. */
const SHAPES = {
  tall: [
    [6, 52, 88, 44],
    [0, 40, 28, 56],
    [16, 14, 36, 72],
    [38, 0, 42, 84],
    [62, 22, 30, 60],
    [77, 46, 22, 44],
  ],
  wide: [
    [6, 58, 88, 40],
    [0, 42, 30, 58],
    [22, 12, 38, 76],
    [50, 24, 32, 64],
    [70, 46, 27, 52],
  ],
  small: [
    [8, 54, 84, 42],
    [4, 34, 36, 64],
    [30, 6, 44, 88],
    [62, 34, 34, 62],
  ],
} as const;

export function Cloud({ shape = "tall", tone = "white", className, bob }: { shape?: keyof typeof SHAPES; tone?: "white" | "mist"; className?: string; bob?: boolean }) {
  return (
    <div className={cn("rm-cloud aspect-[2/1]", bob && "rm-bob", className)} data-tone={tone} aria-hidden>
      {SHAPES[shape].map(([l, t, w, h], i) => (
        <span key={i} style={{ left: `${l}%`, top: `${t}%`, width: `${w}%`, height: `${h}%` }} />
      ))}
    </div>
  );
}

/** An airmail envelope: white paper, red and blue dashes round the edge, the flap drawn in. */
export function Envelope({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 72 48" className={cn("drop-shadow-[0_10px_14px_rgba(10,20,90,0.35)]", className)} aria-hidden>
      <rect x="1" y="1" width="70" height="46" rx="5" fill="#fff" />
      <rect x="4" y="4" width="64" height="40" rx="3" fill="none" stroke="#e0393e" strokeWidth="4" strokeDasharray="6 12" />
      <rect x="4" y="4" width="64" height="40" rx="3" fill="none" stroke="#2143d6" strokeWidth="4" strokeDasharray="6 12" strokeDashoffset="9" />
      <path d="M9 10 36 29 63 10" fill="none" stroke="#cdd3e0" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
