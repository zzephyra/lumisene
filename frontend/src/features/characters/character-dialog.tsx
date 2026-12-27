import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog";
import { isApiError } from "../../lib/api";
import { CharacterImages } from "../character-graph/character-images";
import { useCharacterImages } from "../character-graph/use-character-images";
import { detail, save, type Character, type Profile } from "./api";

const sections: [keyof Omit<Profile, "schema_version">, string][] = [
  ["appearance", "外貌特征"],
  ["personality", "人物性格"],
  ["background", "人物背景"],
];

export function CharacterDialog({
  projectId,
  storyId,
  characterId,
  onClose,
}: {
  projectId: string;
  storyId: string;
  characterId: string | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const images = useCharacterImages(projectId, storyId, characterId);
  const detailKey = [
    "projects",
    projectId,
    "stories",
    storyId,
    "character-detail",
    "character",
    characterId,
  ] as const;
  const query = useQuery({
    queryKey: detailKey,
    enabled: !!characterId,
    queryFn: ({ signal }) =>
      detail(
        projectId,
        storyId,
        { kind: "character", id: characterId! },
        signal,
      ),
  });
  const [draft, setDraft] = useState<Character | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setDraft(null);
    setDirty(false);
    setMessage("");
  }, [characterId]);

  useEffect(() => {
    if (query.data && "name" in query.data && !dirty) setDraft(query.data);
  }, [query.data, dirty]);

  function close() {
    if (pending) return;
    if (dirty && !window.confirm("有未保存的修改，放弃修改并关闭？")) return;
    onClose();
  }

  async function submit() {
    if (!draft || pending) return;
    setPending(true);
    setMessage("");
    try {
      const { id, project_id, version, avatar_url, avatar_upload_id, ...body } =
        draft;
      const saved = await save(
        projectId,
        storyId,
        "character",
        { ...body, expected_version: version },
        id,
      );
      queryClient.setQueryData(detailKey, saved);
      void queryClient.invalidateQueries({
        queryKey: ["projects", projectId, "stories", storyId, "character-graph"],
      });
      onClose();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "保存失败");
      if (isApiError(reason) && reason.code === "version_conflict") {
        await query.refetch();
      }
    } finally {
      setPending(false);
    }
  }

  const character = draft?.id === characterId ? draft : null;

  return (
    <Dialog
      open={!!characterId}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="story-character-dialog flex h-[min(90dvh,860px)] max-w-[min(1080px,calc(100%-32px))] flex-col p-0">
        <header className="story-character-dialog-header">
          <div>
            <p>角色资产</p>
            <DialogTitle>{character?.name ?? "人物详情"}</DialogTitle>
            <DialogDescription className="sr-only">
              查看并编辑当前故事中的人物档案与形象。
            </DialogDescription>
          </div>
          {character?.role_type.trim() && (
            <span>{character.role_type.trim()}</span>
          )}
        </header>
        {query.isPending && (
          <p className="story-character-dialog-status" role="status">
            正在加载详情…
          </p>
        )}
        {query.isError && (
          <p className="story-character-dialog-status" role="alert">
            人物详情加载失败{" "}
            <button type="button" onClick={() => void query.refetch()}>
              重试
            </button>
          </p>
        )}
        {character && (
          <div className="story-character-dialog-body inspector-scroll">
            <section className="story-character-dialog-preview">
              <h3>视觉预览</h3>
              <CharacterImages
                controller={images}
                character={character}
                actionsInPreview
              />
              <dl>
                <div>
                  <dt>类型</dt>
                  <dd>角色形象</dd>
                </div>
                <div>
                  <dt>定位</dt>
                  <dd>{character.role_type.trim() || "未标注定位"}</dd>
                </div>
              </dl>
            </section>
            <section className="story-character-dialog-edit">
              <h3>编辑信息</h3>
              <div className="story-character-dialog-fields">
                {(
                  [
                    ["name", "姓名"],
                    ["title", "Title"],
                    ["role_type", "角色定位"],
                    ["gender", "性别"],
                    ["age", "年龄"],
                    ["occupation", "职业"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      disabled={pending}
                      required={key === "name"}
                      maxLength={
                        key === "title" || key === "occupation" ? 160 : 120
                      }
                      value={character[key] ?? ""}
                      onChange={(event) => {
                        setDraft({ ...character, [key]: event.target.value });
                        setDirty(true);
                        setMessage("未保存");
                      }}
                    />
                  </label>
                ))}
                <label>
                  别名（逗号分隔）
                  <input
                    disabled={pending}
                    value={character.aliases?.join("，") ?? ""}
                    onChange={(event) => {
                      setDraft({
                        ...character,
                        aliases: event.target.value
                          .split(/[，,]/)
                          .filter(Boolean),
                      });
                      setDirty(true);
                      setMessage("未保存");
                    }}
                  />
                </label>
              </div>
              {sections.map(([key, label]) => {
                const facts = Object.entries(character.profile_data?.[key] ?? {});
                if (!facts.length) return null;
                return (
                  <section key={key}>
                    <h4>{label}</h4>
                    {facts.map(([field, fact]) => (
                      <label key={field}>
                        <span
                          className={
                            field === "核心性格" || field === "概述"
                              ? "sr-only"
                              : undefined
                          }
                        >
                          {field}
                        </span>
                        <textarea
                          disabled={pending}
                          value={fact.value ?? ""}
                          onChange={(event) => {
                            setDraft({
                              ...character,
                              profile_data: {
                                ...character.profile_data,
                                schema_version: 1,
                                [key]: {
                                  ...character.profile_data?.[key],
                                  [field]: {
                                    ...fact,
                                    value: event.target.value,
                                  },
                                },
                              },
                            });
                            setDirty(true);
                            setMessage("未保存");
                          }}
                        />
                      </label>
                    ))}
                  </section>
                );
              })}
            </section>
          </div>
        )}
        <footer className="story-character-dialog-footer">
          <p role="status">{message}</p>
          <Button
            variant="outline"
            disabled={!dirty || pending}
            onClick={() => {
              setDraft(
                query.data && "name" in query.data ? query.data : null,
              );
              setDirty(false);
              setMessage("");
            }}
          >
            取消编辑
          </Button>
          <Button disabled={!character || pending} onClick={() => void submit()}>
            保存
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
