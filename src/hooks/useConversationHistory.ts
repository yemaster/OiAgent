import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "@/lib/api";
import type { Detail, HistoryPage, Message } from "@/lib/types";
import { RESOURCE_IDLE_MS } from "./useIdleResource";

type History = {
  id: string;
  messages: Message[];
  source: string;
  before: number;
};
/** Browsing keeps a fixed tail, so streamed updates cannot evict the paging boundary. */
export function useConversationHistory(
  id: string,
  detail: Detail | null,
  active: boolean,
  disabled = false,
) {
  const [history, setHistory] = useState<History | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [resetVersion, setResetVersion] = useState(0);
  const generation = useRef({ value: 0 });
  const request = useRef(false);
  const current = history?.id === id ? history : null;
  const before =
    current?.before ??
    (detail?.history?.offsets.length ? Math.min(...detail.history.offsets) : 0);
  const source = current?.source ?? detail?.history?.source;
  const reset = useCallback(() => {
    generation.current.value++;
    request.current = false;
    setHistory(null);
    setResetVersion((value) => value + 1);
    setLoading(false);
    setError("");
  }, []);
  useEffect(() => {
    // Native requests belong to this conversation, including their loading state.
    // oxlint-disable-next-line react/set-state-in-effect
    reset();
    const lifetime = generation.current;
    return () => {
      lifetime.value++;
      request.current = false;
    };
  }, [id, reset]);
  useEffect(() => {
    if (active) return;
    // Pending I/O cannot reopen a hidden pane or overwrite another conversation.
    generation.current.value++;
    request.current = false;
    // The cancelled request cannot clear its UI state once its generation retires.
    // oxlint-disable-next-line react/set-state-in-effect
    setLoading(false);
    const timer = setTimeout(reset, RESOURCE_IDLE_MS);
    return () => clearTimeout(timer);
  }, [active, reset]);
  const loadOlder = useCallback(async () => {
    if (
      !active ||
      disabled ||
      request.current ||
      !source ||
      before <= 0 ||
      !detail
    )
      return;
    const base = current ?? { id, messages: detail.messages, source, before };
    setHistory(base);
    request.current = true;
    setLoading(true);
    setError("");
    const token = generation.current.value;
    try {
      const page = await call<HistoryPage>("get_history_page", {
        id,
        source,
        before,
      });
      if (token !== generation.current.value) return;
      if (
        page.history.source !== source ||
        page.before >= before ||
        page.before < 0
      )
        throw new Error("历史记录已变更，请返回最新消息后重试");
      setHistory({
        ...base,
        before: page.before,
        messages: [...page.messages, ...base.messages],
      });
      setVersion((value) => value + 1);
    } catch (e) {
      if (token === generation.current.value) setError(String(e));
    } finally {
      if (token === generation.current.value) {
        request.current = false;
        setLoading(false);
      }
    }
  }, [active, disabled, source, before, detail, current, id]);
  return {
    messages: current?.messages ?? detail?.messages,
    browsing: !!current,
    hasOlder: before > 0 && !!source && !disabled,
    loading,
    error,
    version,
    resetVersion,
    loadOlder,
    reset,
    onLatest: reset,
  };
}
