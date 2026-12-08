import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import {
  readSurfaceColors,
  resolvedEditorTheme,
  textForBackground,
} from "@/lib/surfaceColors";
// Exercise the actual palette and accent selectors. JSDOM exposes inherited
// custom properties but does not substitute var() in their values, so resolve
// these references for assertions without claiming a browser paint/layout test.
let themeStyle: HTMLStyleElement;
beforeAll(() => {
  const css = readFileSync("src/index.css", "utf8");
  const palette = readFileSync("node_modules/tailwindcss/theme.css", "utf8");
  themeStyle = document.createElement("style");
  themeStyle.textContent = `:root { ${[...palette.matchAll(/--color-[\w-]+:\s*[^;]+;/g)].map(([value]) => value).join("\n")} }\n${css.slice(css.indexOf(":root {"), css.indexOf("@layer base {"))}`;
  document.head.appendChild(themeStyle);
});
afterAll(() => themeStyle.remove());
function themeToken(element: Element, token: string, depth = 0): string {
  if (depth > 8) throw new Error(`Cyclic theme token: ${token}`);
  return getComputedStyle(element)
    .getPropertyValue(token)
    .trim()
    .replace(/var\((--[\w-]+)\)/g, (_, name: string) =>
      themeToken(element, name, depth + 1),
    );
}
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("oiagent-onboarded", "true");
  localStorage.setItem("oiagent-theme", "light");
});
it("ignores malformed colors and resolves editor themes independently", () => {
  localStorage.setItem(
    "oiagent-surfaces",
    JSON.stringify({
      light: { background: "url(bad)", sidebar: "#aabbcc" },
      dark: { navigation: "#121212" },
    }),
  );
  expect(readSurfaceColors()).toEqual({
    light: { sidebar: "#aabbcc" },
    dark: { navigation: "#121212" },
  });
  expect(textForBackground("#ffffff")).toBe("#000000");
  expect(textForBackground("#000000")).toBe("#ffffff");
  expect(resolvedEditorTheme("vs", "dark")).toBe("vs");
  expect(resolvedEditorTheme("auto", "dark")).toBe("vs-dark");
  expect(resolvedEditorTheme("hc-light", "light")).toBe("hc-light");
});
it("applies distinct surface colors, saves light/dark separately, and resets only the active mode", async () => {
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  const rail = screen.getByRole("navigation", { name: "工具栏" });
  await user.click(within(rail).getByRole("button", { name: "设置偏好" }));
  const sidebar = screen.getByRole("complementary", { name: "侧边导航" });
  await user.click(within(sidebar).getByRole("button", { name: "界面设置" }));
  fireEvent.change(
    await screen.findByLabelText("内容与对话背景", { exact: true }),
    {
      target: { value: "#fafafa" },
    },
  );
  fireEvent.change(screen.getByLabelText("图标导航栏背景", { exact: true }), {
    target: { value: "#123456" },
  });
  fireEvent.change(screen.getByLabelText("侧边栏背景", { exact: true }), {
    target: { value: "#f0eadd" },
  });
  await waitFor(() =>
    expect(
      document.documentElement.style.getPropertyValue("--background"),
    ).toBe("#fafafa"),
  );
  expect(rail.style.getPropertyValue("--sidebar")).toBe("#123456");
  expect(sidebar.style.getPropertyValue("--sidebar")).toBe("#f0eadd");
  expect(rail.style.getPropertyValue("--sidebar-foreground")).toBe("#ffffff");
  await user.click(screen.getByRole("button", { name: "深色", exact: true }));
  expect(
    screen.getByLabelText("图标导航栏背景", { exact: true }),
  ).not.toHaveValue("#123456");
  fireEvent.change(screen.getByLabelText("图标导航栏背景", { exact: true }), {
    target: { value: "#223344" },
  });
  await user.click(screen.getByRole("button", { name: "恢复默认背景" }));
  expect(readSurfaceColors().dark).toEqual({});
  expect(readSurfaceColors().light.navigation).toBe("#123456");
  await user.click(screen.getByRole("button", { name: "浅色", exact: true }));
  expect(screen.getByLabelText("图标导航栏背景", { exact: true })).toHaveValue(
    "#123456",
  );
  await user.click(screen.getByRole("combobox", { name: "代码编辑器主题" }));
  await user.click(screen.getByRole("option", { name: "高对比度深色" }));
  expect(localStorage.getItem("oiagent-editor-theme")).toBe("hc-black");
});

it("keeps navigation accents in sync with the main theme on default and custom surfaces, across restart", async () => {
  const user = userEvent.setup();
  const view = render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  const rail = screen.getByRole("navigation", { name: "工具栏" });
  const sidebar = screen.getByRole("complementary", { name: "侧边导航" });
  await user.click(within(rail).getByRole("button", { name: "设置偏好" }));
  await user.click(within(sidebar).getByRole("button", { name: "界面设置" }));
  const root = document.documentElement;
  const seen = new Set<string>();
  for (const [label, accent] of [
    ["蓝色", "blue"],
    ["绿色", "green"],
    ["紫色", "violet"],
  ]) {
    await user.click(screen.getByRole("button", { name: label, exact: true }));
    expect(localStorage.getItem("oiagent-accent")).toBe(accent);
    expect(root.dataset.accent).toBe(accent);
    expect(
      screen.getByRole("button", { name: label, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const primary = themeToken(root, "--primary");
    expect(primary).not.toBe("");
    expect(themeToken(rail, "--sidebar-primary")).toBe(primary);
    expect(themeToken(sidebar, "--sidebar-primary")).toBe(primary);
    expect(themeToken(sidebar, "--sidebar-accent")).toContain(primary);
    seen.add(primary);
  }
  expect(seen.size).toBe(3);
  const lightPrimary = themeToken(root, "--primary");
  fireEvent.change(screen.getByLabelText("图标导航栏背景", { exact: true }), {
    target: { value: "#123456" },
  });
  fireEvent.change(screen.getByLabelText("侧边栏背景", { exact: true }), {
    target: { value: "#f0eadd" },
  });
  fireEvent.change(screen.getByLabelText("内容与对话背景", { exact: true }), {
    target: { value: "#fafafa" },
  });
  expect(themeToken(rail, "--sidebar-primary")).toBe(lightPrimary);
  expect(themeToken(sidebar, "--sidebar-primary")).toBe(lightPrimary);
  expect(rail.style.getPropertyValue("--sidebar-foreground")).toBe("#ffffff");
  expect(sidebar.style.getPropertyValue("--sidebar-foreground")).toBe(
    "#000000",
  );
  await user.click(screen.getByRole("button", { name: "深色", exact: true }));
  const darkPrimary = themeToken(root, "--primary");
  expect(darkPrimary).not.toBe(lightPrimary);
  expect(themeToken(rail, "--sidebar-primary")).toBe(darkPrimary);
  expect(themeToken(sidebar, "--sidebar-primary")).toBe(darkPrimary);

  view.unmount();
  render(<App />);
  const restoredRail = await screen.findByRole("navigation", {
    name: "工具栏",
  });
  const restoredSidebar = screen.getByRole("complementary", {
    name: "侧边导航",
  });
  expect(root.dataset.accent).toBe("violet");
  expect(themeToken(restoredRail, "--sidebar-primary")).toBe(darkPrimary);
  await user.click(
    within(restoredRail).getByRole("button", { name: "设置偏好" }),
  );
  await user.click(
    within(restoredSidebar).getByRole("button", { name: "界面设置" }),
  );
  await user.click(screen.getByRole("button", { name: "浅色", exact: true }));
  expect(restoredRail.style.getPropertyValue("--sidebar")).toBe("#123456");
  expect(restoredSidebar.style.getPropertyValue("--sidebar")).toBe("#f0eadd");
  await user.click(screen.getByRole("button", { name: "石墨", exact: true }));
  expect(themeToken(restoredRail, "--sidebar-primary")).toBe("#ffffff");
  expect(themeToken(restoredSidebar, "--sidebar-primary")).toBe("#000000");
  expect(localStorage.getItem("oiagent-accent")).toBe("neutral");
});
