import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  ImagePlus,
  Sparkles,
  Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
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
import type { Character } from "./api";
import type { CharacterImagesController } from "./use-character-images";
import "./character-images.css";

export function CharacterImages({
  controller: c,
  character,
  actionsInPreview = false,
}: {
  controller: CharacterImagesController;
  character: Character;
  actionsInPreview?: boolean;
}) {
  const images = c.query.data?.images ?? [];
  const [preview, setPreview] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const gesture = useRef({ start: 0, scroll: 0, down: false, moved: false });
  const touchStart = useRef(0);
  const currentIndex = images.findIndex((image) => image.id === preview);
  const current = images[currentIndex];
  function step(delta: number) {
    if (images.length)
      setPreview(
        images[(currentIndex + delta + images.length) % images.length].id,
      );
  }
  function generate() {
    setConfirmOpen(true);
  }
  const latestJob = c.query.data?.jobs[0];
  return (
    <section className="character-images">
      <div className="character-images-heading">
        <h3>人物形象</h3>
        <span>{images.length ? `${images.length} 张` : ""}</span>
      </div>
      <input
        ref={file}
        className="sr-only"
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        aria-label="上传人物形象"
        onChange={(event) => {
          c.upload(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      {c.query.isPending && <p role="status">正在加载形象…</p>}
      {c.query.isError && (
        <p role="alert">
          形象加载失败{" "}
          <button onClick={() => void c.query.refetch()}>重试</button>
        </p>
      )}
      <div className="character-images-stage">
      {!c.query.isPending && !c.query.isError && !images.length && !c.running && (
        <div className="character-images-empty">
          <ImagePlus size={28} aria-hidden />
          <strong>还没有人物形象</strong>
          <p>根据人物描述生成角色形象，或拖入参考照片</p>
          <Button disabled={c.running || c.pending} onClick={generate}>
            <Sparkles size={16} />
            AI 生成人物形象
          </Button>
          <Button variant="ghost" onClick={() => file.current?.click()}>
            上传照片
          </Button>
        </div>
      )}
      {!!images.length && (
          <div
            ref={list}
            className="character-images-carousel"
            aria-label="人物形象图片列表"
            onPointerDown={(event) => {
              if (
                event.pointerType !== "mouse" ||
                event.button !== 0 ||
                (event.target as HTMLElement).closest("[data-image-menu]")
              )
                return;
              gesture.current = {
                start: event.clientX,
                scroll: event.currentTarget.scrollLeft,
                down: true,
                moved: false,
              };
            }}
            onPointerMove={(event) => {
              const g = gesture.current;
              if (!g.down) return;
              const dx = event.clientX - g.start;
              if (Math.abs(dx) > 6) {
                g.moved = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.scrollLeft = g.scroll - dx;
              }
            }}
            onPointerUp={() => {
              gesture.current.down = false;
            }}
            onPointerCancel={() => {
              gesture.current.down = false;
            }}
            onPointerLeave={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
                gesture.current.down = false;
              }
            }}
            onLostPointerCapture={() => {
              gesture.current.down = false;
            }}
            onClickCapture={(event) => {
              if (gesture.current.moved) {
                event.stopPropagation();
                event.preventDefault();
                gesture.current.moved = false;
              }
            }}
          >
            {images.map((image) => (
              <article className="character-image-card" key={image.id}>
                <button
                  className="character-image-open"
                  aria-label={`查看${image.is_primary ? "主要形象" : "参考形象"}`}
                  onClick={() => setPreview(image.id)}
                >
                  <img
                    draggable={false}
                    src={image.image_url}
                    alt="人物形象"
                    loading="lazy"
                  />
                </button>
                {image.is_primary && (
                  <span className="character-primary-badge">主图</span>
                )}
                {!actionsInPreview && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        data-image-menu
                        className="character-image-menu"
                        aria-label="图片操作"
                      >
                        <Ellipsis size={18} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setPreview(image.id)}>
                        放大查看
                      </DropdownMenuItem>
                      {!image.is_primary && (
                        <DropdownMenuItem
                          disabled={c.pending}
                          onSelect={() =>
                            void c.mutate(`${image.id}/primary`, "PUT")
                          }
                        >
                          设为主要形象
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        disabled={c.pending}
                        onSelect={() => setDeleting(image.id)}
                      >
                        删除图片
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </article>
            ))}
          </div>
      )}
      {c.running && (
        <div className="character-generating" role="status">
          <Sparkles size={18} />
          正在生成人物形象…
        </div>
      )}
      </div>
      {!!images.length && (
          <div className="character-images-buttons">
            <Button variant="outline" onClick={() => file.current?.click()}>
              <Upload size={15} />
              添加图片
            </Button>
            <Button
              variant="ghost"
              disabled={c.running || c.pending}
              onClick={generate}
            >
              <Sparkles size={15} />
              AI 生成
            </Button>
          </div>
      )}
      {!!c.transfers.length && (
        <div className="character-upload-list" aria-live="polite">
          {c.transfers.map((item) => (
            <div key={item.id} className="character-upload-item">
              {item.preview && <img src={item.preview} alt="上传预览" />}
              <span>
                {item.file.name}
                <small>
                  {item.status === "uploading"
                    ? "上传中…"
                    : item.status === "succeeded"
                      ? "已上传并保存"
                      : item.error}
                </small>
              </span>
              {item.status === "failed" && item.preview && (
                <button onClick={() => void c.retry(item)}>重试</button>
              )}
            </div>
          ))}
        </div>
      )}
      {latestJob?.status === "failed" && !c.running && (
        <p role="alert">
          {latestJob.error || "生成失败"}
          <button onClick={generate}>重新生成</button>
        </p>
      )}
      {c.error && !(actionsInPreview && current) && (
        <p role="alert" className="text-sm text-danger">
          {c.error}
        </p>
      )}
      <Dialog
        open={!!current}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        <DialogContent
          className="character-image-lightbox"
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              step(-1);
            }
            if (event.key === "ArrowRight") {
              event.preventDefault();
              step(1);
            }
          }}
        >
          <DialogTitle>人物形象预览</DialogTitle>
          <DialogDescription>
            {currentIndex + 1} / {images.length}
          </DialogDescription>
          {current && (
            <img
              src={current.image_url}
              alt="人物形象完整预览"
              onTouchStart={(event) => {
                touchStart.current = event.touches[0].clientX;
              }}
              onTouchEnd={(event) => {
                const dx = event.changedTouches[0].clientX - touchStart.current;
                if (Math.abs(dx) > 50) step(dx > 0 ? -1 : 1);
              }}
            />
          )}
          <div className="character-images-buttons flex-wrap">
            <Button
              variant="ghost"
              aria-label="上一张"
              disabled={images.length < 2}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              aria-label="下一张"
              disabled={images.length < 2}
              onClick={() => step(1)}
            >
              <ChevronRight />
            </Button>
            {actionsInPreview && current && (
              <>
                {!current.is_primary && (
                  <Button
                    variant="outline"
                    disabled={c.pending}
                    onClick={() => void c.mutate(`${current.id}/primary`, "PUT")}
                  >
                    设为主要形象
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={c.pending}
                  onClick={() => setDeleting(current.id)}
                >
                  删除图片
                </Button>
              </>
            )}
          </div>
          {actionsInPreview && c.error && (
            <p role="alert" className="text-center text-sm text-danger">
              {c.error}
            </p>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <DialogContent>
          <DialogTitle>删除人物图片？</DialogTitle>
          <DialogDescription>
            从此人物的形象集合移除。删除主图后会自动选择另一张；不会删除其他地方使用的原文件。
          </DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              disabled={c.pending}
              onClick={async () => {
                if (deleting) await c.mutate(deleting, "DELETE");
                setDeleting(null);
              }}
            >
              确认删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogTitle>生成人物形象</AlertDialogTitle>
          <AlertDialogDescription>
            生成完成后，新图片会替换当前人物形象，原有图片将被删除。
          </AlertDialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button
              disabled={c.pending || c.running}
              onClick={() => {
                setConfirmOpen(false);
                void c.generate("candidate", "", character);
              }}
            >
              确认生成
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
