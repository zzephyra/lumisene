import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError, apiRequest } from "../../lib/api";
import { detail, graph, save, type Character } from "./api";
import { CharactersPage, groupCharacters } from "./characters-page";

vi.mock("./api", async () => {
  const actual = await vi.importActual<typeof import("./api")>("./api");
  return { ...actual, graph: vi.fn(), detail: vi.fn(), save: vi.fn() };
});
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return { ...actual, apiRequest: vi.fn() };
});
vi.mock("../uploads", () => ({ uploadFile: vi.fn() }));

beforeEach(() => {
  vi.mocked(apiRequest).mockResolvedValue({ images: [], jobs: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("groups characters by role and keeps unlabeled characters last", () => {
  const groups = groupCharacters([
    card("1", "周远", "配角"),
    card("2", "林夏", "主角"),
    card("3", "路人", ""),
    card("4", "陈默", "主角"),
  ]);
  expect(groups.map(([role]) => role)).toEqual(["主角", "配角", "未标注定位"]);
  expect(groups[0][1].map((item) => item.name)).toEqual(["林夏", "陈默"]);
});

it("lists the current story characters in role sections", async () => {
  vi.mocked(graph).mockResolvedValue({
    characters: [card("1", "林夏", "主角"), card("2", "周远", "配角")],
    relationships: [],
    layout: { version: 1 },
  });
  renderPage();
  expect(await screen.findByRole("heading", { name: "主角 1" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "配角 1" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "林夏" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "林夏" })).not.toBeInTheDocument();
  expect(screen.getAllByText("形象待生成")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "生成" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "上传" })).toHaveLength(2);
  expect(screen.getByRole("link", { name: "人物关系" })).toHaveAttribute(
    "href",
    "/projects/project-1/stories/story-1/relations",
  );
  expect(graph).toHaveBeenCalledWith("project-1", "story-1", expect.any(AbortSignal));
});

it("opens a character dialog instead of the relationship graph", async () => {
  mockEditableCharacter();
  renderPage();
  (await screen.findByRole("button", { name: "查看 林夏" })).click();
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "林夏" })).toBeInTheDocument();
  expect(screen.getByDisplayValue("林夏")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "视觉预览" })).toBeInTheDocument();
  expect(screen.getByText("还没有人物形象")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "外貌特征" })).toBeInTheDocument();
  expect(screen.getByDisplayValue("黑色短发")).toBeInTheDocument();
  expect(screen.getByLabelText("概述")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "添加外貌特征" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "添加人物性格" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "人物成长" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "自定义属性" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "目标与动机" })).not.toBeInTheDocument();
  expect(detail).toHaveBeenCalledWith(
    "project-1",
    "story-1",
    { kind: "character", id: "1" },
    expect.any(AbortSignal),
  );
});

it("keeps image actions in the full preview instead of over the thumbnail", async () => {
  mockEditableCharacter();
  vi.mocked(apiRequest).mockResolvedValue({
    images: [
      { id: "main", image_url: "/main.png", is_primary: true },
      { id: "ref", image_url: "/ref.png", is_primary: false },
    ],
    jobs: [],
  });
  const user = userEvent.setup();
  await openCharacterForEditing(user);
  const image = await screen.findByRole("button", { name: "查看参考形象" });
  expect(screen.queryByRole("button", { name: "图片操作" })).not.toBeInTheDocument();

  await user.click(image);
  expect(screen.getByRole("dialog", { name: "人物形象预览" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "设为主要形象" }));
  expect(apiRequest).toHaveBeenCalledWith(
    expect.objectContaining({ method: "PUT", path: expect.stringMatching(/\/ref\/primary$/) }),
  );
  const remove = screen.getByRole("button", { name: "删除图片" });
  await waitFor(() => expect(remove).toBeEnabled());
  await user.click(remove);
  expect(screen.getByRole("dialog", { name: "删除人物图片？" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "确认删除" }));
  expect(apiRequest).toHaveBeenCalledWith(
    expect.objectContaining({ method: "DELETE", path: expect.stringMatching(/\/ref$/) }),
  );
});

it("closes after the character save succeeds and refreshes the card", async () => {
  const character = mockEditableCharacter();
  let finishSave!: (value: Character) => void;
  vi.mocked(save).mockReturnValueOnce(new Promise((resolve) => {
    finishSave = resolve;
  }));
  const user = userEvent.setup();
  const name = await openCharacterForEditing(user);
  await user.clear(name);
  await user.type(name, "林秋");
  await user.click(screen.getByRole("button", { name: "保存" }));

  expect(save).toHaveBeenCalledWith(
    "project-1",
    "story-1",
    "character",
    expect.objectContaining({ name: "林秋", expected_version: 1 }),
    "1",
  );
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

  vi.mocked(graph).mockResolvedValue({
    characters: [{ ...card("1", "林秋", "主角"), version: 2 }],
    relationships: [],
    layout: { version: 1 },
  });
  finishSave({ ...character, name: "林秋", version: 2 });

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await screen.findByRole("button", { name: "查看 林秋" })).toBeInTheDocument();
});

it("keeps the dialog and draft open when the save conflicts", async () => {
  const character = mockEditableCharacter();
  vi.mocked(save).mockRejectedValueOnce(new ApiError({
    status: 409,
    code: "version_conflict",
    message: "人物档案已更新",
    details: {},
    requestId: null,
  }));
  const user = userEvent.setup();
  const name = await openCharacterForEditing(user);
  await user.clear(name);
  await user.type(name, "林秋");
  vi.mocked(detail).mockResolvedValue({ ...character, name: "服务端姓名", version: 2 });

  await user.click(screen.getByRole("button", { name: "保存" }));

  expect(await screen.findByText("人物档案已更新")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "保存" })).toBeEnabled());
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(name).toHaveValue("林秋");
});

async function openCharacterForEditing(user: ReturnType<typeof userEvent.setup>) {
  renderPage();
  await user.click(await screen.findByRole("button", { name: "查看 林夏" }));
  return screen.findByRole("textbox", { name: "姓名" });
}

function mockEditableCharacter() {
  vi.mocked(graph).mockResolvedValue({
    characters: [card("1", "林夏", "主角")],
    relationships: [],
    layout: { version: 1 },
  });
  const character: Character = {
    id: "1",
    project_id: "project-1",
    name: "林夏",
    title: "",
    role_type: "主角",
    gender: "",
    age: "",
    occupation: "",
    version: 1,
    profile_data: {
      schema_version: 1,
      appearance: {
        概述: {
          value: "黑色短发",
          source_type: "user",
          review_status: "confirmed",
        },
      },
    },
  };
  vi.mocked(detail).mockResolvedValue(character);
  return character;
}

it("shows an empty state when the story has no characters", async () => {
  vi.mocked(graph).mockResolvedValue({
    characters: [],
    relationships: [],
    layout: { version: 1 },
  });
  renderPage();
  expect(await screen.findByRole("heading", { name: "还没有人物" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "打开人物关系" })).toHaveAttribute(
    "href",
    "/projects/project-1/stories/story-1/relations",
  );
});

it("retries after the character list fails to load", async () => {
  vi.mocked(graph)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({
      characters: [card("1", "林夏", "主角")],
      relationships: [],
      layout: { version: 1 },
    });
  renderPage();
  expect(await screen.findByRole("alert")).toHaveTextContent("人物加载失败");
  screen.getByRole("button", { name: "重试" }).click();
  expect(await screen.findByRole("heading", { name: "主角 1" })).toBeInTheDocument();
});

function renderPage() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <CharactersPage projectId="project-1" storyId="story-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function card(id: string, name: string, role: string) {
  return {
    id,
    name,
    title: "",
    role_type: role,
    age: "",
    occupation: "",
    summary: "",
    avatar_url: null,
    version: 1,
  };
}
