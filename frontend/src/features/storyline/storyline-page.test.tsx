import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { graph } from "../character-graph/api";
import {
  plotRoot,
  read,
  readReferenceOptions,
  write,
  type Chapter,
  type Job,
  type Scene,
} from "./api";
import { StorylinePage } from "./storyline-page";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  read: vi.fn(),
  readReferenceOptions: vi.fn().mockResolvedValue({ locations: [], times: [] }),
  write: vi.fn(),
}));
vi.mock("../character-graph/api", () => ({ graph: vi.fn() }));

const root = plotRoot("project", "story");
const first: Chapter = {
  id: "first",
  title: "共同项目",
  summary: "章节简介",
  status: "completed",
  kind: "chapter",
  version: 1,
  order_index: 0,
  scene_count: 1,
  created_at: "",
  updated_at: "",
};
const second: Chapter = {
  ...first,
  id: "second",
  title: "雨夜来信",
  status: "draft",
  order_index: 1,
  scene_count: 0,
};
const scene: Scene = {
  id: "scene",
  chapter_id: first.id,
  title: "咖啡馆",
  summary: "林夏推开咖啡馆的门。",
  status: "draft",
  location: "咖啡馆",
  time_of_day: "深夜",
  setting: "interior",
  blocks: [
    {
      id: "old-block",
      type: "action",
      content: "林夏推门而入。",
    },
  ],
  character_ids: [],
  schema_version: 1,
  version: 2,
  order_index: 0,
  created_at: "",
  updated_at: "",
};
let storedChapters: Chapter[];

beforeEach(() => {
  vi.resetAllMocks();
  storedChapters = [first, second];
  vi.mocked(readReferenceOptions).mockResolvedValue({
    locations: [],
    times: [],
  });
  vi.mocked(read).mockImplementation(async (path) => {
    if (path === root + "/chapters")
      return { items: storedChapters, version: 3 };
    if (path === root + "/chapters/first/scenes")
      return { items: [scene], version: 2 };
    if (path.endsWith("/scenes")) return { items: [], version: 1 };
    if (path === root + "/jobs") return [];
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.mocked(graph).mockResolvedValue({
    characters: [],
    relationships: [],
    layout: { node_positions: {}, version: 1 },
  });
});

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StorylinePage projectId="project" storyId="story" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("saves chapter changes with the original version and reopens persisted data", async () => {
  const user = userEvent.setup();
  const { unmount } = renderPage();
  const title = await screen.findByRole("textbox", { name: "章节标题" });
  expect(
    screen.queryByRole("heading", { name: "剧情" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(/草稿|已完成/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "章节状态" }),
  ).not.toBeInTheDocument();
  await user.clear(title);
  await user.type(title, "新的章节名称");
  await user.type(screen.getByRole("textbox", { name: "章节简介" }), "已补充");
  expect(write).not.toHaveBeenCalled();

  vi.mocked(write).mockImplementationOnce(async () => {
    const updated = {
      ...first,
      title: "新的章节名称",
      summary: "章节简介已补充",
      version: 2,
    };
    storedChapters = [updated, second];
    return updated;
  });
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(write).toHaveBeenCalledWith(root + "/chapters/first", "PATCH", {
    title: "新的章节名称",
    summary: "章节简介已补充",
    status: "completed",
    expected_version: 1,
  });
  expect(await screen.findByText("已保存")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /新的章节名称/, current: true }),
  ).toHaveAttribute("aria-current", "true");

  unmount();
  renderPage();
  expect(await screen.findByRole("textbox", { name: "章节标题" })).toHaveValue(
    "新的章节名称",
  );
});

it("keeps the submitted draft after a version conflict and while switching chapters", async () => {
  const user = userEvent.setup();
  renderPage();
  const summary = await screen.findByRole("textbox", { name: "章节简介" });
  await user.clear(summary);
  await user.type(summary, "保留这段修改");
  vi.mocked(write).mockRejectedValueOnce(new Error("内容已被更新"));
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("内容已被更新");

  await user.click(screen.getByRole("button", { name: /章节目录/ }));
  expect(screen.getByRole("button", { name: /章节目录/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await user.click(screen.getByRole("button", { name: /雨夜来信.*个场景/ }));
  expect(screen.getByRole("button", { name: /章节目录/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByRole("textbox", { name: "章节标题" })).toHaveValue(
    "雨夜来信",
  );

  await user.click(screen.getByRole("button", { name: /共同项目.*未保存/ }));
  expect(screen.getByRole("textbox", { name: "章节简介" })).toHaveValue(
    "保留这段修改",
  );
});

it.each([0, 1])(
  "opens a new chapter from directory action %s and selects it after saving",
  async (index) => {
    const user = userEvent.setup();
    renderPage();
    const directory = screen.getByRole("navigation", { name: "章节目录" });
    const create = within(directory).getAllByRole("button", {
      name: "新建章节",
    })[index];
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    const dialog = await screen.findByRole("dialog", { name: "新建章节" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "章节标题" }),
      "镜后之人",
    );
    vi.mocked(write).mockImplementationOnce(async () => {
      const created = {
        ...first,
        id: "third",
        title: "镜后之人",
        summary: "",
        order_index: 2,
      };
      storedChapters = [first, second, created];
      return created;
    });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(write).toHaveBeenCalledWith(root + "/chapters", "POST", {
      title: "镜后之人",
      summary: "",
    });
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "章节标题" })).toHaveValue(
        "镜后之人",
      );
    });
    expect(
      within(directory).getByRole("button", {
        name: /镜后之人/,
        current: true,
      }),
    ).toHaveAttribute("aria-current", "true");
  },
);

const inlineJob: Job = {
  id: "inline-job",
  status: "succeeded",
  error: null,
  applied: false,
  request: {
    idea: "续写",
    chapter_count: 3,
    style: "",
    depth: "structure",
    operation: "inline_continue",
    scene_id: scene.id,
    expected_version: scene.version,
  },
  result: {
    chapters: [],
    blocks: [
      { id: "suggestion", type: "narration", content: "角落里传来一阵轻响。" },
    ],
  },
  created_at: "",
};

it("shows a continuation without saving it until Tab accepts it", async () => {
  const user = userEvent.setup();
  vi.mocked(write)
    .mockResolvedValueOnce(inlineJob)
    .mockResolvedValueOnce({ ...scene, version: 3 });
  renderPage();
  await user.click(
    await screen.findByRole("button", { name: "编辑场景 咖啡馆" }),
  );
  const toggle = screen.getByRole("switch", { name: "AI 续写" });
  const field = screen.getByRole("textbox", { name: "场景内容" });
  expect(toggle).not.toBeChecked();
  expect(
    screen.queryByRole("button", { name: "续写当前场景" }),
  ).not.toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();

  await user.click(toggle);
  await waitFor(() =>
    expect(field).toHaveAttribute(
      "data-continuation",
      "\n角落里传来一阵轻响。",
    ),
  );
  expect(field).toHaveFocus();
  expect(field.textContent).toBe(scene.summary);
  expect(write).toHaveBeenCalledWith(
    root + "/jobs",
    "POST",
    expect.objectContaining({
      operation: "inline_continue",
      scene_id: scene.id,
      expected_version: scene.version,
    }),
    expect.any(String),
  );
  expect(write).toHaveBeenCalledTimes(1);
  await user.tab();
  expect(field).toHaveFocus();
  expect(field).not.toHaveAttribute("data-continuation");
  expect(field.textContent).toBe(scene.summary + "\n角落里传来一阵轻响。");

  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(write).toHaveBeenLastCalledWith(
    root + "/scenes/scene",
    "PATCH",
    expect.objectContaining({
      summary: scene.summary + "\n角落里传来一阵轻响。",
      blocks: scene.blocks,
      expected_version: scene.version,
    }),
  );
});

it("ignores a suggestion whose source changed before the job returned", async () => {
  const user = userEvent.setup();
  let finish!: (job: Job) => void;
  vi.mocked(write).mockReturnValueOnce(
    new Promise<Job>((resolve) => {
      finish = resolve;
    }),
  );
  renderPage();
  await user.click(
    await screen.findByRole("button", { name: "编辑场景 咖啡馆" }),
  );
  await user.click(screen.getByRole("switch", { name: "AI 续写" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const field = screen.getByRole("textbox", { name: "场景内容" });
  await user.keyboard("另一个开头");
  await act(async () => finish(inlineJob));
  expect(field).not.toHaveAttribute("data-continuation");
  expect(field.textContent).toContain("另一个开头");
  expect(
    screen.queryByRole("button", { name: "接受建议" }),
  ).not.toBeInTheDocument();
});

it("hides the block editor and preserves previously saved blocks when editing a scene", async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(
    await screen.findByRole("button", { name: "编辑场景 咖啡馆" }),
  );
  const editor = within(screen.getByRole("region", { name: "章节内容" }));
  expect(
    editor.queryByRole("textbox", { name: /^内容块/ }),
  ).not.toBeInTheDocument();
  for (const name of ["动作", "对白", "旁白"]) {
    expect(editor.queryByRole("button", { name })).not.toBeInTheDocument();
  }

  const title = editor.getByRole("textbox", { name: "场景标题" });
  await user.clear(title);
  await user.type(title, "雨中的咖啡馆");
  vi.mocked(write).mockResolvedValueOnce({
    ...scene,
    title: "雨中的咖啡馆",
    version: 3,
  });
  await user.click(editor.getByRole("button", { name: "保存" }));
  expect(write).toHaveBeenCalledWith(
    root + "/scenes/scene",
    "PATCH",
    expect.objectContaining({
      title: "雨中的咖啡馆",
      expected_version: scene.version,
      blocks: scene.blocks,
    }),
  );
});
