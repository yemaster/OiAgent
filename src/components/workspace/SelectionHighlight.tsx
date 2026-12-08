import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

/** Animate only the selection surface so labels and hit targets stay still. */
export function SelectionHighlight({
  id,
  selection,
  className,
  radius = 6,
  marker = false,
}: {
  id: string;
  selection: string;
  className: string;
  radius?: number;
  marker?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  return (
    <motion.span
      aria-hidden="true"
      layoutId={reducedMotion ? undefined : id}
      layoutDependency={selection}
      initial={false}
      transition={{ type: "tween", duration: 0.28, ease: [0.7, 0, 0.2, 1] }}
      style={{ borderRadius: radius }}
      className={cn("pointer-events-none absolute inset-0", className)}
    >
      {marker && (
        <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-sidebar-primary" />
      )}
    </motion.span>
  );
}
