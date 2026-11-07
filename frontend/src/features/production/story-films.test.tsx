import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiRequest } from "../../lib/api";
import { defaultSettings, type Production } from "./api";
import { StoryFilms } from "./story-films";

vi.mock("../../lib/api", async () => {
  const actual =
    await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, apiRequest: vi.fn() };
});

function film(id: string, title: string): Production {
  return {
    id,
    story_id: "s",
    version: 1,
    readiness: {
      allowed: true,
      billing: "no_generation",
      pending_shots: 0,
      message: "",
    },
    title,
    updated_at: "2026-10-30T00:00:00Z",
    settings: {
      ...defaultSettings,
      aspect_ratio: "9:16",
      resolution: "1080",
      target_duration: 15,
    },
    snapshot: { chapters: [{ id: "c", title: "雨夜来信" }] },
    board: { adaptation_summary: "", visual_style: "", scenes: [] },
    runs: [],
  } as Production;
}

describe("成片批量删除", () => {
  let items: Production[];

  beforeEach(() => {
    items = [film("a", "甲"), film("b", "乙")];
    vi.mocked(apiRequest).mockImplementation(async (request) => {
      if (request.method === "POST" && request.path.endsWith("/batch-delete")) {
        const ids = (request.body as { ids: string[] }).ids;
        items = items.filter((item) => !ids.includes(item.id));
        return { deleted: ids.length, skipped: 0 };
      }
      return items;
    });
  });

  it("全选后确认删除，并保留正在生成的提示文案", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StoryFilms projectId="p" storyId="s" onCreate={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "选择" });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "全选" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "选择" }));
    await user.click(screen.getByRole("checkbox", { name: "选择 甲" }));
    expect(screen.getByText("已选择 1 个")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消选择" }));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "选择" }));
    expect(screen.getByRole("checkbox", { name: "选择 甲" })).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "选择 乙" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全选" }));
    await user.click(screen.getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("删除 2 个制作项目");
    expect(dialog).toHaveTextContent("资产库中的图片和视频会保留");
    expect(dialog).toHaveTextContent("正在生成的项目会跳过");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(screen.queryByText("甲")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("乙")).not.toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/projects/p/stories/s/productions/batch-delete",
        body: { ids: ["a", "b"] },
        csrf: true,
      }),
    );
  });
});
