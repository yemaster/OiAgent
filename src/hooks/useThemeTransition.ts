import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useTheme } from "next-themes";

/** One viewport crossfade, with no per-frame React work or remounts. */
export function useThemeTransition() {
  const { theme, setTheme, resolvedTheme } = useTheme();
  const active = useRef<ViewTransition | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      active.current?.skipTransition();
      clearTimeout(timer.current);
      delete document.documentElement.dataset.themeTransition;
    },
    [],
  );
  return (next: string) => {
    if (next === theme && !active.current && !timer.current) return;
    const root = document.documentElement;
    const version = ++generation.current;
    active.current?.skipTransition();
    active.current = null;
    clearTimeout(timer.current);
    timer.current = undefined;
    delete root.dataset.themeTransition;
    const commit = () => {
      // A skipped transition may still invoke its update callback later.
      if (version === generation.current) flushSync(() => setTheme(next));
    };
    const target =
      next === "system"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : next;
    if (
      target === resolvedTheme ||
      document.hidden ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      commit();
      return;
    }
    if (typeof document.startViewTransition === "function") {
      root.dataset.themeTransition = "fade";
      try {
        const transition = document.startViewTransition(commit);
        active.current = transition;
        const finish = () => {
          if (version !== generation.current) return;
          active.current = null;
          delete root.dataset.themeTransition;
        };
        void transition.ready.catch(() => {});
        void transition.updateCallbackDone.catch(() => {});
        void transition.finished.then(finish, finish);
        return;
      } catch {
        delete root.dataset.themeTransition;
      }
    }
    // Older WebViews still get a short surface-color transition.
    root.dataset.themeTransition = "colors";
    void getComputedStyle(document.body).backgroundColor;
    commit();
    timer.current = setTimeout(() => {
      if (version !== generation.current) return;
      delete root.dataset.themeTransition;
      timer.current = undefined;
    }, 280);
  };
}
