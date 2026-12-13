"use client";

import { useEffect, useRef, useState } from "react";

import { isWinter, loadSnow, type MountSnow } from "@/components/storefront/snow";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/cn";

const PREF_KEY = "beit_snow";

function readOn(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

function writeOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, "off");
  } catch {
    // storage blocked: the choice lasts for this visit only
  }
}

export function HomeSnow() {
  const layerRef = useRef<HTMLDivElement>(null);
  const [mount, setMount] = useState<MountSnow | null>(null);
  const [on, setOn] = useState(true);

  useEffect(() => {
    if (!isWinter()) return;
    let cancelled = false;
    loadSnow()
      .then((next) => {
        if (cancelled) return;
        setOn(readOn());
        setMount(() => next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const layer = layerRef.current;
    if (!mount || !on || !layer) return;
    return mount(layer);
  }, [mount, on]);

  if (!mount) return null;

  const toggle = () => {
    writeOn(!on);
    setOn(!on);
  };

  return (
    <>
      {on && (
        <div
          ref={layerRef}
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-30"
        />
      )}
      <button
        type="button"
        onClick={toggle}
        aria-pressed={on}
        aria-label={on ? "Stop the snow" : "Let it snow"}
        title={on ? "Stop the snow" : "Let it snow"}
        className={cn(
          "fixed bottom-4 left-4 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-border bg-surface shadow-pop transition-colors duration-fast hover:border-brand hover:text-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 sm:bottom-5 sm:left-5",
          on ? "text-brand" : "text-ink-muted",
        )}
      >
        <Icon name="snow" className="h-5 w-5" />
      </button>
    </>
  );
}
