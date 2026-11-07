import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../../components/ui/dialog";
import type { Production } from "./api";

const stages: Record<string, string> = {
  plan: "分镜规划",
  image: "场景首帧",
  video: "镜头视频",
  execution: "制作流程",
  export: "成片导出",
};

export function FailureDetails({
  production,
  onClose,
  onContinue,
}: {
  production: Production;
  onClose: () => void;
  onContinue: () => void;
}) {
  const failures = production.runs
    .filter((run) => run.status === "failed")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const shots =
    production.board?.scenes?.flatMap((scene) => scene.shots ?? []) ?? [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="production-failure-details">
        <header>
          <DialogTitle>失败详情</DialogTitle>
          <DialogDescription>{production.title}</DialogDescription>
        </header>
        <div className="production-failure-list">
          {failures.map((run) => {
            const index = shots.findIndex((shot) => shot.id === run.shot_id);
            return (
              <article key={run.id}>
                <div className="production-failure-meta">
                  <strong>
                    {stages[run.kind] ?? "制作任务"}
                    {index >= 0 ? ` · 镜头 ${index + 1}` : ""}
                  </strong>
                  <time dateTime={run.created_at}>
                    {new Date(run.created_at).toLocaleString("zh-CN", {
                      hour12: false,
                    })}
                  </time>
                </div>
                <p>
                  {run.error?.trim() ||
                    "未返回具体错误，请检查素材和模型配置后重试。"}
                </p>
              </article>
            );
          })}
          {!failures.length && <p>暂无失败记录。</p>}
        </div>
        <footer>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button onClick={onContinue}>继续制作</Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
