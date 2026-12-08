import { useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

/** Animate the existing viewport, never remount editors or live terminals. */
export function usePageTransition(
  location: string,
  kind: "page" | "sidebar" = "page",
) {
  const scope = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const previous = useRef(location);
  useLayoutEffect(() => {
    if (previous.current === location) return;
    previous.current = location;
    const element = scope.current;
    if (!element || reducedMotion || typeof element.animate !== "function")
      return;
    // The browser owns this compositor animation: no per-frame React/JS work,
    // inline-style residue, or completion callbacks racing the next navigation.
    const animation = element.animate(
      [
        {
          opacity: kind === "sidebar" ? 0.85 : 0.7,
          transform: kind === "sidebar" ? "translateX(6px)" : "translateY(3px)",
        },
        { opacity: 1, transform: "translate(0)" },
      ],
      kind === "sidebar"
        ? { duration: 280, easing: "cubic-bezier(0.7, 0, 0.2, 1)" }
        : { duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => animation.cancel();
  }, [location, kind, reducedMotion]);
  return scope;
}
