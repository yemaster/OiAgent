import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useTheme } from "next-themes";
import { AppearanceProvider } from "@/components/AppearanceProvider";
import { useThemeTransition } from "@/hooks/useThemeTransition";

const original = Object.getOwnPropertyDescriptor(
  document,
  "startViewTransition",
);
let reduced = false;
let systemDark = false;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function nativeTransitions() {
  const transitions: {
    update: () => void;
    finish: () => void;
    skip: ReturnType<typeof vi.fn>;
  }[] = [];
  const start = vi.fn((update: () => void) => {
    const ready = deferred();
    const finished = deferred();
    const skip = vi.fn();
    transitions.push({
      update: () => {
        update();
        ready.resolve();
      },
      finish: finished.resolve,
      skip,
    });
    return {
      ready: ready.promise,
      updateCallbackDone: ready.promise,
      finished: finished.promise,
      skipTransition: skip,
    };
  });
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: start,
  });
  return { start, transitions };
}
function View() {
  const setTheme = useThemeTransition();
  const { theme } = useTheme();
  return (
    <>
      <input aria-label="draft" defaultValue="保留内容" />
      <output>{theme}</output>
      {["light", "dark", "system"].map((value) => (
        <button key={value} onClick={() => setTheme(value)}>
          {value}
        </button>
      ))}
    </>
  );
}
function setup() {
  return render(
    <AppearanceProvider>
      <View />
    </AppearanceProvider>,
  );
}
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("oiagent-theme", "light");
  reduced = false;
  systemDark = false;
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: query.includes("reduced-motion") ? reduced : systemDark,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: undefined,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (original)
    Object.defineProperty(document, "startViewTransition", original);
  else Reflect.deleteProperty(document, "startViewTransition");
});

it("commits the theme within the native snapshot and preserves the mounted UI", async () => {
  const { start, transitions } = nativeTransitions();
  setup();
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "未提交的草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  expect(start).toHaveBeenCalledOnce();
  expect(document.documentElement).not.toHaveClass("dark");
  await act(() => transitions[0].update());
  expect(document.documentElement).toHaveClass("dark");
  expect(localStorage.getItem("oiagent-theme")).toBe("dark");
  expect(screen.getByRole("textbox")).toBe(input);
  expect(input).toHaveValue("未提交的草稿");
  expect(document.documentElement.dataset.themeTransition).toBe("fade");
  await act(() => transitions[0].finish());
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
});

it("ignores stale snapshot callbacks after a rapid reversal", async () => {
  const { transitions } = nativeTransitions();
  setup();
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  fireEvent.click(screen.getByRole("button", { name: "light" }));
  expect(transitions[0].skip).toHaveBeenCalledOnce();
  await act(() => {
    transitions[0].update();
    transitions[0].finish();
  });
  expect(document.documentElement).not.toHaveClass("dark");
  expect(localStorage.getItem("oiagent-theme")).toBe("light");
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
});

it("does not let an earlier finish clear the next animation, and cancels on unmount", async () => {
  const { transitions } = nativeTransitions();
  const view = setup();
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  await act(() => transitions[0].update());
  fireEvent.click(screen.getByRole("button", { name: "light" }));
  await act(() => {
    transitions[0].finish();
    transitions[1].update();
  });
  expect(document.documentElement.dataset.themeTransition).toBe("fade");
  view.unmount();
  expect(transitions[1].skip).toHaveBeenCalledOnce();
  await act(() => transitions[1].finish());
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
});

it("uses a bounded color fallback when native transitions are unavailable", () => {
  vi.useFakeTimers();
  const schedule = vi.spyOn(globalThis, "setTimeout");
  const cancel = vi.spyOn(globalThis, "clearTimeout");
  const view = setup();
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  expect(document.documentElement).toHaveClass("dark");
  expect(document.documentElement.dataset.themeTransition).toBe("colors");
  act(() => vi.advanceTimersByTime(280));
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "light" }));
  const timerIndex = schedule.mock.calls.findLastIndex(
    (args) => args[1] === 280,
  );
  const timer = schedule.mock.results[timerIndex].value;
  view.unmount();
  expect(cancel).toHaveBeenCalledWith(timer);
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
});

it("still applies the preference if snapshot capture cannot start", () => {
  const { start } = nativeTransitions();
  start.mockImplementation(() => {
    throw new Error("capture unavailable");
  });
  setup();
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  expect(document.documentElement).toHaveClass("dark");
  expect(localStorage.getItem("oiagent-theme")).toBe("dark");
  expect(document.documentElement.dataset.themeTransition).toBe("colors");
});

it("respects reduced motion and avoids animating an unchanged resolved theme", () => {
  const { start } = nativeTransitions();
  setup();
  fireEvent.click(screen.getByRole("button", { name: "system" }));
  expect(start).not.toHaveBeenCalled();
  expect(localStorage.getItem("oiagent-theme")).toBe("system");
  reduced = true;
  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  expect(start).not.toHaveBeenCalled();
  expect(document.documentElement).toHaveClass("dark");
  expect(document.documentElement.dataset.themeTransition).toBeUndefined();
});
