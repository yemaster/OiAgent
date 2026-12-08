import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLiveCallback } from "./useLiveCallback";
import type { TranscriptItem } from "@/lib/transcript";

const identities = new WeakMap<object, string>();
function identity(item: TranscriptItem) {
  if (item.kind === "tool") return `tool:${item.key}`;
  const message = item.message;
  let key = identities.get(message);
  if (!key) {
    const block = message.streamId || message.reasoning?.id || message.nativeId;
    let hash = 2166136261;
    if (!block)
      for (let i = 0; i < message.text.length; i++)
        hash = Math.imul(hash ^ message.text.charCodeAt(i), 16777619);
    key = JSON.stringify([
      message.role,
      message.parentCallId,
      block || [message.timestamp, message.text.length, hash >>> 0],
    ]);
    identities.set(message, key);
  }
  return key;
}
const PAGE = 80;
const MAX_ITEMS = PAGE * 2;
export function useConversationNavigation(
  items: TranscriptItem[],
  active: boolean,
  suspendAutoScroll = false,
  history?: {
    hasOlder: boolean;
    browsing?: boolean;
    loading: boolean;
    error: string;
    version: number;
    resetVersion?: number;
    onLatest?: () => void;
    loadOlder: () => void;
  },
) {
  const scroll = useRef<HTMLDivElement>(null);
  const olderSentinel = useRef<HTMLDivElement>(null);
  const bottom = useRef(true);
  const position = useRef<{
    key?: string;
    identity?: string;
    offset: number;
    top: number;
  }>({
    offset: 0,
    top: 0,
  });
  const restore = useRef(false);
  const attachScroll = useCallback((element: HTMLDivElement | null) => {
    scroll.current = element;
    if (element) restore.current = true;
  }, []);
  const pending = useRef<
    { key: string; identity?: string; offset: number } | { latest: true } | null
  >(null);
  const [window, setWindow] = useState<{
    start: number;
    end: number | null;
    first?: string;
    last?: string;
  }>({
    start: -1,
    end: null,
  });
  const [showLatest, setShowLatest] = useState(false);
  const [currentKey, setCurrentKey] = useState("");
  const identityIndices = useMemo(
    () => new Map(items.map((item, i) => [identity(item), i])),
    [items],
  );
  const lastVersion = useRef(history?.version ?? 0);
  const lastReset = useRef(history?.resetVersion);
  const range = useCallback(
    (start: number, end: number | null) =>
      setWindow({
        start,
        end,
        first: items[start] && identity(items[start]),
        last:
          end != null && items[end - 1] ? identity(items[end - 1]) : undefined,
      }),
    [items],
  );
  const start =
    window.start < 0
      ? Math.max(0, items.length - PAGE)
      : Math.min(
          (window.first ? identityIndices.get(window.first) : undefined) ??
            window.start,
          items.length,
        );
  const end = Math.min(
    (window.last && identityIndices.get(window.last) != null
      ? identityIndices.get(window.last)! + 1
      : window.end) ?? items.length,
    items.length,
  );
  const marks = useMemo(
    () =>
      items.flatMap((item, index) =>
        item.kind === "message" &&
        item.message.role === "user" &&
        !item.message.synthetic
          ? [{ key: item.key, index, text: item.message.text }]
          : [],
      ),
    [items],
  );
  const indices = useMemo(
    () => new Map(items.map((item, index) => [item.key, index])),
    [items],
  );
  const find = useCallback(
    (key: string, anchorIdentity?: string) => {
      const index = anchorIdentity
        ? identityIndices.get(anchorIdentity)
        : undefined;
      const target = index === undefined ? key : items[index].key;
      return Array.from(
        scroll.current?.querySelectorAll<HTMLElement>(
          "[data-conversation-key]",
        ) || [],
      ).find(
        (node) =>
          node.dataset.conversationKey === target &&
          !node.querySelector("[data-conversation-key]"),
      );
    },
    [identityIndices, items],
  );
  const jump = useCallback(
    (key: string) => {
      const index = indices.get(key);
      if (index === undefined) return;
      bottom.current = false;
      setShowLatest(true);
      setCurrentKey(key);
      pending.current = { key, identity: identity(items[index]), offset: 20 };
      setWindow({
        start: Math.max(0, index - 12),
        end: Math.min(items.length, index + PAGE),
        first: identity(items[Math.max(0, index - 12)]),
        last: identity(items[Math.min(items.length - 1, index + PAGE - 1)]),
      });
    },
    [items, indices],
  );
  const onLatest = history?.onLatest;
  const historyVersion = history?.version;
  const resetVersion = history?.resetVersion;
  const latest = useCallback(() => {
    onLatest?.();
    bottom.current = true;
    pending.current = { latest: true };
    setShowLatest(false);
    setWindow({ start: -1, end: null });
  }, [onLatest]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (resetVersion !== lastReset.current) {
      lastReset.current = resetVersion;
      bottom.current = true;
      pending.current = { latest: true };
      setShowLatest(false);
      setWindow({ start: -1, end: null });
      return;
    }
    // Empty data during a background-tab reload must not consume the saved anchor.
    if (!active || !el || !items.length) return;
    const saved = position.current;
    if (
      historyVersion !== undefined &&
      historyVersion !== lastVersion.current
    ) {
      lastVersion.current = historyVersion;
      if (!bottom.current) {
        if (saved.key)
          pending.current = {
            key: saved.key,
            identity: saved.identity,
            offset: saved.offset,
          };
        const nextStart = Math.max(0, start - PAGE);
        range(nextStart, Math.min(end || items.length, nextStart + MAX_ITEMS));
        return;
      }
    }
    const target =
      pending.current ||
      (restore.current && !bottom.current && saved.key
        ? { key: saved.key, identity: saved.identity, offset: saved.offset }
        : null);
    if (target && "key" in target) {
      const node = find(target.key, target.identity);
      if (node)
        el.scrollTop +=
          node.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          target.offset;
      else if (restore.current) el.scrollTop = saved.top;
    } else if (
      (target && "latest" in target) ||
      (bottom.current && !suspendAutoScroll)
    )
      el.scrollTop = el.scrollHeight;
    else if (restore.current) el.scrollTop = saved.top;
    pending.current = null;
    restore.current = false;
  }, [
    items,
    start,
    end,
    active,
    find,
    window,
    suspendAutoScroll,
    historyVersion,
    resetVersion,
    range,
  ]);
  // Streaming text and expanded tool results change height without adding messages.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (
      !active ||
      !el?.firstElementChild ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const observer = new ResizeObserver(() => {
      if (bottom.current && !suspendAutoScroll) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [active, suspendAutoScroll]);
  const onScroll = useLiveCallback(() => {
    const el = scroll.current;
    if (!el || pending.current || !active) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    bottom.current =
      nearBottom &&
      end === items.length &&
      !(history?.browsing && el.scrollTop === 0);
    setShowLatest(!bottom.current);
    const rect = el.getBoundingClientRect();
    const nodes = Array.from(
      el.querySelectorAll<HTMLElement>("[data-conversation-key]"),
    );
    const anchors = nodes.filter(
      (node) => !node.querySelector("[data-conversation-key]"),
    );
    const anchor = anchors.find(
      (node) => node.getBoundingClientRect().bottom > rect.top + 1,
    );
    position.current = {
      key: anchor?.dataset.conversationKey,
      identity:
        anchor && items[indices.get(anchor.dataset.conversationKey!)!]
          ? identity(items[indices.get(anchor.dataset.conversationKey!)!])
          : undefined,
      offset: anchor ? anchor.getBoundingClientRect().top - rect.top : 0,
      top: el.scrollTop,
    };
    const user = nodes
      .filter(
        (node) =>
          node.dataset.conversationUser === "true" &&
          node.getBoundingClientRect().top < rect.top + el.clientHeight / 2,
      )
      .at(-1);
    if (user) setCurrentKey(user.dataset.conversationKey!);
    if (el.scrollTop < 100 && start > 0 && anchor) {
      bottom.current = false;
      const nextStart = Math.max(0, start - PAGE);
      const nextEnd = Math.min(end, nextStart + MAX_ITEMS);
      // Retain the visible turn while dropping the far end of the window.
      pending.current = {
        key: anchor.dataset.conversationKey!,
        identity: position.current.identity,
        offset: anchor.getBoundingClientRect().top - rect.top,
      };
      range(nextStart, nextEnd);
    } else if (
      el.scrollTop < 100 &&
      start === 0 &&
      history?.hasOlder &&
      !history.loading &&
      !history.error &&
      !suspendAutoScroll
    ) {
      bottom.current = false;
      setShowLatest(true);
      range(start, end);
      history.loadOlder();
    } else if (nearBottom && end < items.length) {
      const nextEnd = Math.min(items.length, end + PAGE);
      const nextStart = Math.max(start, nextEnd - MAX_ITEMS);
      const retained = anchors.find((node) => {
        const index = indices.get(node.dataset.conversationKey!) ?? -1;
        return (
          index >= nextStart && node.getBoundingClientRect().bottom > rect.top
        );
      });
      if (retained)
        pending.current = {
          key: retained.dataset.conversationKey!,
          offset: retained.getBoundingClientRect().top - rect.top,
        };
      range(nextStart, nextEnd);
    } else if (
      nearBottom &&
      window.start >= 0 &&
      end === items.length &&
      (!history?.browsing || el.scrollTop > 0)
    ) {
      latest();
    } else if (window.start < 0 && !bottom.current) {
      // Freeze the reading window while new messages arrive.
      range(start, end);
    }
  });
  useLayoutEffect(() => {
    const el = scroll.current;
    const sentinel = olderSentinel.current;
    if (
      !active ||
      suspendAutoScroll ||
      !el ||
      !sentinel ||
      !history?.hasOlder ||
      history.loading ||
      history.error ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onScroll();
      },
      { root: el, rootMargin: "100px 0px 0px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    active,
    suspendAutoScroll,
    start,
    end,
    history?.hasOlder,
    history?.loading,
    history?.error,
    history?.version,
    onScroll,
  ]);
  const visible = useMemo(() => items.slice(start, end), [items, start, end]);
  return {
    scroll,
    olderSentinel,
    attachScroll,
    items: visible,
    marks,
    currentKey,
    jump,
    latest,
    onScroll,
    showLatest,
    atLatest: end === items.length,
    atOldest: start === 0,
  };
}
