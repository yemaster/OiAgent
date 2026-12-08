import { useCallback, useEffect, useSyncExternalStore } from "react";
import { call } from "@/lib/api";
import type { Agent } from "@/lib/types";
import { useDocumentVisible } from "./useDocumentVisible";

export type Quota = {
  updatedAt: number;
  windows: {
    label: string;
    usedPercent: number;
    resetsAt: number | null;
    remaining: number | null;
    unit: string | null;
  }[];
};
type State = {
  data: Quota | null;
  loading: boolean;
  checked: boolean;
  error: boolean;
  observedAt: number;
};
const empty: State = {
  data: null,
  loading: false,
  checked: false,
  error: false,
  observedAt: 0,
};
const cache = new Map<
  string,
  {
    state: State;
    listeners: Set<() => void>;
    pending?: Promise<void>;
    checkedAt: number;
  }
>();

export function supportsAgentQuota(agent: Agent) {
  return (
    agent.available &&
    !agent.custom &&
    ["codex", "qodercn", "claude"].includes(agent.kind)
  );
}
function keyFor(agent: Agent) {
  return JSON.stringify([
    agent.id,
    agent.kind,
    agent.executable,
    agent.version,
  ]);
}
function entry(key: string) {
  let item = cache.get(key);
  if (!item) {
    if (cache.size >= 32) {
      for (const [id, old] of cache) {
        if (!old.listeners.size && !old.pending) {
          cache.delete(id);
          break;
        }
      }
    }
    item = { state: empty, listeners: new Set(), checkedAt: 0 };
    cache.set(key, item);
  }
  return item;
}

export function refreshAgentQuota(agent: Agent, force = true) {
  if (!supportsAgentQuota(agent)) return Promise.resolve();
  const item = entry(keyFor(agent));
  if (item.pending) return item.pending;
  // The native reader also caches probes. Reopening the panel should be instant.
  const publish = (state: State) => {
    item.state = state;
    item.listeners.forEach((listener) => listener());
  };
  if (!force && item.state.checked && Date.now() - item.checkedAt < 60_000) {
    publish({ ...item.state, observedAt: Date.now() });
    return Promise.resolve();
  }
  publish({ ...item.state, loading: true, observedAt: Date.now() });
  item.pending = call<Quota | null>("agent_quota", { id: agent.id })
    .then((data) => {
      const windows = data?.windows.filter(
        (window) =>
          Number.isFinite(window.usedPercent) &&
          window.usedPercent >= 0 &&
          window.usedPercent <= 100,
      );
      publish({
        data: data && windows?.length ? { ...data, windows } : null,
        loading: false,
        checked: true,
        error: false,
        observedAt: Date.now(),
      });
    })
    .catch(() => {
      // Keep the last reading on transport errors, with an explicit stale label.
      // A successful null response (e.g. logged out) clears the old account data.
      publish({
        ...item.state,
        loading: false,
        checked: true,
        error: true,
        observedAt: Date.now(),
      });
    })
    .finally(() => {
      item.pending = undefined;
      item.checkedAt = Date.now();
    });
  return item.pending;
}

export function useAgentQuota(agent: Agent, active = true) {
  const foreground = useDocumentVisible();
  const enabled = supportsAgentQuota(agent);
  const key = keyFor(agent);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled || !active) return () => {};
      const item = entry(key);
      item.listeners.add(listener);
      return () => {
        item.listeners.delete(listener);
      };
    },
    [key, enabled, active],
  );
  const snapshot = useCallback(
    () => (enabled ? entry(key).state : empty),
    [key, enabled],
  );
  const state = useSyncExternalStore(subscribe, snapshot, () => empty);
  const { id, kind, executable, version, available, custom } = agent;
  useEffect(() => {
    if (!enabled || !active || !foreground) return;
    const target = {
      id,
      kind,
      executable,
      version,
      available,
      custom,
      name: "",
      args: [],
    };
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      await refreshAgentQuota(target, false);
      if (!disposed) timer = setTimeout(load, 60_000);
    }
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [
    enabled,
    active,
    foreground,
    id,
    kind,
    executable,
    version,
    available,
    custom,
  ]);
  return state;
}
