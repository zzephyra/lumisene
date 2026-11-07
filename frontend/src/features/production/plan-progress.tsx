import { useEffect, useState } from "react";

// Display-only estimate. Never use this value to decide task completion.
export function estimatedPlanProgress(
  status: string,
  createdAt: string,
  now: number,
) {
  if (status === "succeeded") return 100;
  if (status !== "running") return 0;
  const started = Date.parse(createdAt);
  const elapsed = Number.isFinite(started)
    ? Math.max(0, now - started) / 1000
    : 0;
  return Math.min(90, Math.floor(10 + 80 * (1 - Math.exp(-elapsed / 90))));
}

export function PlanProgress({
  status,
  createdAt,
}: {
  status: string;
  createdAt: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (status !== "running") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status, createdAt]);
  const percent = estimatedPlanProgress(status, createdAt, now);
  return (
    <div className="production-plan-progress">
      <div className="production-plan-progress-label">
        <span>
          {status === "queued"
            ? "等待开始"
            : status === "succeeded"
              ? "规划完成"
              : "预计进度"}
        </span>
        <strong>{percent}%</strong>
      </div>
      <progress
        aria-label="分镜规划进度"
        aria-valuetext={`${percent}%${status === "running" ? "（估算）" : ""}`}
        max={100}
        value={percent}
      />
      {status === "running" && (
        <small>
          模型未提供精确进度，以上为时间估算；实际完成以后端结果为准。
        </small>
      )}
    </div>
  );
}
