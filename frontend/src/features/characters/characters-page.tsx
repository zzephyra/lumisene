import { Upload, User } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { Button } from "../../components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { useCharacterImages } from "../character-graph/use-character-images";
import { detail, graph, type Character, type Graph } from "./api";
import { CharacterDialog } from "./character-dialog";
import "./characters-page.css";

type CharacterCard = Graph["characters"][number];

const roleOrder = ["主角", "配角"];

export function groupCharacters(characters: CharacterCard[]) {
  const groups = new Map<string, CharacterCard[]>();
  for (const character of characters) {
    const role = character.role_type.trim() || "未标注定位";
    const list = groups.get(role) ?? [];
    list.push(character);
    groups.set(role, list);
  }
  return [...groups.entries()].sort(([left], [right]) => {
    if (left === "未标注定位") return 1;
    if (right === "未标注定位") return -1;
    const leftRank = roleOrder.indexOf(left);
    const rightRank = roleOrder.indexOf(right);
    if (leftRank !== -1 || rightRank !== -1) {
      return (leftRank === -1 ? roleOrder.length : leftRank) -
        (rightRank === -1 ? roleOrder.length : rightRank);
    }
    return left.localeCompare(right, "zh-CN");
  });
}

export function CharactersPage({
  projectId,
  storyId,
}: {
  projectId: string;
  storyId: string;
}) {
  const query = useQuery({
    queryKey: ["projects", projectId, "stories", storyId, "character-graph"],
    queryFn: ({ signal }) => graph(projectId, storyId, signal),
  });
  const groups = groupCharacters(query.data?.characters ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <div className="story-characters">
      <div className="story-characters-toolbar">
        <Link to={`/projects/${projectId}/stories/${storyId}/relations`}>
          人物关系
        </Link>
      </div>
      {query.isPending && <p role="status">正在加载人物…</p>}
      {query.isError && (
        <div role="alert">
          <p>人物加载失败</p>
          <Button variant="outline" onClick={() => void query.refetch()}>
            重试
          </Button>
        </div>
      )}
      {query.isSuccess && groups.length === 0 && (
        <div className="story-characters-empty">
          <h2>还没有人物</h2>
          <p>在人物关系中添加人物后，会按角色定位显示在这里。</p>
          <Link to={`/projects/${projectId}/stories/${storyId}/relations`}>
            打开人物关系
          </Link>
        </div>
      )}
      {groups.map(([role, characters]) => (
        <section key={role} aria-labelledby={`role-${role}`}>
          <h2 id={`role-${role}`}>
            {role}
            <span>{characters.length}</span>
          </h2>
          <div className="story-character-grid">
            {characters.map((character) => (
              <CharacterCard
                character={character}
                key={character.id}
                projectId={projectId}
                storyId={storyId}
                onOpen={() => setSelectedId(character.id)}
              />
            ))}
          </div>
        </section>
      ))}
      <CharacterDialog
        projectId={projectId}
        storyId={storyId}
        characterId={selectedId}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}

function CharacterCard({
  character,
  projectId,
  storyId,
  onOpen,
}: {
  character: CharacterCard;
  projectId: string;
  storyId: string;
  onOpen: () => void;
}) {
  const images = useCharacterImages(projectId, storyId, character.id);
  const file = useRef<HTMLInputElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [person, setPerson] = useState<Character | null>(null);
  const [loadingPerson, setLoadingPerson] = useState(false);
  const [actionError, setActionError] = useState("");
  const facts = [character.age, character.occupation, character.title]
    .map((item) => item.trim())
    .filter(Boolean)
    .join(" · ");
  const portrait = character.avatar_url;
  const badge = images.running
    ? "形象生成中"
    : portrait
      ? ""
      : "形象待生成";

  async function loadPerson() {
    const value = await detail(projectId, storyId, {
      kind: "character",
      id: character.id,
    });
    if (!("name" in value) || !("role_type" in value))
      throw new Error("无效的人物详情");
    return value;
  }

  async function startGenerate() {
    if (images.pending || images.running || loadingPerson) return;
    setActionError("");
    setLoadingPerson(true);
    try {
      const next = await loadPerson();
      setPerson(next);
      setConfirmOpen(true);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "生成失败");
    } finally {
      setLoadingPerson(false);
    }
  }

  return (
    <article className="story-character-card">
      <button
        type="button"
        className="story-character-portrait"
        aria-label={`查看 ${character.name}`}
        onClick={onOpen}
      >
        {portrait ? (
          <img alt="" src={portrait} />
        ) : (
          <User size={28} aria-hidden="true" />
        )}
        {badge && <span className="story-character-badge">{badge}</span>}
      </button>
      <div className="story-character-body">
        <div className="story-character-heading">
          <button type="button" onClick={onOpen}>
            <strong>{character.name}</strong>
          </button>
          {character.role_type.trim() && (
            <span>{character.role_type.trim()}</span>
          )}
        </div>
        {(facts || character.summary) && (
          <div className="story-character-facts">
            {facts && <span title={facts}>{facts}</span>}
            {character.summary && (
              <span title={character.summary}>{character.summary}</span>
            )}
          </div>
        )}
        <div className="story-character-actions">
          <Button
            variant="outline"
            disabled={images.pending || images.running || loadingPerson}
            onClick={() => void startGenerate()}
          >
            生成
          </Button>
          <Button variant="outline" onClick={() => file.current?.click()}>
            <Upload size={14} aria-hidden="true" />
            上传
          </Button>
        </div>
        {(actionError || images.error) && (
          <p role="alert">{actionError || images.error}</p>
        )}
      </div>
      <input
        ref={file}
        className="sr-only"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label={`上传 ${character.name} 的形象`}
        onChange={(event) => {
          images.upload(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogTitle>生成 {character.name} 的形象</AlertDialogTitle>
          <AlertDialogDescription>
            生成完成后，新图片会替换当前人物形象，原有图片将被删除。
          </AlertDialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button
              disabled={!person || images.pending || images.running}
              onClick={() => {
                if (!person) return;
                setConfirmOpen(false);
                void images.generate("candidate", "", person);
              }}
            >
              确认生成
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
