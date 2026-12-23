import type { CSSProperties } from "react";

import { cn } from "@/lib/cn";

const DOTS = [
  [21, 15.6],
  [16.6, 15.6],
  [13.2, 15.6],
  [8.2, 4.6],
  [4.8, 4.6],
] as const;

/** بيت in the store's icon line. Its dots light in reading order while a search is running. */
export function SearchMark({
  busy = false,
  className,
}: {
  busy?: boolean;
  className?: string;
}) {
  return (
    <svg
      className={cn("search-mark h-6 w-6 shrink-0 text-brand", className)}
      data-busy={busy || undefined}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 10.5H22V6M17 10.5V6M12 10.5V6" />
      {DOTS.map(([cx, cy], index) => (
        <circle
          key={cx}
          cx={cx}
          cy={cy}
          r="1.35"
          fill="currentColor"
          stroke="none"
          style={{ "--i": index } as CSSProperties}
        />
      ))}
    </svg>
  );
}
