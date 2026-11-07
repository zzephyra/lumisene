import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  Clapperboard,
  Download,
  Pencil,
  Play,
  MoreHorizontal,
  Copy,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../../components/ui/dropdown-menu";
import { Button } from "../../components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import { VideoPlayer } from "../../components/media/video-player";
import {
  change,
  downloadVideo,
  productionState,
  message,
  read,
  removeProductions,
  root,
  active,
  statusName,
  mediaUrl,
  type Production,
} from "./api";
import { sourceChapters } from "./source-panel";
import { CreateProductionWizard } from "./create-wizard";
import { FailureDetails } from "./failure-details";
import "./production.css";
export function StoryFilms({
  projectId,
  storyId,
  onCreate,
}: {
  projectId: string;
  storyId: string;
  onCreate: () => void;
}) {
  const [failure, setFailure] = useState<Production | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [copying, setCopying] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("all"),
    [preview, setPreview] = useState<{
      production: Production;
      asset: string;
    } | null>(null),
    [resume, setResume] = useState<Production | null>(null);
  const query = useQuery({
    queryKey: ["projects", projectId, "stories", storyId, "productions"],
    queryFn: ({ signal }) =>
      read<Production[]>(root(projectId, storyId), signal),
    refetchInterval: (q) =>
      q.state.data?.some((p) => p.runs.some((r) => active(r.status)))
        ? 3000
        : false,
  });
  async function copySettings(p: Production) {
    if (copying) return;
    setCopying(true);
    setError("");
    try {
      const copied = await change(
        root(projectId, storyId) + "/" + p.id + "/copy-settings",
        "POST",
      );
      await query.refetch();
      setResume(copied);
    } catch (e) {
      setError(message(e));
    } finally {
      setCopying(false);
    }
  }
  const state = productionState;
  const visible = (query.data ?? []).filter(
    (item) => filter === "all" || state(item) === filter,
  );
  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleVisible() {
    setSelected((current) => {
      const next = new Set(current);
      const ids = visible.map((item) => item.id);
      if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  }
  async function remove(ids: string[]) {
    if (removing || !ids.length) return;
    setRemoving(true);
    setError("");
    setNotice("");
    try {
      const result = await removeProductions(projectId, storyId, ids);
      setSelected((current) => {
        const next = new Set(current);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setPending(null);
      await query.refetch();
      if (result.skipped > 0)
        setNotice(
          `已删除 ${result.deleted} 个。${result.skipped} 个正在生成，已保留。`,
        );
    } catch (e) {
      setPending(null);
      setError(message(e));
    } finally {
      setRemoving(false);
    }
  }
  async function download(asset: string, title: string) {
    if (downloading) return;
    setDownloading(true);
    setError("");
    try {
      await downloadVideo(projectId, asset, title);
    } catch (e) {
      setError(message(e));
    } finally {
      setDownloading(false);
    }
  }
  return (
    <section className="story-films">
      <header>
        <div>
          <h2>成片</h2>
          <p className="text-muted">{query.data?.length ?? 0} 个制作项目</p>
        </div>
        <div className="story-films-tools">
          {(visible.length > 0 || selecting) && (
            <div className="story-film-batch">
              <Button
                variant="ghost"
                aria-pressed={selecting}
                onClick={() => {
                  setSelecting(!selecting);
                  setSelected(new Set());
                }}
              >
                {selecting ? "取消选择" : "选择"}
              </Button>
              {selecting && (
                <>
                  <span>{`已选择 ${selected.size} 个`}</span>
                  <Button
                    variant="ghost"
                    disabled={!visible.length}
                    onClick={toggleVisible}
                  >
                    {visible.length > 0 &&
                    visible.every((item) => selected.has(item.id))
                      ? "取消全选"
                      : "全选"}
                  </Button>
                  {selected.size > 0 && (
                    <Button
                      variant="danger"
                      disabled={removing}
                      onClick={() => setPending([...selected])}
                    >
                      <Trash2 size={14} />
                      删除
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          <nav>
            {[
              ["all", "全部"],
              ["succeeded", "已完成"],
              ["running", "生成中"],
              ["failed", "失败"],
            ].map(([key, label]) => (
              <Button
                key={key}
                variant="ghost"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {label}
              </Button>
            ))}
          </nav>
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {notice && <p className="story-film-notice">{notice}</p>}
      {query.isPending ? (
        <div className="production-skeleton" />
      ) : query.isError ? (
        <Button onClick={() => void query.refetch()}>加载失败，重试</Button>
      ) : !query.data?.length ? (
        <div className="production-empty">
          <Clapperboard size={36} />
          <h2>还没有生成视频</h2>
          <p>选择故事章节，开始制作你的第一部 AI 视频。</p>
          <Button onClick={onCreate}>
            <Clapperboard size={16} />
            生成视频
          </Button>
        </div>
      ) : (
        <div className="story-films-grid">
          {!query.data.some((p) => filter === "all" || state(p) === filter) && (
            <p>当前筛选下没有制作任务。</p>
          )}
          {query.data
            .filter((p) => filter === "all" || state(p) === filter)
            .map((p) => {
              const output = p.runs.find(
                  (r) =>
                    r.kind === "export" &&
                    r.status === "succeeded" &&
                    r.output_asset_ids?.length,
                ),
                asset = output?.output_asset_ids?.[0],
                currentRun =
                  p.runs.find(
                    (r) => active(r.status) && r.kind !== "execution",
                  ) ??
                  p.runs.find((r) => active(r.status)) ??
                  p.runs.find(
                    (r) => r.kind === "execution" && r.status === "failed",
                  ) ??
                  p.runs[0],
                completed = p.runs.filter(
                  (r) => r.kind === "video" && r.status === "succeeded",
                ).length;
              return (
                <article
                  key={p.id}
                  className="story-film-card"
                  data-status={state(p)}
                  data-selected={selected.has(p.id) || undefined}
                >
                  {selecting && (
                    <label className="story-film-select">
                      <input
                        type="checkbox"
                        checked={selected.has(p.id)}
                        aria-label={`选择 ${p.title}`}
                        onChange={() => toggle(p.id)}
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    className="story-film-cover"
                    aria-label={`播放 ${p.title}`}
                    disabled={!asset}
                    onClick={() =>
                      asset && setPreview({ production: p, asset })
                    }
                  >
                    {asset ? (
                      <video
                        preload="metadata"
                        src={mediaUrl(projectId, asset)}
                        muted
                        playsInline
                      />
                    ) : (
                      <Clapperboard size={36} />
                    )}
                    {asset && (
                      <span className="story-film-play">
                        <Play size={20} fill="currentColor" />
                      </span>
                    )}
                  </button>
                  <div className="story-film-body">
                    <div className="story-film-title-row">
                      <h3 title={p.title}>{p.title}</h3>
                      <span className="story-film-status">
                        {state(p) === "draft" ? "草稿" : statusName(state(p))}
                      </span>
                    </div>
                    <p className="story-film-chapters">
                      {sourceChapters(p)
                        .map((c) => c.title)
                        .join("、")}
                    </p>
                    <div className="story-film-meta">
                      <span>{p.settings.aspect_ratio}</span>
                      <span>{p.settings.resolution}P</span>
                      <span>目标 {p.settings.target_duration} 秒</span>
                    </div>
                    <p
                      className="story-film-summary"
                      title={
                        state(p) === "failed"
                          ? (currentRun?.error ?? "生成失败")
                          : undefined
                      }
                    >
                      {state(p) === "running" ? (
                        <>
                          <span className="story-film-dot" />
                          {(
                            {
                              plan: "正在规划分镜",
                              image: "正在生成首帧",
                              video: "正在生成镜头",
                              export: "正在合成视频",
                              execution: "正在制作",
                            } as Record<string, string>
                          )[currentRun?.kind ?? ""] ?? "正在制作"}
                          {completed > 0 && ` · 已生成 ${completed} 段`}
                        </>
                      ) : state(p) === "succeeded" ? (
                        "成片已就绪 · 可播放或下载"
                      ) : state(p) === "failed" ? (
                        <button
                          type="button"
                          className="story-film-failure-link"
                          onClick={() => setFailure(p)}
                        >
                          生成失败 · 查看失败原因
                        </button>
                      ) : (p.board?.scenes ?? []).some(
                          (scene) => scene.shots?.length,
                        ) ? (
                        `已规划 ${(p.board?.scenes ?? []).reduce((sum, scene) => sum + (scene.shots?.length ?? 0), 0)} 个镜头 · 待确认生成`
                      ) : (
                        "尚未规划分镜 · 继续完善制作方案"
                      )}
                    </p>
                    <footer>
                      <time
                        dateTime={p.updated_at}
                        title={new Date(p.updated_at).toLocaleString()}
                      >
                        {new Date(p.updated_at).toLocaleDateString("zh-CN", {
                          month: "short",
                          day: "numeric",
                        })}
                      </time>
                      {asset ? (
                        <Button
                          variant="ghost"
                          onClick={() => setPreview({ production: p, asset })}
                        >
                          <Play size={14} /> 播放
                        </Button>
                      ) : (
                        <Button variant="ghost" onClick={() => setResume(p)}>
                          {state(p) === "running" ? "查看进度" : "继续制作"}
                        </Button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            aria-label={`${p.title}的更多操作`}
                          >
                            <MoreHorizontal size={18} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem asChild>
                            <Link
                              to={`/projects/${projectId}/stories/${storyId}/video-productions/${p.id}`}
                            >
                              <Pencil size={16} />
                              编辑分镜与时间线
                            </Link>
                          </DropdownMenuItem>
                          {p.runs.some((run) => run.status === "failed") && (
                            <DropdownMenuItem onSelect={() => setFailure(p)}>
                              查看失败记录
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => setResume(p)}>
                            <Clapperboard size={16} />
                            继续向导
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={copying}
                            onSelect={() => void copySettings(p)}
                          >
                            <Copy size={16} />
                            复制制作配置
                          </DropdownMenuItem>
                          {asset && (
                            <DropdownMenuItem
                              disabled={downloading}
                              onSelect={() => void download(asset, p.title)}
                            >
                              <Download size={16} />
                              {downloading ? "正在下载…" : "下载视频"}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            className="story-film-delete"
                            onSelect={() => setPending([p.id])}
                          >
                            <Trash2 size={16} />
                            删除
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </footer>
                  </div>
                </article>
              );
            })}
        </div>
      )}
      {failure && (
        <FailureDetails
          production={query.data?.find((p) => p.id === failure.id) ?? failure}
          onClose={() => setFailure(null)}
          onContinue={() => {
            setFailure(null);
            setResume(failure);
          }}
        />
      )}
      {resume && (
        <CreateProductionWizard
          projectId={projectId}
          storyId={storyId}
          storyTitle={
            resume.snapshot.story &&
            typeof resume.snapshot.story === "object" &&
            "title" in resume.snapshot.story
              ? String(resume.snapshot.story.title)
              : resume.title
          }
          initialProductionId={resume.id}
          open
          onClose={() => {
            setResume(null);
            void query.refetch();
          }}
        />
      )}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !removing) setPending(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            删除 {pending?.length ?? 0} 个制作项目？
          </AlertDialogTitle>
          <AlertDialogDescription>
            这些项目会从成片列表移除。资产库中的图片和视频会保留。正在生成的项目会跳过，不会中断当前任务。
          </AlertDialogDescription>
          <div className="story-film-confirm">
            <AlertDialogCancel disabled={removing}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              onClick={() => void remove(pending ?? [])}
            >
              {removing ? "正在删除…" : "删除"}
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={!!preview} onOpenChange={(v) => !v && setPreview(null)}>
        <DialogContent
          className="story-film-preview"
          aria-describedby={undefined}
        >
          <header className="story-film-preview-header">
            <DialogTitle>{preview?.production.title}</DialogTitle>
          </header>
          {error && <p role="alert">{error}</p>}
          {preview && (
            <VideoPlayer
              key={preview.asset}
              src={mediaUrl(projectId, preview.asset)}
              actions={
                <div className="story-film-preview-actions">
                  <Link
                    to={`/projects/${projectId}/stories/${storyId}/video-productions/${preview.production.id}`}
                  >
                    <Pencil size={16} /> 编辑视频
                  </Link>
                  <Button
                    variant="ghost"
                    disabled={downloading}
                    onClick={() =>
                      void download(preview.asset, preview.production.title)
                    }
                  >
                    <Download size={16} />{" "}
                    {downloading ? "正在下载…" : "下载视频"}
                  </Button>
                </div>
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
