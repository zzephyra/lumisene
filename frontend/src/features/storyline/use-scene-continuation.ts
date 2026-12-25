import { useRef, useState } from "react";
import { message, write, type Job, type SceneInput } from "./api";
import type { useSceneDraft } from "./use-scene-draft";

type DraftEditor = ReturnType<typeof useSceneDraft>;

export function useSceneContinuation({
  root,
  sceneId,
  editor,
  jobs,
  onJobSubmitted,
}: {
  root: string;
  sceneId: string;
  editor: DraftEditor;
  jobs?: Job[];
  onJobSubmitted: (job: Job) => Promise<void>;
}) {
  const liveDraft = useRef(editor.draft);
  liveDraft.current = editor.draft;
  const requestId = useRef(0);
  const inFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [requested, setRequested] = useState<{
    id: string;
    draft: SceneInput;
  }>();
  const [requestError, setRequestError] = useState("");

  const current = requested?.draft === editor.draft ? requested : undefined;
  const job = jobs?.find((item) => item.id === current?.id);
  const active = jobs?.some(
    (item) => item.status === "queued" || item.status === "running",
  );
  const pending =
    submitting ||
    (!!current &&
      (!job || job.status === "queued" || job.status === "running"));
  const summary = editor.draft.summary ?? "";
  const text =
    job?.status === "succeeded" ? job.result?.blocks?.[0]?.content.trim() : "";
  const suffix = text
    ? (summary && !summary.endsWith("\n") ? "\n" : "") + text
    : "";
  const fits = Array.from(summary + suffix).length <= 4000;

  function dismiss() {
    requestId.current++;
    setRequested(undefined);
    setRequestError("");
  }

  async function request() {
    if (inFlight.current || pending) return;
    if (active) {
      setRequestError("当前故事有 AI 任务正在运行，完成后可以再试。");
      return;
    }
    if (Array.from(summary).length >= 4000) {
      setRequestError("场景内容已达 4000 字，请先缩短再续写。");
      return;
    }
    const base = liveDraft.current;
    const id = ++requestId.current;
    inFlight.current = true;
    setSubmitting(true);
    setRequestError("");
    setRequested(undefined);
    try {
      if (
        !(await editor.flush()) ||
        id !== requestId.current ||
        base !== liveDraft.current
      )
        return;
      const next = await write<Job>(
        root + "/jobs",
        "POST",
        {
          idea: "紧接场景内容写一小段续写。",
          operation: "inline_continue",
          scene_id: sceneId,
          expected_version: editor.version.current,
        },
        crypto.randomUUID(),
      );
      await onJobSubmitted(next);
      if (id === requestId.current) setRequested({ id: next.id, draft: base });
    } catch (reason) {
      if (id === requestId.current) setRequestError(message(reason));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return {
    pending,
    busy: pending || !!active,
    suggestion: fits ? suffix : "",
    error:
      requestError ||
      (job?.status === "failed"
        ? (job.error ?? "AI 续写失败，请重试。")
        : "") ||
      (!fits ? "续写超过场景内容的 4000 字限制，请先缩短正文。" : ""),
    dismiss,
    request,
  };
}
