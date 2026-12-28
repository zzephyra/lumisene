import { useEffect, type RefObject } from "react";
import { ArrowLeft, Save, Sparkles } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "../../components/ui/button";
import { graph } from "../character-graph/api";
import { useSceneDraft } from "./use-scene-draft";
import { useSceneContinuation } from "./use-scene-continuation";
import {
  readReferenceOptions,
  type Job,
  type Scene,
  type SceneReference,
} from "./api";
import type { ReferenceChoice, ReferencePerson } from "./scene-summary-dom";
import { SceneSummaryEditor } from "./scene-summary-editor";

const noPeople: ReferencePerson[] = [];
const noReferences: SceneReference[] = [];

export function SceneEditor({
  root,
  projectId,
  storyId,
  scene,
  continuationEnabled,
  onContinuationChange,
  onBack,
  onSaved,
  jobs,
  onJobSubmitted,
  saveRef,
  backLabel = "返回章节",
}: {
  saveRef: RefObject<(() => Promise<boolean>) | null>;
  root: string;
  projectId: string;
  storyId: string;
  scene: Scene;
  continuationEnabled: boolean;
  onContinuationChange: (enabled: boolean) => void;
  onBack: () => void;
  onSaved: () => void;
  jobs?: Job[];
  onJobSubmitted: (job: Job) => Promise<void>;
  backLabel?: string;
}) {
  const editor = useSceneDraft(root, scene, onSaved);
  useEffect(() => {
    saveRef.current = editor.flush;
    return () => {
      saveRef.current = null;
    };
  }, [saveRef, editor.flush]);
  const { draft, change } = editor;
  const continuation = useSceneContinuation({
    root,
    sceneId: scene.id,
    editor,
    jobs,
    onJobSubmitted,
  });
  const characters = useQuery({
    queryKey: ["character-graph", projectId, storyId],
    queryFn: ({ signal }) => graph(projectId, storyId, signal),
    refetchOnWindowFocus: true,
  });
  const referenceOptions = useQuery({
    queryKey: ["plot", projectId, storyId, "reference-options"],
    queryFn: ({ signal }) => readReferenceOptions(root, signal),
  });
  const people = characters.data?.characters ?? noPeople;
  const locations = new Set([
    draft.location,
    ...(referenceOptions.data?.locations ?? []),
  ]);
  const times = new Set([
    draft.time_of_day,
    ...(referenceOptions.data?.times ?? []),
  ]);
  const summaryCharacters = Array.from(draft.summary ?? "");
  for (const reference of draft.summary_references ?? []) {
    const label = summaryCharacters
      .slice(reference.start, reference.end)
      .join("")
      .trim();
    if (reference.kind === "location") locations.add(label);
    if (reference.kind === "time") times.add(label);
  }
  const details: ReferenceChoice[] = [
    ...Array.from(locations).flatMap((label) =>
      label ? [{ kind: "location" as const, label }] : [],
    ),
    ...Array.from(times).flatMap((label) =>
      label ? [{ kind: "time" as const, label }] : [],
    ),
    { kind: "setting", label: "室内" },
    { kind: "setting", label: "室外" },
  ];

  return (
    <div className="plot-editor">
      <header className="plot-editor-toolbar">
        <Button
          variant="ghost"
          onClick={() =>
            void editor.flush().then((ok) => {
              if (ok) onBack();
            })
          }
        >
          <ArrowLeft size={16} />
          {backLabel}
        </Button>
        <div className="plot-actions">
          <span className="plot-save-status" role="status">
            {
              {
                saved: "已保存",
                dirty: "等待保存",
                saving: "正在保存…",
                error: "保存失败",
              }[editor.state]
            }
          </span>
        </div>
        <div className="plot-editor-save-actions">
          <label className="plot-continue-switch">
            <Sparkles size={15} aria-hidden="true" />
            <span>AI 续写</span>
            <input
              type="checkbox"
              role="switch"
              className="sr-only"
              checked={continuationEnabled}
              onChange={(event) => {
                const enabled = event.target.checked;
                onContinuationChange(enabled);
                if (!enabled) continuation.dismiss();
              }}
            />
            <span className="plot-switch-track" aria-hidden="true" />
          </label>
          <Button variant="outline" onClick={() => void editor.flush()}>
            <Save size={16} />
            保存
          </Button>
        </div>
      </header>
      {editor.error && (
        <div role="alert" className="plot-error">
          {editor.error}
          。修改已保留，请重试。版本冲突时请先复制正文备份再重新载入。
        </div>
      )}
      <input
        className="plot-title-input"
        aria-label="场景标题"
        value={draft.title}
        onChange={(e) => change({ ...draft, title: e.target.value })}
      />
      <SceneSummaryEditor
        content={{
          summary: draft.summary ?? "",
          summary_references: draft.summary_references ?? noReferences,
        }}
        people={people}
        details={details}
        peopleStatus={characters.status}
        detailsStatus={referenceOptions.status}
        continuation={continuationEnabled ? continuation : undefined}
        retry={(group) =>
          void (group === "people"
            ? characters.refetch()
            : referenceOptions.refetch())
        }
        onChange={(content) => change({ ...draft, ...content })}
      />
    </div>
  );
}
