import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  Ellipsis,
  GripVertical,
  List,
  Plus,
  Save,
  Sparkles,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import type { components } from "../../api/schema";
import { graph } from "../character-graph/api";
import { AIStoryDialog } from "./ai-dialog";
import { SceneEditor } from "./scene-editor";
import {
  read,
  write,
  plotRoot,
  message,
  type Chapter,
  type Chapters,
  type Scene,
  type Scenes,
  type Generate,
  type Job,
} from "./api";
import "./storyline.css";

type PlotDetails = Pick<
  components["schemas"]["ChapterInput"],
  "title" | "summary"
>;
type ChapterDraft = Omit<components["schemas"]["ChapterUpdate"], "status">;
type PlotItem =
  | { kind: "chapter"; value: Chapter }
  | { kind: "scene"; value: Scene };

export function StorylinePage({
  projectId,
  storyId,
}: {
  projectId: string;
  storyId: string;
}) {
  const queryClient = useQueryClient();
  const saveRef = useRef<(() => Promise<boolean>) | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const directoryId = useId();
  const directoryToggle = useRef<HTMLButtonElement>(null);
  const root = plotRoot(projectId, storyId);
  const chaptersKey = ["plot", projectId, storyId, "chapters"];
  const [selectedChapterId, setSelectedChapterId] = useState<string>();
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [scene, setScene] = useState<Scene>();
  const [continuationEnabled, setContinuationEnabled] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, ChapterDraft>>({});
  const [savedChapterId, setSavedChapterId] = useState<string>();
  const [edit, setEdit] = useState<{ kind: PlotItem["kind"] }>();
  const [deleting, setDeleting] = useState<PlotItem>();
  const [error, setError] = useState("");
  const [chapterError, setChapterError] = useState<{
    id: string;
    message: string;
  }>();
  const [pending, setPending] = useState(false);
  const [drag, setDrag] = useState<{ kind: PlotItem["kind"]; id: string }>();
  const [ai, setAI] = useState<Generate>();
  const [jobId, setJobId] = useState<string>();

  const chapters = useQuery({
    queryKey: chaptersKey,
    queryFn: ({ signal }) => read<Chapters>(root + "/chapters", signal),
  });
  const chapterItems = chapters.data?.items ?? [];
  const current =
    chapterItems.find((item) => item.id === selectedChapterId) ??
    chapterItems[0];
  const chapterId = current?.id;
  const draft = chapterId ? drafts[chapterId] : undefined;
  const hasDrafts = Object.keys(drafts).length > 0;
  const scenes = useQuery({
    queryKey: ["plot", projectId, storyId, chapterId, "scenes"],
    queryFn: ({ signal }) =>
      read<Scenes>(root + `/chapters/${chapterId}/scenes`, signal),
    enabled: !!chapterId,
  });
  const jobsKey = ["plot", projectId, storyId, "jobs"];
  const jobs = useQuery({
    queryKey: jobsKey,
    queryFn: ({ signal }) => read<Job[]>(root + "/jobs", signal),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === "queued" || j.status === "running")
        ? 1500
        : false,
  });
  const people = useQuery({
    queryKey: ["character-graph", projectId, storyId],
    queryFn: ({ signal }) => graph(projectId, storyId, signal),
    enabled: !!chapterId,
  });

  useEffect(() => {
    if (chapterId !== selectedChapterId) setSelectedChapterId(chapterId);
  }, [chapterId, selectedChapterId]);

  useEffect(() => {
    pageRef.current?.scrollTo?.(0, 0);
    contentRef.current?.scrollTo?.(0, 0);
  }, [chapterId, scene?.id]);

  useEffect(() => {
    if (!hasDrafts) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const onLink = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("a[href]") &&
        !window.confirm("有未保存的章节修改，确定离开吗？")
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", onLink, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", onLink, true);
    };
  }, [hasDrafts]);

  async function refresh(includeScenes = true) {
    await Promise.all([
      chapters.refetch(),
      ...(includeScenes && chapterId ? [scenes.refetch()] : []),
      jobs.refetch(),
    ]);
  }

  async function mutate(task: () => Promise<void>, includeScenes: boolean) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await task();
      await refresh(includeScenes);
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(false);
    }
  }

  async function cacheChapter(result: Chapter) {
    await queryClient.cancelQueries({ queryKey: chaptersKey, exact: true });
    queryClient.setQueryData<Chapters>(chaptersKey, (list) => {
      if (!list) return list;
      const previous = list.items.find((item) => item.id === result.id);
      return {
        ...list,
        items: previous
          ? list.items.map((item) =>
              item.id === result.id
                ? {
                    ...item,
                    title: result.title,
                    summary: result.summary,
                    status: result.status,
                    version: result.version,
                    updated_at: result.updated_at,
                  }
                : item,
            )
          : [...list.items, result],
      };
    });
  }

  function clearDraft(id: string) {
    setDrafts((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  async function saveChapter(chapter: Chapter, value: ChapterDraft) {
    if (pending) return;
    setPending(true);
    setChapterError(undefined);
    try {
      const result = await write<Chapter>(
        root + `/chapters/${chapter.id}`,
        "PATCH",
        { ...value, status: chapter.status },
      );
      await cacheChapter(result);
      clearDraft(chapter.id);
      setSavedChapterId(chapter.id);
      await chapters.refetch();
    } catch (e) {
      setChapterError({ id: chapter.id, message: message(e) });
    } finally {
      setPending(false);
    }
  }

  async function flushScene() {
    if (pending) return false;
    if (!saveRef.current) return true;
    setPending(true);
    try {
      return await saveRef.current();
    } finally {
      setPending(false);
    }
  }

  async function openChapter(id: string) {
    if (!(await flushScene())) return;
    setSelectedChapterId(id);
    setScene(undefined);
    setDirectoryOpen(false);
    directoryToggle.current?.focus();
    setError("");
  }

  function openScene(item: Scene) {
    setError("");
    setSelectedChapterId(item.chapter_id);
    setScene(item);
    setDirectoryOpen(false);
  }

  async function openCreateChapter() {
    if (!(await flushScene())) return;
    setError("");
    setEdit({ kind: "chapter" });
  }

  function changeOrder(kind: PlotItem["kind"], id: string, target: number) {
    const list = kind === "chapter" ? chapters.data : scenes.data;
    if (!list || target < 0 || target >= list.items.length) return;
    const ids = list.items.map((item) => item.id);
    const from = ids.indexOf(id);
    if (from < 0 || from === target) return;
    ids.splice(target, 0, ids.splice(from, 1)[0]);
    void mutate(async () => {
      await write(
        root +
          (kind === "chapter"
            ? "/chapters/order"
            : `/chapters/${chapterId}/scenes/order`),
        "PUT",
        { ids, expected_version: list.version },
      );
    }, kind === "scene");
  }

  function reorderTarget(kind: PlotItem["kind"], index: number) {
    return {
      onDragOver: (event: DragEvent) => {
        if (drag?.kind === kind) event.preventDefault();
      },
      onDrop: (event: DragEvent) => {
        if (drag?.kind !== kind) return;
        event.preventDefault();
        changeOrder(kind, drag.id, index);
        setDrag(undefined);
      },
    };
  }

  async function openDelete(item: PlotItem) {
    if (
      item.kind === "chapter" &&
      item.value.id === scene?.chapter_id &&
      !(await flushScene())
    )
      return;
    setError("");
    setDeleting(item);
  }

  function openAI(request: Generate) {
    setJobId(undefined);
    setAI(request);
  }

  async function updateJob(job: Job) {
    await queryClient.cancelQueries({ queryKey: jobsKey, exact: true });
    queryClient.setQueryData<Job[]>(jobsKey, (rows) => [
      job,
      ...(rows ?? []).filter((row) => row.id !== job.id),
    ]);
  }

  async function openJob(job: Job) {
    if (!(await flushScene())) return;
    setJobId(job.id);
    setAI(job.request);
  }

  const sceneItems = scenes.data?.items ?? [];
  const activeJobs =
    jobs.data
      ?.filter(
        (job) =>
          job.request.operation !== "inline_continue" &&
          !job.applied &&
          job.status !== "canceled",
      )
      .slice(0, 8) ?? [];
  const canCreateChapter = !!chapters.data && !pending;

  return (
    <div className="plot-page" ref={pageRef}>
      {error && !edit && !deleting && (
        <div role="alert" className="plot-error">
          {error}
        </div>
      )}
      <div className="plot-workspace">
        <aside className="plot-sidebar">
          <Button asChild variant="outline" className="plot-directory-toggle">
            <button
              ref={directoryToggle}
              type="button"
              aria-expanded={directoryOpen}
              aria-controls={directoryId}
              onClick={() => setDirectoryOpen((open) => !open)}
            >
              <List size={16} />
              <span>章节目录</span>
              {current && (
                <span className="plot-directory-current">{current.title}</span>
              )}
              <ChevronDown size={16} />
            </button>
          </Button>
          <nav
            id={directoryId}
            aria-label="章节目录"
            className={`plot-directory ${directoryOpen ? "is-open" : ""}`}
            onKeyDown={(event) => {
              if (event.key === "Escape" && directoryOpen) {
                setDirectoryOpen(false);
                directoryToggle.current?.focus();
              }
            }}
          >
            <div className="plot-directory-head">
              <div className="plot-directory-title">
                <h3>章节</h3>
                <Button
                  variant="ghost"
                  className="plot-directory-ai"
                  disabled={pending}
                  onClick={async () => {
                    if (await flushScene()) {
                      openAI({
                        idea: "",
                        operation: "outline",
                        chapter_count: 3,
                        style: "",
                        depth: "structure",
                      });
                    }
                  }}
                >
                  <Sparkles size={16} />
                  AI 生成剧情
                </Button>
              </div>
              <Button
                variant="outline"
                className="plot-directory-add"
                disabled={!canCreateChapter}
                onClick={() => void openCreateChapter()}
              >
                <Plus size={16} />
                新建章节
              </Button>
            </div>
            <ul className="plot-chapter-list">
              {chapterItems.map((item, index) => (
                <li
                  key={item.id}
                  className={`plot-chapter-row ${item.id === chapterId ? "is-current" : ""} ${drag?.id === item.id ? "is-dragging" : ""}`}
                  {...reorderTarget("chapter", index)}
                >
                  <button
                    type="button"
                    className="plot-chapter-link"
                    aria-current={item.id === chapterId ? "true" : undefined}
                    disabled={pending}
                    onClick={() => void openChapter(item.id)}
                  >
                    <span className="plot-chapter-order">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="plot-chapter-label">
                      <span className="plot-chapter-title">{item.title}</span>
                      <span className="plot-chapter-meta">
                        {item.scene_count} 个场景
                        {drafts[item.id] && " · 未保存"}
                      </span>
                    </span>
                  </button>
                  <PlotItemActions
                    title={item.title}
                    pending={pending}
                    index={index}
                    total={chapterItems.length}
                    move={(target) => changeOrder("chapter", item.id, target)}
                    startDrag={() => setDrag({ kind: "chapter", id: item.id })}
                    endDrag={() => setDrag(undefined)}
                    remove={() =>
                      void openDelete({ kind: "chapter", value: item })
                    }
                  />
                </li>
              ))}
            </ul>
            <div className="plot-directory-foot">
              <Button
                variant="ghost"
                className="plot-directory-add"
                disabled={!canCreateChapter}
                onClick={() => void openCreateChapter()}
              >
                <Plus size={16} />
                新建章节
              </Button>
            </div>
          </nav>
        </aside>
        <section
          className="plot-content"
          ref={contentRef}
          aria-label="章节内容"
        >
          {chapters.isPending ? (
            <p role="status">正在加载章节…</p>
          ) : chapters.isError && !chapters.data ? (
            <div role="alert" className="plot-empty">
              章节加载失败
              <Button onClick={() => void chapters.refetch()}>重试</Button>
            </div>
          ) : scene && scene.chapter_id === chapterId ? (
            <SceneEditor
              key={scene.id + ":" + scene.version}
              root={root}
              saveRef={saveRef}
              projectId={projectId}
              storyId={storyId}
              scene={scene}
              continuationEnabled={continuationEnabled}
              onContinuationChange={setContinuationEnabled}
              onBack={() => setScene(undefined)}
              onSaved={() => void scenes.refetch()}
              jobs={jobs.data}
              onJobSubmitted={updateJob}
            />
          ) : current ? (
            <>
              <form
                className="plot-chapter-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (draft?.title.trim()) void saveChapter(current, draft);
                }}
              >
                <div className="plot-section-heading">
                  <h3>{current.title}</h3>
                  <div className="plot-actions">
                    <span className="plot-save-status" role="status">
                      {draft
                        ? "未保存"
                        : savedChapterId === current.id
                          ? "已保存"
                          : ""}
                    </span>
                    <Button
                      type="submit"
                      disabled={pending || !draft?.title.trim()}
                    >
                      <Save size={16} />
                      保存
                    </Button>
                  </div>
                </div>
                <PlotFields
                  label="章节"
                  value={draft ?? current}
                  disabled={pending}
                  change={(value) =>
                    setDrafts((previous) => ({
                      ...previous,
                      [current.id]: {
                        ...value,
                        expected_version:
                          previous[current.id]?.expected_version ??
                          current.version,
                      },
                    }))
                  }
                />
                {chapterError?.id === current.id && (
                  <p role="alert" className="plot-chapter-error">
                    保存失败。{chapterError.message}，修改仍保留在编辑区。
                  </p>
                )}
              </form>
              <section className="plot-scene-section" aria-label="本章场景">
                <div className="plot-section-heading">
                  <h3>场景</h3>
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      setError("");
                      setEdit({ kind: "scene" });
                    }}
                  >
                    <Plus size={16} />
                    新建场景
                  </Button>
                </div>
                {scenes.isPending ? (
                  <p role="status">正在加载场景…</p>
                ) : scenes.isError ? (
                  <div role="alert">
                    场景加载失败{" "}
                    <Button onClick={() => void scenes.refetch()}>重试</Button>
                  </div>
                ) : !sceneItems.length ? (
                  <p className="plot-scene-empty">本章还没有场景。</p>
                ) : (
                  <div className="plot-scenes">
                    {sceneItems.map((item, index) => (
                      <article
                        className={`plot-card ${drag?.id === item.id ? "is-dragging" : ""}`}
                        key={item.id}
                        {...reorderTarget("scene", index)}
                      >
                        <div className="plot-card-top">
                          <span>场景 {String(index + 1).padStart(2, "0")}</span>
                          <PlotItemActions
                            title={item.title}
                            pending={pending}
                            index={index}
                            total={sceneItems.length}
                            move={(target) =>
                              changeOrder("scene", item.id, target)
                            }
                            startDrag={() =>
                              setDrag({ kind: "scene", id: item.id })
                            }
                            endDrag={() => setDrag(undefined)}
                            edit={() => openScene(item)}
                            remove={() =>
                              void openDelete({ kind: "scene", value: item })
                            }
                          />
                        </div>
                        <button
                          type="button"
                          className="plot-card-open"
                          aria-label={`编辑场景 ${item.title}`}
                          disabled={pending}
                          onClick={() => openScene(item)}
                        >
                          <span className="plot-scene-title">{item.title}</span>
                          <span className="plot-summary">
                            {[
                              item.time_of_day,
                              item.setting === "interior"
                                ? "室内"
                                : item.setting === "exterior"
                                  ? "室外"
                                  : "",
                              item.location,
                            ]
                              .filter(Boolean)
                              .join(" / ")}
                          </span>
                          {item.summary && (
                            <span className="plot-summary">{item.summary}</span>
                          )}
                        </button>
                        {!!item.character_ids?.length && (
                          <p className="plot-scene-people">
                            出场人物：
                            {item.character_ids
                              .map(
                                (id) =>
                                  people.data?.characters.find(
                                    (person) => person.id === id,
                                  )?.name ??
                                  (people.isPending
                                    ? "加载中"
                                    : "人物引用失效"),
                              )
                              .join("、")}
                          </p>
                        )}
                        <footer>{item.blocks?.length ?? 0} 个内容块</footer>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : (
            <div className="plot-empty">
              <BookOpen size={32} />
              <h3>还没有章节</h3>
              <Button
                variant="outline"
                disabled={!canCreateChapter}
                onClick={() => void openCreateChapter()}
              >
                <Plus size={16} />
                新建第一章
              </Button>
            </div>
          )}
          {!!activeJobs.length && (
            <section className="plot-jobs">
              <h3>AI 创作记录</h3>
              {activeJobs.map((job) => (
                <Button
                  key={job.id}
                  variant="outline"
                  disabled={pending}
                  onClick={() => void openJob(job)}
                >
                  {job.request.operation === "outline"
                    ? "剧情生成"
                    : "场景辅助"}
                  {" · "}
                  {
                    {
                      queued: "排队中",
                      running: "生成中",
                      succeeded: "查看预览",
                      failed: "失败，查看详情",
                      canceled: "已放弃",
                    }[job.status]
                  }
                </Button>
              ))}
            </section>
          )}
        </section>
      </div>
      {edit && (
        <EditDialog
          kind={edit.kind}
          pending={pending}
          error={error}
          close={() => setEdit(undefined)}
          save={(value) =>
            void mutate(async () => {
              if (edit.kind === "chapter") {
                const created = await write<Chapter>(
                  root + "/chapters",
                  "POST",
                  value,
                );
                await cacheChapter(created);
                setSelectedChapterId(created.id);
                setScene(undefined);
                setDirectoryOpen(false);
              } else {
                await write(
                  root + `/chapters/${chapterId}/scenes`,
                  "POST",
                  value,
                );
              }
              setEdit(undefined);
            }, edit.kind === "scene")
          }
        />
      )}
      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleting(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>
            删除{deleting?.kind === "chapter" ? "章节" : "场景"}？
          </DialogTitle>
          <DialogDescription>
            {deleting?.kind === "chapter"
              ? "同时删除本章所有场景和正文，无法撤销。"
              : "删除此场景及其正文，无法撤销。"}
          </DialogDescription>
          <Button
            variant="outline"
            onClick={() => setDeleting(undefined)}
            disabled={pending}
          >
            取消
          </Button>
          <Button
            disabled={pending}
            onClick={() => {
              if (!deleting) return;
              const { kind, value } = deleting;
              void mutate(async () => {
                await write(
                  root +
                    `/${kind === "chapter" ? "chapters" : "scenes"}/${value.id}?expected_version=${value.version}`,
                  "DELETE",
                );
                if (kind === "chapter") {
                  clearDraft(value.id);
                  if (value.id === chapterId) setScene(undefined);
                }
                setDeleting(undefined);
              }, kind === "scene");
            }}
          >
            确认删除
          </Button>
          {error && <p role="alert">{error}</p>}
        </DialogContent>
      </Dialog>
      {ai && (
        <AIStoryDialog
          key={jobId ?? "new"}
          root={root}
          request={ai}
          job={jobs.data?.find((j) => j.id === jobId)}
          onClose={() => setAI(undefined)}
          onRefresh={(job) => {
            if (job) setJobId(job.id);
            void jobs.refetch();
          }}
          onApplied={() => {
            void refresh();
            if (scene)
              void read<Scene>(root + `/scenes/${scene.id}`)
                .then((result) =>
                  setScene((open) => (open?.id === result.id ? result : open)),
                )
                .catch((e) => setError(message(e)));
          }}
        />
      )}
    </div>
  );
}

function PlotItemActions({
  title,
  pending,
  index,
  total,
  move,
  startDrag,
  endDrag,
  edit,
  remove,
}: {
  title: string;
  pending: boolean;
  index: number;
  total: number;
  move: (target: number) => void;
  startDrag: () => void;
  endDrag: () => void;
  edit?: () => void;
  remove: () => void;
}) {
  return (
    <>
      <span
        draggable={!pending && total > 1}
        title="拖动排序"
        className="plot-drag"
        aria-hidden="true"
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", title);
          startDrag();
        }}
        onDragEnd={endDrag}
      >
        <GripVertical size={16} />
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`${title}的更多操作`}
            variant="ghost"
            className="plot-item-menu"
            disabled={pending}
          >
            <Ellipsis size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {edit && (
            <DropdownMenuItem onSelect={edit}>编辑场景</DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={index === 0}
            onSelect={() => move(index - 1)}
          >
            <ArrowUp size={14} />
            上移
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === total - 1}
            onSelect={() => move(index + 1)}
          >
            <ArrowDown size={14} />
            下移
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={remove}>删除</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function PlotFields({
  value,
  label,
  disabled,
  change,
}: {
  value: PlotDetails;
  label: string;
  disabled: boolean;
  change: (value: PlotDetails) => void;
}) {
  return (
    <div className="plot-fields">
      <label>
        {label}标题
        <Input
          required
          maxLength={120}
          value={value.title}
          disabled={disabled}
          onChange={(event) =>
            change({
              title: event.target.value,
              summary: value.summary,
            })
          }
        />
      </label>
      <label>
        {label === "场景" ? "场景内容" : "章节简介"}
        <Textarea
          maxLength={4000}
          rows={5}
          value={value.summary}
          disabled={disabled}
          onChange={(event) =>
            change({
              title: value.title,
              summary: event.target.value,
            })
          }
        />
      </label>
    </div>
  );
}

function EditDialog({
  kind,
  pending,
  error,
  close,
  save,
}: {
  kind: PlotItem["kind"];
  pending: boolean;
  error: string;
  close: () => void;
  save: (value: PlotDetails) => void;
}) {
  const [fields, setFields] = useState<PlotDetails>({
    title: "",
    summary: "",
  });
  const label = kind === "chapter" ? "章节" : "场景";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="plot-dialog">
        <DialogTitle>新建{label}</DialogTitle>
        <DialogDescription>
          填写{label}标题和{kind === "scene" ? "内容" : "简介"}。
        </DialogDescription>
        <form
          className="plot-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (fields.title.trim() && !pending) save(fields);
          }}
        >
          <PlotFields
            label={label}
            value={fields}
            disabled={pending}
            change={setFields}
          />
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={pending || !fields.title.trim()}>
            {pending ? "保存中…" : "保存"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
