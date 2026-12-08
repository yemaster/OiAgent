import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useConversationHistory } from "@/hooks/useConversationHistory";
import { call } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo";
import type { Detail, HistoryPage } from "@/lib/types";
vi.mock("@/lib/api", () => ({ call: vi.fn() }));
const detail: Detail = {
  task: demoSnapshot.tasks[0],
  log: "",
  truncated: true,
  history: { source: "log", offsets: [200] },
  messages: [{ role: "assistant", text: "latest", timestamp: "t" }],
};
const page: HistoryPage = {
  history: { source: "log", offsets: [100] },
  before: 100,
  messages: [{ role: "user", text: "earlier", timestamp: "old" }],
};
it("loads one page at a time, keeps browsing stable while streaming, and returns to the live tail", async () => {
  let resolve!: (p: HistoryPage) => void;
  vi.mocked(call)
    .mockReset()
    .mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
  const { result, rerender } = renderHook(
    ({ data }) => useConversationHistory("a", data, true),
    { initialProps: { data: detail } },
  );
  act(() => {
    void result.current.loadOlder();
    void result.current.loadOlder();
  });
  expect(call).toHaveBeenCalledTimes(1);
  rerender({
    data: {
      ...detail,
      messages: [
        { role: "assistant", text: "new streamed text", timestamp: "new" },
      ],
      history: { source: "log", offsets: [500] },
    },
  });
  expect(result.current.messages![0].text).toBe("latest");
  await act(async () => resolve(page));
  expect(result.current.messages?.map((m) => m.text)).toEqual([
    "earlier",
    "latest",
  ]);
  expect(result.current.hasOlder).toBe(true);
  act(() => result.current.reset());
  expect(result.current.messages![0].text).toBe("new streamed text");
});
it("ignores pending pages after changing tasks, hiding the pane or returning to latest", async () => {
  for (const action of ["task", "hide", "latest"]) {
    let resolve!: (p: HistoryPage) => void;
    vi.mocked(call)
      .mockReset()
      .mockImplementation(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const { result, rerender, unmount } = renderHook(
      ({ id, active }) => useConversationHistory(id, detail, active),
      { initialProps: { id: "a", active: true } },
    );
    act(() => {
      void result.current.loadOlder();
    });
    if (action === "task") rerender({ id: "b", active: true });
    else if (action === "hide") rerender({ id: "a", active: false });
    else act(() => result.current.reset());
    await act(async () => resolve(page));
    expect(result.current.messages?.some((m) => m.text === "earlier")).toBe(
      false,
    );
    unmount();
  }
});
it("keeps failures retryable and stops at the beginning of history", async () => {
  vi.mocked(call)
    .mockReset()
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce({ ...page, before: 0 });
  const { result } = renderHook(() =>
    useConversationHistory("a", detail, true),
  );
  await act(async () => result.current.loadOlder());
  expect(result.current.error).toContain("read failed");
  expect(result.current.messages).toEqual(detail.messages);
  await act(async () => result.current.loadOlder());
  await waitFor(() => expect(result.current.error).toBe(""));
  expect(result.current.hasOlder).toBe(false);
  await act(async () => result.current.loadOlder());
  expect(call).toHaveBeenCalledTimes(2);
});
