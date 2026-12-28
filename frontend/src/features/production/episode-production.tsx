import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Clapperboard,
  Download,
  Film,
  Image,
  Layers,
  Save,
  Users,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { VideoPlayer } from "../../components/media/video-player";
import { Thumbnail } from "../video-editor/thumbnail-strip";
import {
  active,
  change,
  downloadVideo,
  mediaUrl,
  message,
  read,
  resolveSettings,
  root,
  statusName,
  type Impact,
  type Production,
  type Settings,
  type Source,
} from "./api";
import { sourceChapters } from "./source-panel";
import { WizardReferences } from "./wizard-references";
import { ProductionWorkbench } from "./workbench";

export type EpisodeProductionStage = "assets" | "video" | "export";

export function EpisodeProduction({
  stage,
  projectId,
  storyId,
  episodeId,
  title,
  sceneCount,
  characterIds,
  requiredProps,
  onAssetChanges,
  onStage,
}: {
  stage: EpisodeProductionStage;
  projectId: string;
  storyId: string;
  episodeId: string;
  title: string;
  sceneCount: number;
  characterIds: string[];
  requiredProps: { name: string; usage: string }[];
  onAssetChanges: (dirty: boolean) => void;
  onStage: (stage: EpisodeProductionStage) => void;
}) {
  const client = useQueryClient();
  const base = root(projectId, storyId);
  const listKey = ["projects", projectId, "stories", storyId, "productions"];
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => read<Production[]>(base, signal),
  });
  const latest = list.data?.find((item) => {
    const chapters = sourceChapters(item);
    return chapters.length === 1 && chapters[0].id === episodeId;
  });
  const path = latest ? base + "/" + latest.id : null;
  const productionKey = ["projects", projectId, "productions", latest?.id];
  const detail = useQuery({
    queryKey: productionKey,
    queryFn: ({ signal }) => read<Production>(path!, signal),
    enabled: !!path,
    initialData: latest,
    refetchOnMount: "always",
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) => active(run.status)) ? 2000 : false,
  });
  const production = detail.data;
  const source = useQuery({
    queryKey: [
      "projects",
      projectId,
      "production-source",
      storyId,
      "with-assets",
    ],
    queryFn: ({ signal }) =>
      read<Source>(
        root(projectId) + "/source/" + storyId + "?suggest_assets=true",
        signal,
      ),
    enabled: stage === "assets",
    refetchOnMount: "always",
  });
  const [draft, setDraft] = useState<{ version?: number; value: Settings }>();
  const dirty = !!draft;
  useEffect(() => {
    onAssetChanges(dirty);
    return () => onAssetChanges(false);
  }, [dirty, onAssetChanges]);
  const [filter, setFilter] = useState<"all" | "cast" | "scene">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const settings = draft?.value ?? resolveSettings(production?.settings);
  const running = production?.runs.some((item) => active(item.status));
  const [preview, setPreview] = useState<string>();
  const exportIntent = useRef<{ version: number; key: string } | undefined>(
    undefined,
  );
  const exportRuns =
    production?.runs.filter((run) => run.kind === "export") ?? [];
  const finished = exportRuns.filter(
    (run) => run.status === "succeeded" && run.output_asset_ids?.length,
  );
  const shots =
    production?.board.scenes?.flatMap((scene) => scene.shots ?? []) ?? [];
  const usable = shots.filter(
    (shot) => shot.confirmed && shot.selected_video_id,
  );
  const selections = [{ chapter_id: episodeId, scene_ids: null }];

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(message(reason));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function cache(result: Production) {
    client.setQueryData(
      ["projects", projectId, "productions", result.id],
      result,
    );
    client.setQueryData<Production[]>(listKey, (current) => [
      result,
      ...(current ?? []).filter((item) => item.id !== result.id),
    ]);
  }

  function saveAssets(next?: EpisodeProductionStage) {
    void run(async () => {
      if (!sceneCount || !list.isSuccess) return;
      if (draft && draft.version !== production?.version)
        throw new Error("制作设置已更新，请返回并重新选择本集素材。");
      let current = production;
      const value = { ...settings, wizard_step: 4 };
      if (!current) {
        current = await change(base, "POST", {
          story_id: storyId,
          title,
          selections,
          settings: value,
        });
      } else if (draft) {
        const currentPath = base + "/" + current.id;
        const impact = await read<Impact>(currentPath + "/source-impact");
        if (impact.has_changes) {
          current = await change(currentPath + "/sync-source", "POST", {
            expected_version: current.version,
            fingerprint: impact.fingerprint,
            selections,
          });
          cache(current);
          const syncedVersion = current.version;
          setDraft(
            (previous) => previous && { ...previous, version: syncedVersion },
          );
        }
        const sourceIds = new Set(
          (
            source.data?.chapters.find((chapter) => chapter.id === episodeId)
              ?.scenes ?? []
          ).map((scene) => scene.id),
        );
        current = await change(currentPath + "/settings", "PUT", {
          expected_version: current.version,
          settings: {
            ...value,
            scene_references: sourceIds.size
              ? Object.fromEntries(
                  Object.entries(value.scene_references ?? {}).filter(([id]) =>
                    sourceIds.has(id),
                  ),
                )
              : value.scene_references,
          },
        });
      }
      cache(current);
      setDraft(undefined);
      if (next) onStage(next);
    });
  }

  function exportFilm() {
    if (!production || !path) return;
    void run(async () => {
      const short = production.settings.resolution === "720" ? 720 : 1080;
      const long = Math.round((short * 16) / 9);
      const ratio = production.settings.aspect_ratio;
      if (exportIntent.current?.version !== production.version)
        exportIntent.current = {
          version: production.version,
          key: crypto.randomUUID(),
        };
      const result = await change(
        path + "/exports",
        "POST",
        {
          expected_version: production.version,
          width: ratio === "16:9" ? long : short,
          height: ratio === "9:16" ? long : short,
        },
        exportIntent.current.key,
      );
      cache(result);
      exportIntent.current = undefined;
    });
  }

  if (list.isError || detail.isError)
    return (
      <div className="episode-panel" role="alert">
        <p>本集制作记录加载失败。</p>
        <Button
          variant="outline"
          onClick={() =>
            void (list.isError ? list.refetch() : detail.refetch())
          }
        >
          重试
        </Button>
      </div>
    );
  if (list.isPending)
    return (
      <div className="episode-panel" role="status">
        正在读取本集制作记录…
      </div>
    );

  return (
    <div className="episode-production-stage">
      {error && (
        <p className="episode-error" role="alert">
          {error}
        </p>
      )}
      {stage === "assets" && (
        <section className="episode-panel episode-asset-panel">
          <header className="episode-section-header">
            <div>
              <h4>本集素材</h4>
              <p>
                AI
                从分场剧本识别人物、地点和道具。系统自动匹配已有素材，可直接继续。
              </p>
            </div>
            <div
              className="episode-asset-filter"
              role="group"
              aria-label="素材类型"
            >
              {(
                [
                  ["all", "全部", Layers],
                  ["cast", "人物", Users],
                  ["scene", "场景与道具参考", Image],
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  <Icon size={15} /> {label}
                </button>
              ))}
            </div>
          </header>
          {filter !== "cast" && requiredProps.length > 0 && (
            <section className="episode-prop-checklist">
              <h4>关键道具</h4>
              <ul>
                {requiredProps.map((item) => (
                  <li key={item.name}>
                    <strong>{item.name}</strong>
                    {item.usage && <span>{item.usage}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {source.data ? (
            <WizardReferences
              projectId={projectId}
              storyId={storyId}
              source={source.data}
              selections={selections}
              value={settings}
              section={filter}
              extraCharacterIds={characterIds}
              onResourcesChanged={() => void source.refetch()}
              onChange={(value) =>
                setDraft((current) => ({
                  version: current?.version ?? production?.version,
                  value,
                }))
              }
            />
          ) : source.isError ? (
            <Button variant="outline" onClick={() => void source.refetch()}>
              素材加载失败，重试
            </Button>
          ) : (
            <p role="status">正在加载本集素材…</p>
          )}
          <footer className="episode-panel-actions">
            {draft && (
              <span className="episode-save-status">素材选择未保存</span>
            )}
            {draft && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setDraft(undefined)}
              >
                撤销选择
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy || running || !draft || !source.data}
              onClick={() => saveAssets()}
            >
              <Save size={16} /> 保存素材
            </Button>
            <Button
              disabled={
                busy || (!!draft && running) || !source.data || !sceneCount
              }
              onClick={() => saveAssets("video")}
            >
              分镜与视频 <ArrowRight size={16} />
            </Button>
          </footer>
        </section>
      )}
      {stage === "video" &&
        (production ? (
          <ProductionWorkbench
            key={production.id}
            projectId={projectId}
            storyId={storyId}
            productionId={production.id}
            embedded
            onExportStage={() => onStage("export")}
          />
        ) : (
          <section className="episode-panel episode-stage-start">
            <Clapperboard size={25} />
            <h4>开始制作分镜</h4>
            <p>
              {sceneCount
                ? `为本集 ${sceneCount} 个场景建立制作记录。`
                : "请先在剧本中添加或采用场景。"}
            </p>
            <Button disabled={!sceneCount || busy} onClick={() => saveAssets()}>
              打开分镜工作台 <ArrowRight size={16} />
            </Button>
          </section>
        ))}
      {stage === "export" && (
        <section className="episode-panel episode-export">
          <header className="episode-section-header">
            <div>
              <h4>合成与导出</h4>
              <p>
                {usable.length} / {shots.length} 个镜头已就绪
              </p>
            </div>
            <Button
              disabled={
                !shots.length ||
                usable.length !== shots.length ||
                running ||
                busy
              }
              onClick={exportFilm}
            >
              <Film size={16} /> 合成本集
            </Button>
          </header>
          {!!shots.length && (
            <ol className="episode-export-strip" aria-label="本集合成顺序">
              {shots.map((shot, index) => (
                <li key={shot.id ?? index}>
                  <div>
                    {shot.selected_video_id ? (
                      <Thumbnail
                        url={mediaUrl(projectId, shot.selected_video_id)}
                        frame={0}
                      />
                    ) : (
                      <Film size={22} aria-hidden="true" />
                    )}
                  </div>
                  <strong>镜头 {String(index + 1).padStart(2, "0")}</strong>
                  <small>
                    {shot.duration}s ·{" "}
                    {shot.confirmed && shot.selected_video_id
                      ? "已就绪"
                      : "待确认或生成"}
                  </small>
                </li>
              ))}
            </ol>
          )}
          {exportRuns
            .filter((item) => item.status !== "succeeded")
            .slice(0, 1)
            .map((item) => (
              <p role="status" key={item.id}>
                合成{statusName(item.status)}
                {item.error ? ` · ${message(new Error(item.error))}` : ""}
              </p>
            ))}
          <h4 className="episode-export-heading">本集成片</h4>
          {finished.length ? (
            <>
              <VideoPlayer
                key={preview ?? finished[0].output_asset_ids![0]}
                src={mediaUrl(
                  projectId,
                  preview ?? finished[0].output_asset_ids![0],
                )}
              />
              <ul className="episode-export-versions">
                {finished.map((item) => {
                  const asset = item.output_asset_ids![0];
                  return (
                    <li key={item.id}>
                      <Button variant="ghost" onClick={() => setPreview(asset)}>
                        {new Date(item.created_at).toLocaleString()} · MP4
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void run(() => downloadVideo(projectId, asset, title))
                        }
                      >
                        <Download size={15} /> 下载
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p>全部镜头就绪后，按上方顺序生成成片。</p>
          )}
          <footer className="episode-panel-actions">
            <Button variant="outline" onClick={() => onStage("video")}>
              返回分镜与视频
            </Button>
          </footer>
        </section>
      )}
    </div>
  );
}
