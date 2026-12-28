import { useCallback, useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBeforeUnload } from "react-router";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Clapperboard,
  FileText,
  Film,
  Layers,
  List,
  LoaderCircle,
  Image,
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
import { Input } from "../../components/ui/input";
import { graph } from "../character-graph/api";
import {
  message,
  plotRoot,
  read,
  readReferenceOptions,
  write,
  type Chapter,
  type Chapters,
  type Generate,
  type Job,
  type Scene,
  type SceneInput,
  type Scenes,
} from "./api";
import { EpisodeProduction } from "../production/episode-production";
import { SceneEditor } from "./scene-editor";
import { SceneSummaryEditor } from "./scene-summary-editor";
import type { ReferenceChoice, SummaryContent } from "./scene-summary-dom";
import "./storyline.css";
import "./episode-workspace.css";

const steps = [
  { id: "script", label: "剧本创作", icon: FileText },
  { id: "assets", label: "素材准备", icon: Image },
  { id: "video", label: "分镜与视频", icon: Clapperboard },
  { id: "export", label: "合成导出", icon: Layers },
] as const;
type Step = (typeof steps)[number]["id"];
type Outline = SummaryContent & { title: string };

function outlineOf(episode: Chapter): Outline {
  return {
    title: episode.title,
    summary: episode.summary ?? "",
    summary_references: episode.summary_references ?? [],
  };
}

function episodeNumber(index: number) {
  return String(index + 1).padStart(2, "0");
}

export function EpisodeWorkspace({
  projectId,
  storyId,
  storyRoot,
}: {
  projectId: string;
  storyId: string;
  storyRoot: string;
}) {
  const client = useQueryClient();
  const root = plotRoot(projectId, storyId);
  const baseKey = ["plot", projectId, storyId];
  const episodesKey = [...baseKey, "episodes"];
  const jobsKey = [...baseKey, "jobs"];
  const [episodeId, setEpisodeId] = useState<string>();
  const [step, setStep] = useState<Step>("script");
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [assetsDirty, setAssetsDirty] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Outline>>({});
  const [activeScene, setActiveScene] = useState<Scene>();
  const [continuation, setContinuation] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editedPlan, setEditedPlan] = useState<{
    id: string;
    scenes: SceneInput[];
  }>();
  const action = useRef(false);
  const saveScene = useRef<(() => Promise<boolean>) | null>(null);
  const directoryId = useId();
  const episodes = useQuery({
    queryKey: episodesKey,
    queryFn: ({ signal }) =>
      read<Chapters>(root + "/chapters?kind=episode", signal),
  });
  const list = episodes.data?.items ?? [];
  const episode = list.find((item) => item.id === episodeId) ?? list[0];
  const number = episodeNumber(
    list.findIndex((item) => item.id === episode?.id),
  );
  const draft = episode ? drafts[episode.id] : undefined;
  const outline = draft ?? (episode ? outlineOf(episode) : undefined);
  const hasDrafts = assetsDirty || Object.keys(drafts).length > 0;
  useBeforeUnload(
    useCallback(
      (event) => {
        if (!hasDrafts) return;
        event.preventDefault();
        event.returnValue = "";
      },
      [hasDrafts],
    ),
  );
  const sceneKey = [...baseKey, episode?.id, "scenes"];
  const scenes = useQuery({
    queryKey: sceneKey,
    queryFn: ({ signal }) =>
      read<Scenes>(root + `/chapters/${episode!.id}/scenes`, signal),
    enabled: !!episode,
  });
  const people = useQuery({
    queryKey: ["character-graph", projectId, storyId],
    queryFn: ({ signal }) => graph(projectId, storyId, signal),
  });
  const details = useQuery({
    queryKey: [...baseKey, "reference-options"],
    queryFn: ({ signal }) => readReferenceOptions(root, signal),
  });
  const jobs = useQuery({
    queryKey: jobsKey,
    queryFn: ({ signal }) => read<Job[]>(root + "/jobs", signal),
    refetchInterval: (query) =>
      query.state.data?.some(
        (job) => job.status === "queued" || job.status === "running",
      )
        ? 1500
        : false,
  });
  const episodeJobsKey = [...jobsKey, episode?.id];
  const episodeJobs = useQuery({
    queryKey: episodeJobsKey,
    queryFn: ({ signal }) =>
      read<Job[]>(root + `/jobs?episode_id=${episode!.id}`, signal),
    enabled: !!episode,
    refetchInterval: (query) =>
      query.state.data?.some(
        (job) => job.status === "queued" || job.status === "running",
      )
        ? 1500
        : false,
  });
  const episodeAnalysis =
    episodeJobs.data ??
    jobs.data?.filter((job) => job.request.episode_id === episode?.id) ??
    [];
  const plan = episodeAnalysis.find(
    (job) =>
      job.request.episode_id === episode?.id &&
      !job.applied &&
      job.status !== "canceled",
  );
  const requiredProps = [
    ...new Map(
      episodeAnalysis
        .filter((item) => item.applied)
        .reverse()
        .flatMap((item) =>
          (item.result?.props ?? []).map((prop) => [prop.name, prop] as const),
        ),
    ).values(),
  ];
  const planning = plan?.status === "queued" || plan?.status === "running";
  const generatedPreview =
    plan?.status === "succeeded"
      ? (plan.result?.chapters?.[0]?.scenes ?? [])
      : [];
  const preview =
    editedPlan && editedPlan.id === plan?.id
      ? editedPlan.scenes
      : generatedPreview;
  const stalePreview =
    !!preview.length &&
    (!!draft ||
      plan?.request.expected_version !== episode?.version ||
      (scenes.data && plan?.request.scenes_version !== scenes.data.version));
  const sceneCount = scenes.data?.items.length ?? episode?.scene_count ?? 0;
  const references = outline?.summary_references ?? [];
  const codes = new Set(references.map((item) => item.character_id));
  const cast =
    people.data?.characters.filter((person) => codes.has(person.id)) ?? [];
  const referenceOptions: ReferenceChoice[] = [
    ...(details.data?.locations ?? []).map((label) => ({
      kind: "location" as const,
      label,
    })),
    ...(details.data?.times ?? []).map((label) => ({
      kind: "time" as const,
      label,
    })),
    { kind: "setting", label: "室内" },
    { kind: "setting", label: "室外" },
  ];

  async function run(operation: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (reason) {
      setError(message(reason));
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  function updateOutline(patch: Partial<Outline>) {
    if (!episode || !outline) return;
    setDrafts((current) => ({
      ...current,
      [episode.id]: { ...(current[episode.id] ?? outline), ...patch },
    }));
  }

  async function saveOutline() {
    if (!episode || !outline) throw new Error("请选择一集。");
    if (!draft) return episode;
    const saved = await write<Chapter>(
      root + "/chapters/" + episode.id,
      "PATCH",
      {
        ...outline,
        kind: "episode",
        expected_version: episode.version,
      },
    );
    client.setQueryData<Chapters>(
      episodesKey,
      (data) =>
        data && {
          ...data,
          items: data.items.map((item) =>
            item.id === saved.id
              ? { ...saved, scene_count: item.scene_count }
              : item,
          ),
        },
    );
    setDrafts((current) => {
      if (current[saved.id] !== draft) return current;
      const next = { ...current };
      delete next[saved.id];
      return next;
    });
    await client.invalidateQueries({
      queryKey: [...baseKey, "reference-options"],
    });
    return saved;
  }

  async function refreshScenes() {
    await Promise.all([
      client.invalidateQueries({ queryKey: episodesKey }),
      client.invalidateQueries({ queryKey: sceneKey }),
      client.invalidateQueries({
        queryKey: ["projects", projectId, "production-source", storyId],
      }),
    ]);
  }

  async function recordJob(job: Job) {
    await client.cancelQueries({ queryKey: jobsKey });
    client.setQueryData<Job[]>(jobsKey, (current) => [
      job,
      ...(current ?? []).filter((item) => item.id !== job.id),
    ]);
    if (job.request.episode_id) {
      client.setQueryData<Job[]>(
        [...jobsKey, job.request.episode_id],
        (current) => [
          job,
          ...(current ?? []).filter((item) => item.id !== job.id),
        ],
      );
    }
    await client.invalidateQueries({ queryKey: jobsKey });
  }

  async function selectEpisode(id: string) {
    if (saveScene.current && !(await saveScene.current())) return;
    if (assetsDirty && !window.confirm("有未保存的素材选择，确定切换分集吗？"))
      return;
    setEpisodeId(id);
    setActiveScene(undefined);
    setStep("script");
    setDirectoryOpen(false);
    setError("");
  }

  function createEpisode(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const title = newTitle.trim();
      const item = await write<Chapter>(root + "/chapters", "POST", {
        title,
        kind: "episode",
      });
      client.setQueryData<Chapters>(episodesKey, (data) => ({
        version: (data?.version ?? 1) + 1,
        items: [...(data?.items ?? []), item],
      }));
      await selectEpisode(item.id);
      setCreateOpen(false);
      await client.invalidateQueries({ queryKey: episodesKey });
    });
  }

  function startPlan() {
    void run(async () => {
      const saved = await saveOutline();
      if (!scenes.data || !saved.summary?.trim())
        throw new Error("请先写下本集大纲。");
      const request: Generate = {
        idea: "从本集大纲设计场景，检查人物动机、事件因果和转场。",
        chapter_count: 1,
        style: "",
        depth: "structure",
        operation: "episode_plan",
        episode_id: saved.id,
        expected_version: saved.version,
        scenes_version: scenes.data.version,
      };
      const job = await write<Job>(
        root + "/jobs",
        "POST",
        request,
        crypto.randomUUID(),
      );
      await recordJob(job);
    });
  }

  function addScene() {
    void run(async () => {
      if (!episode) return;
      const scene = await write<Scene>(
        root + `/chapters/${episode.id}/scenes`,
        "POST",
        { title: `场景 ${sceneCount + 1}` },
      );
      await refreshScenes();
      setActiveScene(scene);
    });
  }

  function adoptPlan() {
    if (
      !plan?.result ||
      stalePreview ||
      preview.some((scene) => !scene.title.trim())
    )
      return;
    const result = {
      ...plan.result,
      chapters: [{ ...plan.result.chapters![0], scenes: preview }],
    };
    void run(async () => {
      await recordJob(
        await write<Job>(root + `/jobs/${plan.id}/apply`, "POST", { result }),
      );
      await refreshScenes();
      setEditedPlan(undefined);
    });
  }

  function editProposedScene(index: number, patch: Partial<SceneInput>) {
    if (!plan) return;
    setEditedPlan({
      id: plan.id,
      scenes: preview.map((scene, i) =>
        i === index ? { ...scene, ...patch } : scene,
      ),
    });
  }

  function discardPlan() {
    if (!plan) return;
    void run(async () => {
      await write(root + `/jobs/${plan.id}`, "DELETE");
      await client.invalidateQueries({ queryKey: jobsKey });
    });
  }

  function goToStage(stage: Step) {
    if (stage === "script" || !draft) {
      setError("");
      setStep(stage);
    } else {
      void run(async () => {
        await saveOutline();
        setStep(stage);
      });
    }
  }

  function useOriginalText() {
    void run(async () => {
      const saved = await saveOutline();
      const summary = saved.summary ?? "";
      const references = saved.summary_references ?? [];
      const location = references.find((item) => item.kind === "location");
      const time = references.find((item) => item.kind === "time");
      const characters = Array.from(summary);
      const label = (reference: typeof location) =>
        reference
          ? characters.slice(reference.start, reference.end).join("")
          : "";
      await write(root + `/chapters/${saved.id}/scenes`, "POST", {
        title: saved.title,
        summary,
        summary_references: references,
        location: label(location).slice(0, 200),
        time_of_day: label(time).slice(0, 80),
        character_ids: [
          ...new Set(
            references.flatMap((item) =>
              item.character_id ? [item.character_id] : [],
            ),
          ),
        ],
      });
      await refreshScenes();
    });
  }

  function openNew() {
    void (async () => {
      if (saveScene.current && !(await saveScene.current())) return;
      setError("");
      setNewTitle(`第 ${list.length + 1} 集`);
      setCreateOpen(true);
    })();
  }

  return (
    <div className="episode-workspace">
      <header className="episode-page-header">
        <div>
          <h2>短剧工作台</h2>
          <p>按集完成剧本、素材、分镜和成片。</p>
        </div>
        <Link
          className="episode-text-link"
          to={`${storyRoot}/plot?view=chapters`}
          onClick={(event) => {
            if (hasDrafts && !window.confirm("有未保存的修改，确定离开吗？"))
              event.preventDefault();
          }}
        >
          <BookOpen size={16} /> 原有章节
        </Link>
      </header>

      {episodes.isError ? (
        <div className="episode-empty" role="alert">
          <h3>分集目录加载失败</h3>
          <Button variant="outline" onClick={() => void episodes.refetch()}>
            重试
          </Button>
        </div>
      ) : episodes.isPending ? (
        <div className="episode-empty" role="status">
          <LoaderCircle className="animate-spin" /> 正在加载分集
        </div>
      ) : (
        <div className="episode-layout" data-stage={step}>
          <button
            type="button"
            className="episode-directory-toggle"
            aria-controls={directoryId}
            aria-expanded={directoryOpen}
            onClick={() => setDirectoryOpen(!directoryOpen)}
          >
            <List size={18} /> 分集目录{" "}
            <span>{episode?.title ?? "暂无分集"}</span>
            <ChevronDown size={16} />
          </button>
          <aside
            id={directoryId}
            className="episode-directory"
            data-open={directoryOpen}
          >
            <header>
              <h3>分集目录</h3>
              <span>{list.length} 集</span>
            </header>
            <div className="episode-directory-items">
              {list.map((item, index) => (
                <button
                  type="button"
                  key={item.id}
                  disabled={busy}
                  aria-current={item.id === episode?.id ? "true" : undefined}
                  onClick={() => void selectEpisode(item.id)}
                >
                  <span className="episode-number">{episodeNumber(index)}</span>
                  <span className="episode-directory-label">
                    <strong>{drafts[item.id]?.title || item.title}</strong>
                    <small>{item.scene_count ?? 0} 个场景</small>
                  </span>
                </button>
              ))}
            </div>
            <Button
              className="episode-new"
              variant="outline"
              disabled={assetsDirty || busy}
              onClick={openNew}
            >
              <Plus size={16} /> 新建一集
            </Button>
          </aside>

          <main className="episode-main">
            {error && !createOpen && (
              <p className="episode-error" role="alert">
                {error}
              </p>
            )}
            {!episode || !outline ? (
              <div className="episode-empty">
                <div className="episode-empty-icon">
                  <Film size={30} strokeWidth={1.5} />
                </div>
                <h3>从第一集开始</h3>
                <p>写下本集大纲，再由 AI 拆成场景。</p>
                <Button onClick={openNew}>
                  <Plus size={16} /> 新建一集
                </Button>
              </div>
            ) : activeScene ? (
              <SceneEditor
                key={activeScene.id}
                root={root}
                projectId={projectId}
                storyId={storyId}
                scene={activeScene}
                saveRef={saveScene}
                continuationEnabled={continuation}
                onContinuationChange={setContinuation}
                onSaved={() => void refreshScenes()}
                onBack={() => setActiveScene(undefined)}
                backLabel="返回本集"
                jobs={jobs.data}
                onJobSubmitted={recordJob}
              />
            ) : (
              <>
                <div className="episode-heading">
                  <span className="episode-kicker">第 {number} 集</span>
                  <h3>{outline.title || episode.title}</h3>
                  <nav className="episode-steps" aria-label="本集制作流程">
                    {steps.map(({ id, label, icon: Icon }, index) => (
                      <button
                        type="button"
                        key={id}
                        aria-current={step === id ? "step" : undefined}
                        disabled={
                          busy ||
                          (assetsDirty && id !== "assets") ||
                          (id !== "script" &&
                            (!sceneCount || planning || !!preview.length))
                        }
                        onClick={() => goToStage(id)}
                      >
                        <span className="episode-stage-index">
                          {episodeNumber(index)}
                        </span>
                        <Icon size={17} /> {label}
                      </button>
                    ))}
                  </nav>
                </div>

                {step === "script" && (
                  <div className="episode-script-layout">
                    <section className="episode-panel episode-outline">
                      <header className="episode-section-header">
                        <div>
                          <h4>原始内容</h4>
                          <p>输入故事原文或本集大纲。</p>
                        </div>
                      </header>
                      <label className="episode-title-field">
                        <span>本集标题</span>
                        <Input
                          value={outline.title}
                          maxLength={120}
                          onChange={(event) =>
                            updateOutline({ title: event.target.value })
                          }
                        />
                      </label>
                      <SceneSummaryEditor
                        key={episode.id}
                        content={outline}
                        label="本集大纲"
                        placeholder="写下关键事件、人物的目标，以及这一集在哪里结束…"
                        people={people.data?.characters ?? []}
                        peopleStatus={people.status}
                        details={referenceOptions}
                        detailsStatus={details.status}
                        retry={(group) =>
                          void (group === "people"
                            ? people.refetch()
                            : details.refetch())
                        }
                        onChange={updateOutline}
                      />
                      <footer className="episode-panel-actions">
                        <span className="episode-save-status" role="status">
                          {draft ? (
                            "有未保存的修改"
                          ) : (
                            <>
                              <Check size={14} /> 已保存
                            </>
                          )}
                        </span>
                        <Button
                          variant="outline"
                          disabled={!draft || !outline.title.trim() || busy}
                          onClick={() =>
                            void run(async () => {
                              await saveOutline();
                            })
                          }
                        >
                          <Save size={15} /> 保存
                        </Button>
                        <Button
                          disabled={
                            busy ||
                            planning ||
                            !!preview.length ||
                            !scenes.data ||
                            !outline.title.trim() ||
                            !outline.summary.trim()
                          }
                          onClick={startPlan}
                        >
                          <Sparkles size={16} /> AI 分场{" "}
                          <ArrowRight size={15} />
                        </Button>
                      </footer>
                    </section>
                    <section className="episode-panel episode-scenes">
                      <header className="episode-section-header">
                        <div>
                          <h4>分场剧本</h4>
                          <p>检查人物动机、动作和转场，点开场景可继续编辑。</p>
                        </div>
                        <Button
                          variant="outline"
                          disabled={busy || planning}
                          onClick={addScene}
                        >
                          <Plus size={16} /> 添加场景
                        </Button>
                      </header>
                      <div className="episode-scene-scroll">
                        {scenes.isError && (
                          <p role="alert">
                            无法加载场景。{" "}
                            <Button
                              variant="ghost"
                              onClick={() => void scenes.refetch()}
                            >
                              重试
                            </Button>
                          </p>
                        )}
                        {scenes.data?.items.map((scene, index) => (
                          <button
                            className="episode-scene-row"
                            type="button"
                            key={scene.id}
                            onClick={() => setActiveScene(scene)}
                          >
                            <span className="episode-number">
                              {episodeNumber(index)}
                            </span>
                            <span>
                              <strong>{scene.title}</strong>
                              {(scene.location || scene.time_of_day) && (
                                <span className="episode-scene-meta">
                                  {[
                                    scene.setting === "interior"
                                      ? "内景"
                                      : scene.setting === "exterior"
                                        ? "外景"
                                        : "",
                                    scene.location,
                                    scene.time_of_day,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              )}
                              {scene.summary && <small>{scene.summary}</small>}
                            </span>
                            <ArrowRight size={16} />
                          </button>
                        ))}
                        {preview.length > 0 && (
                          <section className="episode-plan-preview">
                            <h4>
                              <Sparkles size={17} /> AI 分场建议
                            </h4>
                            {plan?.result?.notes &&
                              plan.result.notes.length > 0 && (
                                <ul className="episode-plan-notes">
                                  {plan.result.notes.map((note, index) => (
                                    <li key={index}>{note}</li>
                                  ))}
                                </ul>
                              )}
                            {preview.map((scene, index) => (
                              <details
                                className="episode-proposed-scene"
                                key={index}
                              >
                                <summary className="episode-scene-row">
                                  <span className="episode-number">
                                    {episodeNumber(sceneCount + index)}
                                  </span>
                                  <span>
                                    <strong>{scene.title}</strong>
                                    {(scene.location || scene.time_of_day) && (
                                      <span className="episode-scene-meta">
                                        {[scene.location, scene.time_of_day]
                                          .filter(Boolean)
                                          .join(" · ")}
                                      </span>
                                    )}
                                    {scene.summary && (
                                      <small>{scene.summary}</small>
                                    )}
                                  </span>
                                  <ChevronDown size={16} />
                                </summary>
                                <div className="episode-proposed-fields">
                                  <label>
                                    场景标题{" "}
                                    <Input
                                      value={scene.title}
                                      maxLength={120}
                                      onChange={(event) =>
                                        editProposedScene(index, {
                                          title: event.target.value,
                                        })
                                      }
                                    />
                                  </label>
                                  <label>
                                    场景内容{" "}
                                    <textarea
                                      value={scene.summary ?? ""}
                                      rows={12}
                                      maxLength={4000}
                                      onChange={(event) =>
                                        editProposedScene(index, {
                                          summary: event.target.value,
                                          summary_references: [],
                                        })
                                      }
                                    />
                                  </label>
                                </div>
                              </details>
                            ))}
                          </section>
                        )}
                        {!sceneCount && !planning && !preview.length && (
                          <p className="episode-scene-empty">
                            还没有场景。让 AI 分场，或手动添加第一个场景。
                          </p>
                        )}
                      </div>
                      {planning && (
                        <p className="episode-progress" role="status">
                          <LoaderCircle size={17} className="animate-spin" /> AI
                          正在分析本集大纲…
                        </p>
                      )}
                      {plan?.status === "failed" && (
                        <p className="episode-error" role="alert">
                          {plan.error ?? "分场失败，请重试。"}
                        </p>
                      )}
                      {preview.length > 0 && (
                        <>
                          {stalePreview && (
                            <p role="status">
                              本集大纲或场景已变化，请舍弃这份建议后重新分析。
                            </p>
                          )}
                          <div className="episode-panel-actions">
                            <Button
                              variant="ghost"
                              disabled={busy}
                              onClick={discardPlan}
                            >
                              舍弃建议
                            </Button>
                            <Button
                              disabled={
                                busy ||
                                !!stalePreview ||
                                preview.some((scene) => !scene.title.trim())
                              }
                              onClick={adoptPlan}
                            >
                              <Check size={16} /> 采用分场
                            </Button>
                          </div>
                        </>
                      )}
                      {!preview.length && !planning && (
                        <footer className="episode-panel-actions">
                          {!sceneCount && (
                            <Button
                              variant="outline"
                              disabled={
                                busy ||
                                !scenes.data ||
                                !outline.summary.trim() ||
                                !outline.title.trim()
                              }
                              onClick={useOriginalText}
                            >
                              使用原文
                            </Button>
                          )}
                          <Button
                            disabled={!sceneCount || busy}
                            onClick={() => goToStage("assets")}
                          >
                            素材准备 <ArrowRight size={16} />
                          </Button>
                        </footer>
                      )}
                    </section>
                  </div>
                )}

                {step !== "script" && (
                  <EpisodeProduction
                    key={episode.id}
                    stage={step}
                    projectId={projectId}
                    storyId={storyId}
                    episodeId={episode.id}
                    title={episode.title}
                    sceneCount={sceneCount}
                    characterIds={cast.map((person) => person.id)}
                    requiredProps={requiredProps}
                    onAssetChanges={setAssetsDirty}
                    onStage={goToStage}
                  />
                )}
              </>
            )}
          </main>
        </div>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!busy) setCreateOpen(open);
        }}
      >
        <DialogContent>
          <DialogTitle>新建一集</DialogTitle>
          <DialogDescription>
            给这一集起个名字，之后可随时调整。
          </DialogDescription>
          <form className="episode-create-form" onSubmit={createEpisode}>
            <label>
              本集标题{" "}
              <Input
                autoFocus
                value={newTitle}
                maxLength={120}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </label>
            {error && (
              <p role="alert" className="episode-error">
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy || !newTitle.trim()}>
              <Plus size={16} /> 创建
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
