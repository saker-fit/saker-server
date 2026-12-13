"use client";

import { useEffect, useRef } from "react";

/**
 * The filled part of a progress bar, for widths that are not known ahead of
 * time. The site CSP blocks authored style attributes in server HTML, which
 * would leave the fill at its full width, so the width is set on the element
 * after it mounts. For a fixed set of widths, use classes instead.
 */
export default function ProgressFill({ percent, className }: { percent: number; className?: string }) {
  const fill = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (fill.current) fill.current.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }, [percent]);
  return <div ref={fill} className={`w-0 ${className ?? ""}`} />;
}
