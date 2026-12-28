import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { graph } from "../character-graph/api";
import { listResources, libraryOptions } from "../story-assets/api";
import { AssetUploadDialog } from "../story-assets/upload-dialog";
import { Button } from "../../components/ui/button";
import {
  read,
  type CharacterImages,
  type Settings,
  type Source,
  type Selection,
} from "./api";
function CharacterReference({
  projectId,
  storyId,
  id,
  name,
  value,
  onChange,
  compact,
}: {
  projectId: string;
  storyId: string;
  id: string;
  name: string;
  value: string | null | undefined;
  onChange: (id: string | null | undefined) => void;
  compact?: boolean;
}) {
  const query = useQuery({
    queryKey: [
      "projects",
      projectId,
      "stories",
      storyId,
      "character-images",
      id,
    ],
    queryFn: ({ signal }) =>
      read<CharacterImages>(
        `/api/v1/projects/${projectId}/stories/${storyId}/characters/${id}/images`,
        signal,
      ),
  });
  const current = query.data?.images.find(
    (image) => value === image.id || (value === undefined && image.is_primary),
  );
  const options = (
    <>
      {!!query.data?.images.length && (
        <div className="production-reference-grid">
          {query.data.images.map((image) => (
            <button
              key={image.id}
              aria-label={`选择${name}的形象`}
              aria-pressed={
                value === image.id || (value === undefined && image.is_primary)
              }
              onClick={() => onChange(image.id)}
            >
              <img src={image.image_url} alt={name} />
              {image.is_primary && <small>主形象</small>}
            </button>
          ))}
        </div>
      )}
      {query.isError && (
        <Button onClick={() => void query.refetch()}>图片加载失败，重试</Button>
      )}
      {query.isSuccess && !query.data.images.length && (
        <p>还没有生成人物形象。</p>
      )}
      <Button
        variant="ghost"
        onClick={() => onChange(null)}
        aria-pressed={value === null}
      >
        仅使用人物描述
      </Button>
      {compact && value !== undefined && (
        <Button variant="ghost" onClick={() => onChange(undefined)}>
          使用默认主形象
        </Button>
      )}
      <Link
        target="_blank"
        rel="noreferrer"
        to={`/projects/${projectId}/stories/${storyId}/relations?character=${id}`}
      >
        管理或生成人物形象 ↗
      </Link>
    </>
  );
  return (
    <article className="production-reference-person">
      <h3>{name}</h3>
      {compact ? (
        <>
          {query.isSuccess && (
            <div className="production-auto-reference">
              {current && <img src={current.image_url} alt="" loading="lazy" />}
              <span>
                {current
                  ? value === undefined
                    ? "自动采用主形象"
                    : "已选形象"
                  : "使用人物描述"}
              </span>
            </div>
          )}
          {query.isPending && <p role="status">正在确认主形象…</p>}
          <details className="production-reference-details">
            <summary>调整人物形象</summary>
            {options}
          </details>
        </>
      ) : (
        options
      )}
    </article>
  );
}
export function WizardReferences({
  projectId,
  storyId,
  source,
  selections,
  value,
  onChange,
  section,
  extraCharacterIds = [],
  onResourcesChanged,
}: {
  projectId: string;
  storyId: string;
  source: Source;
  selections: Selection[];
  value: Settings;
  onChange: (s: Settings) => void;
  section?: "all" | "cast" | "scene";
  extraCharacterIds?: string[];
  onResourcesChanged?: () => void;
}) {
  const [upload, setUpload] = useState(false);
  const people = useQuery({
    queryKey: ["projects", projectId, "stories", storyId, "graph"],
    queryFn: ({ signal }) => graph(projectId, storyId, signal),
  });
  const assets = useQuery({
    queryKey: [
      "projects",
      projectId,
      "stories",
      storyId,
      "resources",
      "wizard",
    ],
    queryFn: ({ signal }) =>
      listResources(projectId, storyId, { category: "all", limit: 60 }, signal),
  });
  const options = useQuery({
    queryKey: ["projects", projectId, "stories", storyId, "resource-options"],
    queryFn: ({ signal }) => libraryOptions(projectId, storyId, signal),
  });
  const scenes = source.chapters.flatMap((c) => {
    const sel = selections.find((s) => s.chapter_id === c.id);
    return sel
      ? c.scenes
          .filter((s) => sel.scene_ids == null || sel.scene_ids.includes(s.id))
          .map((s) => ({ ...s, chapter: c.title }))
      : [];
  });
  const ids = new Set([
    ...extraCharacterIds,
    ...scenes.flatMap((s) => s.character_ids ?? []),
  ]);
  const images = (assets.data?.items ?? []).filter(
    (item) => item.kind === "image",
  );
  return (
    <div className="production-wizard-references">
      {!section && (
        <>
          <h2>确认人物与场景</h2>
          <p className="text-muted">
            基于选中章节关联的人物
            ID。当前视频模型每次使用一张参考图；人物与环境都有参考时优先人物，环境以文字参与描述。
          </p>
        </>
      )}
      {section !== "scene" && (
        <section className="production-reference-section">
          {section && <h3>人物形象</h3>}
          {section && people.isPending && (
            <p role="status">正在加载出场人物…</p>
          )}
          {people.isError && <p role="alert">人物加载失败，请刷新重试。</p>}
          {people.data?.characters
            .filter((p) => ids.has(p.id))
            .map((p) => (
              <CharacterReference
                key={p.id}
                projectId={projectId}
                storyId={storyId}
                id={p.id}
                name={p.name}
                compact={!!section}
                value={
                  value.character_consistency === "text" && section
                    ? null
                    : value.character_references?.[p.id]
                }
                onChange={(id) => {
                  const references = { ...value.character_references };
                  if (id === undefined) delete references[p.id];
                  else references[p.id] = id;
                  onChange({ ...value, character_references: references });
                }}
              />
            ))}
          {!ids.size && (
            <p>选中剧情尚未关联人物，可直接继续或在剧情编辑器中补充。</p>
          )}
        </section>
      )}
      {section !== "cast" && (
        <section className="production-reference-section">
          <h3>{section ? "场景与道具参考" : "场景环境参考"}</h3>
          <Button variant="outline" onClick={() => setUpload(true)}>
            {section ? "上传参考图片" : "上传环境图片到故事资源"}
          </Button>
          {assets.isError && (
            <Button variant="ghost" onClick={() => void assets.refetch()}>
              参考图加载失败，重试
            </Button>
          )}
          {scenes.map((scene) => {
            const overrides = value.scene_references?.[scene.id];
            const suggestion = section ? scene.suggested_reference : null;
            const refs =
              overrides ??
              (suggestion
                ? [{ source: suggestion.source, id: suggestion.id }]
                : []);
            const first = refs[0];
            const match =
              first &&
              (images.find(
                (image) =>
                  image.source === first.source && image.id === first.id,
              ) ??
                (suggestion?.id === first.id &&
                suggestion.source === first.source
                  ? suggestion
                  : undefined));
            const changeReferences = (next?: typeof refs) => {
              const references = { ...value.scene_references };
              if (next) references[scene.id] = next;
              else delete references[scene.id];
              onChange({ ...value, scene_references: references });
            };
            const choices = images.length > 0 && (
              <fieldset>
                <legend>环境参考（最多 8 张，首张用于单图模型）</legend>
                <div className="production-reference-grid">
                  {images.map((a) => {
                    const index = refs.findIndex(
                      (r) => r.source === a.source && r.id === a.id,
                    );
                    return (
                      <button
                        key={`${a.source}:${a.id}`}
                        type="button"
                        aria-label={a.name}
                        aria-pressed={index >= 0}
                        disabled={index < 0 && refs.length >= 8}
                        onClick={() =>
                          changeReferences(
                            index >= 0
                              ? refs.filter((_, i) => i !== index)
                              : [...refs, { source: a.source, id: a.id }],
                          )
                        }
                      >
                        <img
                          src={a.thumbnail_url ?? a.preview_url}
                          alt={a.name}
                          loading="lazy"
                        />
                        <small>
                          {index >= 0 ? `${index + 1} · ` : ""}
                          {a.name}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            );
            return (
              <article className="production-reference-person" key={scene.id}>
                <h3>
                  {scene.title} · {scene.chapter}
                </h3>
                {section ? (
                  <>
                    <div className="production-auto-reference">
                      {match?.thumbnail_url && (
                        <img src={match.thumbnail_url} alt="" loading="lazy" />
                      )}
                      <span>
                        {first
                          ? `${overrides ? "已选" : "自动匹配"} · ${match?.name ?? "场景图片"}`
                          : "使用剧本中的场景描述"}
                      </span>
                    </div>
                    {(images.length > 0 || first || overrides) && (
                      <details className="production-reference-details">
                        <summary>调整场景参考</summary>
                        {choices}
                        <Button
                          variant="ghost"
                          onClick={() => changeReferences([])}
                        >
                          仅使用场景描述
                        </Button>
                        {overrides && (
                          <Button
                            variant="ghost"
                            onClick={() => changeReferences()}
                          >
                            恢复自动匹配
                          </Button>
                        )}
                      </details>
                    )}
                  </>
                ) : (
                  <>
                    <p>{scene.summary}</p>
                    {choices}
                  </>
                )}
              </article>
            );
          })}
          <AssetUploadDialog
            open={upload}
            projectId={projectId}
            storyId={storyId}
            options={options.data}
            session={0}
            initialFiles={EMPTY_FILES}
            onClose={() => {
              setUpload(false);
              void assets.refetch();
              onResourcesChanged?.();
            }}
          />
        </section>
      )}
    </div>
  );
}
const EMPTY_FILES: File[] = [];
