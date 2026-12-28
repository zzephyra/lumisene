import { Plus, Sparkles } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Select } from "../../components/ui/select";
import type { StoryCreate } from "./api";
import {
  RATIO_OPTIONS,
  STYLE_OPTIONS,
  VISUAL_STYLES,
  type StoryRatio,
  type VisualStyle,
} from "./visual-styles";

type Props = {
  open: boolean;
  pending: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (value: StoryCreate) => void;
};

export function CreateStoryDialog({ open, pending, onClose, ...form }: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[calc(100dvh-32px)] max-w-lg flex-col overflow-hidden rounded-2xl p-0"
        showClose={false}
      >
        {/* Radix unmounts the content on close, so each opening starts fresh. */}
        <CreateStoryForm pending={pending} onClose={onClose} {...form} />
      </DialogContent>
    </Dialog>
  );
}

function CreateStoryForm({
  pending,
  error,
  onClose,
  onSubmit,
}: Omit<Props, "open">) {
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState<VisualStyle>("cinematic_realism");
  const [ratio, setRatio] = useState<StoryRatio>("9:16");
  const [localError, setLocalError] = useState("");
  const message = localError || error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const name = title.trim();
    if (!name) {
      setLocalError("请填写故事名称");
      return;
    }
    setLocalError("");
    onSubmit({ title: name, visual_style: style, aspect_ratio: ratio });
  }

  return (
    <form className="flex min-h-0 flex-col" noValidate onSubmit={submit}>
      <header className="flex shrink-0 items-center gap-4 border-b border-line px-6 py-5">
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Sparkles aria-hidden size={20} />
        </span>
        <div className="min-w-0">
          <DialogTitle className="text-lg font-semibold">新建故事</DialogTitle>
          <DialogDescription className="mt-0.5 text-sm text-muted">
            创建后直接进入故事
          </DialogDescription>
        </div>
      </header>
      <div className="min-h-0 space-y-5 overflow-y-auto px-6 py-6">
        <div>
          <label className="text-sm font-medium" htmlFor="new-story-title">
            故事名称
            <span aria-hidden className="ml-1 text-danger">
              *
            </span>
          </label>
          <Input
            id="new-story-title"
            aria-describedby={message ? "new-story-error" : undefined}
            aria-invalid={Boolean(localError)}
            aria-required
            autoComplete="off"
            className="mt-2 h-11"
            disabled={pending}
            maxLength={120}
            placeholder="例如：雨夜回声"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setLocalError("");
            }}
          />
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor="new-story-style">
            视觉风格
          </label>
          <Select
            id="new-story-style"
            className="mt-2 h-11 font-medium"
            disabled={pending}
            options={STYLE_OPTIONS}
            value={style}
            onChange={(value) => setStyle(value as VisualStyle)}
          />
          <p className="mt-2 text-xs text-muted">{VISUAL_STYLES[style].note}</p>
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor="new-story-ratio">
            画面比例
          </label>
          <Select
            id="new-story-ratio"
            className="mt-2 h-11 font-medium"
            disabled={pending}
            options={RATIO_OPTIONS}
            value={ratio}
            onChange={(value) => setRatio(value as StoryRatio)}
          />
          <p className="mt-2 text-xs text-muted">
            创建后固定，视频生成将统一使用该比例
          </p>
        </div>
        {message && (
          <p id="new-story-error" className="text-sm text-danger" role="alert">
            {message}
          </p>
        )}
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-6 py-4">
        <Button
          className="rounded-lg text-muted"
          disabled={pending}
          variant="ghost"
          onClick={onClose}
        >
          取消
        </Button>
        <Button className="rounded-lg px-5" disabled={pending} type="submit">
          <Plus aria-hidden size={16} />
          {pending ? "正在创建…" : "创建故事"}
        </Button>
      </footer>
    </form>
  );
}
