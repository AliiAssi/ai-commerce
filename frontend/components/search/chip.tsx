import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/cn";

const BASE =
  "group inline-flex h-11 items-center gap-2 rounded-el px-3 text-sm whitespace-nowrap transition-colors duration-fast md:h-8 md:px-2.5 md:text-label rtl:text-field";

const STATES = {
  on: "bg-brand-subtle text-ink hover:bg-brand hover:text-brand-contrast",
  off: "text-ink-muted inset-ring inset-ring-border hover:text-ink hover:inset-ring-brand",
} as const;

/** One look for every condition on a search; the caller decides whether it is a link or a toggle. */
export function chipClass(on: boolean): string {
  return cn(BASE, STATES[on ? "on" : "off"]);
}

export function ChipFace({ label, on }: { label: string; on: boolean }) {
  return (
    <>
      <span className={cn(!on && "line-through")}>{label}</span>
      <Icon
        name="plus"
        className={cn(
          "h-3 w-3 shrink-0 text-brand transition-transform duration-fast group-hover:text-current",
          on && "rotate-45",
        )}
      />
    </>
  );
}
