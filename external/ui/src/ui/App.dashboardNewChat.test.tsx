import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { ConfirmProvider } from "./components/useConfirm";
import { initLocale } from "./i18n/i18n";
import {
  CODDY_WORKSPACE_DIR_COOKIE,
  readLastWorkspaceDir,
} from "./chat/workspaceCookies";

/**
 * The board's new-chat dialog starts a chat of its own, even when a
 * conversation is open under the board: a folder picked in it belongs to the
 * new chat, never to the chat the operator came from.
 */

vi.mock("./chat/ChatScreen", () => ({
  ChatScreen: () => <div data-testid="chat-screen-stub" />,
}));

// The leaf the dialog shares with the start screen: stubbed so the test can
// press the pick the real chips would make.
vi.mock("./chat/HeroComposer", () => ({
  HeroComposer: (props: {
    workspaceCtx?: { path?: string } | null;
    onWorkspacePickFolder?: (path: string) => void;
  }) => (
    <>
      <output data-testid="new-chat-workspace">
        {props.workspaceCtx?.path || ""}
      </output>
      <button
        type="button"
        data-testid="pick-new-chat-folder"
        onClick={() => props.onWorkspacePickFolder?.("/projects/picked")}
      >
        pick
      </button>
    </>
  ),
}));

const SID = "sess_a";
const SESSION_WORKSPACE = "/projects/active";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const heldStream = () =>
  new Response(new ReadableStream<Uint8Array>({ start: () => {} }), {
    headers: { "Content-Type": "text/event-stream" },
  });

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/coddy/events") return heldStream();
    if (path === "/v1/models") return json({ data: [] });
    if (path.startsWith("/coddy/dashboard"))
      return json({
        activeCount: 1,
        sessions: [{ id: SID, title: "A chat", status: "idle" }],
      });
    if (path.startsWith("/coddy/sessions?"))
      return json({ sessions: [{ id: SID, title: "A chat" }] });
    if (path.startsWith(`/coddy/sessions/${SID}/messages`))
      return json({ session_id: SID, messages: [] });
    if (path.startsWith("/coddy/workspace/context?path=")) {
      const picked = decodeURIComponent(
        path.slice("/coddy/workspace/context?path=".length),
      );
      return json({
        path: picked,
        name: picked.split("/").at(-1),
        is_git_repo: true,
        branch: "main",
      });
    }
    if (path === "/coddy/workspace/context") {
      const sid = new Headers(init?.headers).get("X-Coddy-Session-ID");
      const where = sid ? SESSION_WORKSPACE : "/projects/default";
      return json({
        path: where,
        name: where.split("/").at(-1),
        is_git_repo: true,
        branch: "main",
      });
    }
    if (path === "/coddy/config") return json({});
    if (path.startsWith("/coddy/slash-commands")) return json({ items: [] });
    if (path.startsWith(`/coddy/sessions/${SID}/workspace`))
      return json({ path: "/projects/moved" });
    return json({}, 404);
  },
);

beforeEach(() => {
  document.cookie = `${CODDY_WORKSPACE_DIR_COOKIE}=; Path=/; Max-Age=0`;
  initLocale("en");
  localStorage.clear();
  history.replaceState(null, "", `/#/s/${SID}`);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = `${CODDY_WORKSPACE_DIR_COOKIE}=; Path=/; Max-Age=0`;
  history.replaceState(null, "", "/");
});

test("a folder picked in the board's new-chat dialog belongs to the new chat, not the open one", async () => {
  render(
    <ConfirmProvider>
      <App />
    </ConfirmProvider>,
  );
  await screen.findByTestId("chat-screen-stub");

  history.replaceState(null, "", "/#/dashboard");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await screen.findByTestId("dashboard-view", {}, { timeout: 5000 });

  fireEvent.click(await screen.findByTestId("dashboard-new-chat"));
  await screen.findByTestId("dashboard-new-chat-dialog");
  fireEvent.click(await screen.findByTestId("pick-new-chat-folder"));

  // The pick is the new chat's, so the open conversation is never moved...
  expect(
    fetchMock.mock.calls.some(
      ([input, init]) =>
        String(input) === `/coddy/sessions/${SID}/workspace` &&
        (init as RequestInit | undefined)?.method === "POST",
    ),
  ).toBe(false);
  // ... it is remembered for the next start, and the dialog shows it.
  expect(readLastWorkspaceDir()).toBe("/projects/picked");
  await waitFor(() =>
    expect(screen.getByTestId("new-chat-workspace").textContent).toBe(
      "/projects/picked",
    ),
  );
});

test("Escape drops the board's selection first and closes the board next", async () => {
  render(
    <ConfirmProvider>
      <App />
    </ConfirmProvider>,
  );
  await screen.findByTestId("chat-screen-stub");
  history.replaceState(null, "", "/#/dashboard");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await screen.findByTestId("dashboard-view", {}, { timeout: 5000 });

  fireEvent.click(await screen.findByTestId("dashboard-card"), {
    ctrlKey: true,
  });
  expect(await screen.findByTestId("dashboard-selection")).toBeTruthy();

  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByTestId("dashboard-selection")).toBeNull(),
  );
  expect(screen.getByTestId("dashboard-view")).toBeTruthy();

  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByTestId("dashboard-view")).toBeNull(),
  );
  expect(window.location.hash).toBe(`#/s/${SID}`);
});
