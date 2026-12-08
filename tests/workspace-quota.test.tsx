import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceStatusBar } from "@/components/workspace/WorkspaceStatusBar";
import { AgentQuota } from "@/components/workspace/AgentQuota";
import { call } from "@/lib/api";
import { refreshAgentQuota, type Quota } from "@/hooks/useAgentQuota";
import type { Agent } from "@/lib/types";

vi.mock("@/lib/api", () => ({ desktop: true, call: vi.fn() }));
let sequence = 0;
function agent(kind = "codex", extra: Partial<Agent> = {}): Agent {
  return {
    id: `quota-${++sequence}`,
    kind,
    name: kind,
    executable: kind,
    args: [],
    available: true,
    custom: false,
    version: "1",
    ...extra,
  };
}
function quota(usedPercent = 25): Quota {
  return {
    updatedAt: Date.now() / 1000,
    windows: [
      {
        label: "5 小时",
        usedPercent,
        resetsAt: Date.now() / 1000 + 7200,
        remaining: null,
        unit: null,
      },
      {
        label: "每周",
        usedPercent: 75,
        resetsAt: null,
        remaining: null,
        unit: null,
      },
    ],
  };
}
const props = {
  activeCount: 1,
  availableAgents: 2,
  dataDir: "/data",
  refreshing: false,
  autoRefresh: true,
  warnings: [],
  error: "",
  onTasks: vi.fn(),
  onNavigate: vi.fn(),
  onRefresh: vi.fn(),
};
beforeEach(() => {
  vi.mocked(call).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("loads real quota windows on opening, keeps zero valid, and uses the existing Agent route", async () => {
  const codex = agent();
  const qoder = agent("qodercn");
  const claude = agent("claude");
  vi.mocked(call).mockImplementation(async (_command, args) =>
    args?.id === codex.id
      ? quota(0)
      : args?.id === qoder.id
        ? {
            updatedAt: Date.now() / 1000,
            windows: [
              {
                label: "套餐",
                usedPercent: 95,
                remaining: 50,
                unit: "Credits",
                resetsAt: null,
              },
            ],
          }
        : null,
  );
  render(
    <WorkspaceStatusBar
      {...props}
      agents={[
        codex,
        qoder,
        claude,
        agent("gemini"),
        agent("codex", { custom: true }),
        agent("codex", { available: false }),
      ]}
    />,
  );
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  const panel = screen.getByRole("dialog", { name: "额度统计" });
  expect(
    await within(panel).findByRole("progressbar", { name: "5 小时配额已用" }),
  ).toHaveAttribute("aria-valuenow", "0");
  expect(within(panel).getByText("剩余 50 Credits")).toBeVisible();
  expect(within(panel).getByText("等待 Agent 上报额度")).toBeVisible();
  expect(within(panel).queryByText("gemini")).not.toBeInTheDocument();
  expect(call).toHaveBeenCalledTimes(3);
  fireEvent.click(within(panel).getByRole("button", { name: "管理 Agent" }));
  expect(props.onNavigate).toHaveBeenCalledWith("agents");
  expect(
    screen.queryByRole("dialog", { name: "额度统计" }),
  ).not.toBeInTheDocument();
});

it("reuses readings on reopen, dismisses with Escape, and stops reads when closed or hidden", async () => {
  vi.useFakeTimers();
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  vi.mocked(call).mockResolvedValue(quota());
  const view = render(<WorkspaceStatusBar {...props} agents={[agent()]} />);
  const toggle = () =>
    fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  toggle();
  await act(async () => {});
  expect(call).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(
    screen.queryByRole("dialog", { name: "额度统计" }),
  ).not.toBeInTheDocument();
  toggle();
  await act(async () => {});
  expect(call).toHaveBeenCalledTimes(1);
  act(() => {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180_000);
  });
  expect(call).toHaveBeenCalledTimes(1);
  await act(async () => {
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(call).toHaveBeenCalledTimes(2);
  toggle();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180_000);
  });
  expect(call).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("shares in-flight requests with Agent cards and retains readings only on errors", async () => {
  const codex = agent();
  let resolve!: (data: Quota) => void;
  vi.mocked(call).mockImplementation(
    () =>
      new Promise<Quota>((done) => {
        resolve = done;
      }),
  );
  render(
    <>
      <AgentQuota agent={codex} />
      <WorkspaceStatusBar {...props} agents={[codex]} />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  const panel = screen.getByRole("dialog", { name: "额度统计" });
  const refresh = within(panel).getByRole("button", { name: "刷新额度" });
  fireEvent.click(refresh);
  expect(refresh).toBeDisabled();
  expect(call).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve(quota());
  });
  expect(refresh).toBeEnabled();
  vi.mocked(call).mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(refresh);
  expect(
    await within(panel).findByText("刷新失败，显示上次额度"),
  ).toBeVisible();
  expect(
    within(panel).getByRole("progressbar", { name: "5 小时配额已用" }),
  ).toHaveAttribute("aria-valuenow", "25");
  vi.mocked(call).mockResolvedValueOnce(null);
  fireEvent.click(refresh);
  expect(await within(panel).findByText("暂未获取额度")).toBeVisible();
  expect(within(panel).queryByRole("progressbar")).not.toBeInTheDocument();
});

it("does not mix Agent versions or let a slow provider block others", async () => {
  const codex = agent();
  const claude = agent("claude");
  let resolve!: (data: Quota) => void;
  vi.mocked(call).mockImplementation(async (_command, args) =>
    args?.id === claude.id
      ? new Promise<Quota>((done) => {
          resolve = done;
        })
      : quota(),
  );
  const view = render(
    <WorkspaceStatusBar {...props} agents={[codex, claude]} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  expect(await screen.findByText("已用 25%")).toBeVisible();
  expect(screen.getByText("读取中…")).toBeVisible();
  vi.mocked(call).mockResolvedValue(null);
  view.rerender(
    <WorkspaceStatusBar {...props} agents={[{ ...codex, version: "2" }]} />,
  );
  await act(async () => {
    resolve(quota(90));
  });
  expect(await screen.findByText("暂未获取额度")).toBeVisible();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
});

it("keeps expired readings unknown and rejects invalid percentages", async () => {
  const codex = agent();
  const data = quota();
  data.windows[0].resetsAt = 1;
  data.windows[1].usedPercent = Number.NaN;
  vi.mocked(call).mockResolvedValue(data);
  render(<WorkspaceStatusBar {...props} agents={[codex]} />);
  fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  expect(await screen.findByText("待更新")).toBeVisible();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  vi.mocked(call).mockResolvedValue({ ...data, windows: [] });
  await act(async () => {
    await refreshAgentQuota(codex);
  });
  expect(screen.getByText("暂未获取额度")).toBeVisible();
});

it("offers Agent management when no supported providers are installed", async () => {
  render(<WorkspaceStatusBar {...props} agents={[agent("gemini")]} />);
  fireEvent.click(screen.getByRole("button", { name: "额度", exact: true }));
  expect(screen.getByText("暂无可查询额度的 Agent")).toBeVisible();
  expect(screen.getByRole("button", { name: "刷新额度" })).toBeDisabled();
  await waitFor(() => expect(call).not.toHaveBeenCalled());
});
