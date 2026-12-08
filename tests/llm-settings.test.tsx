import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { LlmSettings, type LlmDraft } from "@/components/workspace/LlmSettings";
import { call } from "@/lib/api";
vi.mock("@/lib/api", () => ({ desktop: true, call: vi.fn() }));
const saved = {
  configured: true,
  baseUrl: "https://api.example/v1",
  model: "saved-model",
  hasKey: true,
};
function Fixture({ initial }: { initial?: LlmDraft }) {
  const [value, onChange] = useState(
    initial || { url: "", model: "", key: "" },
  );
  return <LlmSettings value={value} onChange={onChange} />;
}
beforeEach(() => {
  localStorage.clear();
  vi.mocked(call).mockReset();
  vi.mocked(call).mockImplementation(async (command) =>
    command === "llm_status" || command === "configure_llm" ? saved : undefined,
  );
});
it("restores metadata and uses an empty password field to retain the encrypted key", async () => {
  const user = userEvent.setup();
  render(<Fixture />);
  await waitFor(() =>
    expect(screen.getByLabelText("模型")).toHaveValue("saved-model"),
  );
  expect(screen.getByLabelText("API Key")).toHaveValue("");
  expect(screen.getByLabelText("API Key")).toHaveAttribute(
    "placeholder",
    "已加密保存，留空保留",
  );
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  expect(call).toHaveBeenCalledWith("configure_llm", {
    config: {
      baseUrl: saved.baseUrl,
      model: saved.model,
      apiKey: "",
      apiFormat: "chatCompletions",
    },
  });
  expect(call).not.toHaveBeenCalledWith("test_llm");
});
it("does not overwrite unsaved API edits when returning to settings", async () => {
  render(
    <Fixture
      initial={{
        url: "https://draft.example/v1",
        model: "draft-model",
        key: "",
        apiFormat: "responses",
        edited: true,
      }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存配置" })).toBeEnabled(),
  );
  expect(screen.getByLabelText("API Base URL")).toHaveValue(
    "https://draft.example/v1",
  );
  expect(screen.getByLabelText("模型")).toHaveValue("draft-model");
  expect(screen.getByRole("combobox", { name: "API 格式" })).toHaveTextContent(
    "OpenAI Responses",
  );
});
it("restores Responses, saves a protocol change before testing, and clears it on removal", async () => {
  const user = userEvent.setup();
  vi.mocked(call).mockImplementation(async (command, args) => {
    if (command === "llm_status") return { ...saved, apiFormat: "responses" };
    if (command === "configure_llm")
      return {
        ...saved,
        apiFormat: (args as { config: { apiFormat: string } }).config.apiFormat,
      };
    return undefined;
  });
  render(<Fixture />);
  const format = screen.getByRole("combobox", { name: "API 格式" });
  await waitFor(() => expect(format).toHaveTextContent("OpenAI Responses"));
  expect(localStorage.getItem("oiagent-api-format")).toBe("responses");
  await user.click(screen.getByRole("button", { name: "测试连接" }));
  await waitFor(() => expect(call).toHaveBeenCalledWith("test_llm"));
  expect(call).toHaveBeenCalledWith("configure_llm", {
    config: {
      baseUrl: saved.baseUrl,
      model: saved.model,
      apiKey: "",
      apiFormat: "responses",
    },
  });
  const commands = vi.mocked(call).mock.calls.map(([command]) => command);
  expect(commands.indexOf("configure_llm")).toBeLessThan(
    commands.indexOf("test_llm"),
  );
  await user.click(format);
  await user.click(
    screen.getByRole("option", { name: "Chat Completions", exact: true }),
  );
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() =>
    expect(localStorage.getItem("oiagent-api-format")).toBe("chatCompletions"),
  );
  expect(screen.getByLabelText("API Key")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "移除配置" }));
  await user.click(screen.getByRole("button", { name: "移除", exact: true }));
  await waitFor(() =>
    expect(localStorage.getItem("oiagent-api-format")).toBeNull(),
  );
});
it("keeps entered secrets after failed secure storage and clears fields only after successful deletion", async () => {
  const user = userEvent.setup();
  render(<Fixture />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存配置" })).toBeEnabled(),
  );
  await user.type(screen.getByLabelText("API Key"), "test-secret");
  vi.mocked(call).mockImplementation(async (command) => {
    if (command === "configure_llm") throw new Error("应用数据目录不可写");
    return saved;
  });
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "应用数据目录不可写",
  );
  expect(screen.getByLabelText("API Key")).toHaveValue("test-secret");
  expect(JSON.stringify(localStorage)).not.toContain("test-secret");
  await user.click(screen.getByRole("button", { name: "移除配置" }));
  await user.click(screen.getByRole("button", { name: "移除", exact: true }));
  await waitFor(() => expect(screen.getByLabelText("API Key")).toHaveValue(""));
  expect(call).toHaveBeenCalledWith("clear_llm");
});
