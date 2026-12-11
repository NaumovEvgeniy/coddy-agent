import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { initLocale } from "../i18n/i18n";
import DashboardView, { DASHBOARD_POLL_MS } from "./DashboardView";
import type { NewChatComposer } from "./types";

// The dialog's job is to mount the start screen's composer, not to be one:
// the field itself has its own suite (chat/Composer.test.tsx).
vi.mock("../chat/Composer", () => ({
  Composer: (props: {
    value: string;
    onChange: (value: string) => void;
    onSend: (text: string) => void;
  }) => (
    <div data-testid="composer-stub">
      <textarea
        aria-label="composer"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button type="button" onClick={() => props.onSend(props.value)}>
        send
      </button>
    </div>
  ),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const answer = {
  object: "coddy.dashboard",
  generatedAt: "2026-12-11T05:00:00Z",
  activeCount: 2,
  idleWindowHours: 24,
  sessions: [
    {
      id: "sess_work",
      status: "working",
      title: "Fixing the parser",
      model: "grok-4.7",
      cwd: "/p/api",
      updatedAt: "2026-12-11T04:59:00Z",
      turnActive: true,
      turnElapsedMs: 120_000,
      todoDone: 1,
      todoTotal: 4,
    },
    {
      id: "sess_wait",
      status: "waiting",
      title: "Deploy?",
      unread: true,
      pinned: true,
      permissionPending: true,
    },
    { id: "sess_err", status: "error", title: "Broken build" },
    { id: "sess_idle", status: "idle", title: "Done" },
  ],
};

const composer: NewChatComposer = {
  value: "",
  mode: "agent",
  modes: ["agent", "plan", "ask"],
  attachedFiles: [],
  onAttachedFilesChange: () => {},
  contextIdle: true,
  tokenUsage: null,
  compactionSettings: { enabled: true, autoEnabled: true, threshold: 80 },
  onContextCompacted: () => {},
  onModeChange: () => {},
  onChange: () => {},
  onSend: () => {},
};

const noop = () => {};

const fetchAnswering = (body: unknown = answer) =>
  vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/coddy/dashboard")) return json(body);
    return json({});
  });

const dashboardCalls = (mock: ReturnType<typeof vi.fn>) =>
  mock.mock.calls.filter(([url]) => String(url).startsWith("/coddy/dashboard"))
    .length;

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  });
};

beforeEach(() => {
  initLocale("en");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (document as unknown as Record<string, unknown>).hidden;
});

describe("columns", () => {
  test("every session is drawn in the column of its status", async () => {
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    await screen.findByText("Fixing the parser");
    expect(screen.getByTestId("dashboard-column-working")).toHaveTextContent(
      "Fixing the parser",
    );
    expect(screen.getByTestId("dashboard-column-waiting")).toHaveTextContent(
      "Deploy?",
    );
    expect(screen.getByTestId("dashboard-column-error")).toHaveTextContent(
      "Broken build",
    );
    expect(screen.getByTestId("dashboard-column-idle")).toHaveTextContent(
      "Done",
    );
    expect(
      screen.getByTestId("dashboard-column-working-count"),
    ).toHaveTextContent("1");
    expect(screen.getByTestId("dashboard-active")).toHaveTextContent(
      "2 active sessions",
    );
    expect(screen.getByTestId("dashboard-column-idle")).toHaveTextContent(
      "Last 24 h",
    );
  });

  test("a card opens its session", async () => {
    const onOpen = vi.fn();
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={onOpen}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    const card = await screen.findByRole("button", {
      name: "Open session Fixing the parser",
    });
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith("sess_work");
  });

  test("an unread session says so in words and carries the dot", async () => {
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    await screen.findByText("Deploy?");
    expect(screen.getByTestId("dashboard-unread")).toBeInTheDocument();
    expect(screen.getByText("Unread")).toBeInTheDocument();
    // The dot is not the only carrier: the card's own name says it too.
    expect(
      screen.getByRole("button", { name: "Open session Deploy?, unread" }),
    ).toBeInTheDocument();
  });

  test("a card does not repeat the status its column already names", async () => {
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    await screen.findByText("Broken build");
    const column = screen.getByTestId("dashboard-column-error");
    // The heading tells the status once; the card under it says nothing of it.
    expect(column.querySelector(".dashboard-column-head")).toHaveTextContent(
      "Failed",
    );
    const cards = within(column).getAllByTestId("dashboard-card");
    expect(cards).toHaveLength(1);
    expect(cards[0]).not.toHaveTextContent("Failed");
  });

  test("a failed read offers a retry", async () => {
    const fetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    expect(
      await screen.findByText("The dashboard could not be loaded"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("dashboard-retry"));
    await act(async () => {});
    expect(dashboardCalls(fetchMock)).toBe(2);
  });
});

describe("polling", () => {
  test("reads every ten seconds, and nothing while the tab is hidden", async () => {
    vi.useFakeTimers();
    const fetchMock = fetchAnswering();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    await act(async () => {});
    const loaded = dashboardCalls(fetchMock);
    expect(loaded).toBe(1);

    setHidden(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS * 3);
    });
    expect(dashboardCalls(fetchMock)).toBe(loaded);

    setHidden(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS);
    });
    expect(dashboardCalls(fetchMock)).toBe(loaded + 1);
  });
});

describe("the new-chat dialog", () => {
  test("opens the start screen's composer and closes on demand", async () => {
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={composer}
      />,
    );
    await screen.findByText("Fixing the parser");
    expect(screen.queryByTestId("dashboard-new-chat-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("dashboard-new-chat"));
    expect(screen.getByTestId("dashboard-new-chat-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("composer-stub")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Close the new chat dialog" }),
    );
    expect(screen.queryByTestId("dashboard-new-chat-dialog")).toBeNull();
  });

  test("a send goes through the composer's handler and closes the dialog", async () => {
    const onSend = vi.fn();
    vi.stubGlobal("fetch", fetchAnswering());
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={noop}
        enabled
        composer={{ ...composer, value: "hello", onSend }}
      />,
    );
    await screen.findByText("Fixing the parser");
    fireEvent.click(screen.getByTestId("dashboard-new-chat"));
    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith("hello", undefined);
    expect(screen.queryByTestId("dashboard-new-chat-dialog")).toBeNull();
  });
});

describe("switched off", () => {
  test("shows how to enable it and reads nothing", () => {
    const fetchMock = fetchAnswering();
    vi.stubGlobal("fetch", fetchMock);
    const onSettings = vi.fn();
    render(
      <DashboardView
        onClose={noop}
        onOpenSession={noop}
        onOpenSettings={onSettings}
        enabled={false}
        composer={composer}
      />,
    );
    expect(screen.getByTestId("dashboard-disabled")).toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-columns")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("dashboard-open-settings"));
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
