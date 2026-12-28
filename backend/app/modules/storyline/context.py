"""Shapes stored plot documents into the bounded material a prompt may see."""

from uuid import UUID

from app.modules.storyline.domain import find_block


def chapter_briefs(chapters) -> list[dict]:
    return [{"title": c.title, "summary": c.summary[:200]} for c in chapters[-10:]]


def scene_material(scene, block_id: UUID | None) -> dict:
    index = find_block(scene.blocks, block_id)
    return {
        "title": scene.title,
        "summary": scene.summary,
        "characters": scene.character_ids,
        "blocks": scene.blocks[-20:],
        "selected": None if index is None else scene.blocks[index],
    }


def mentioned_first(characters: list[dict], episode) -> list[dict]:
    mentioned = {
        ref["character_id"] for ref in episode.summary_references if ref["kind"] == "character"
    }
    return sorted(characters, key=lambda character: str(character["id"]) not in mentioned)


class EpisodeSurroundings:
    """The chapters and episodes that give one episode its continuity."""

    def __init__(self, episode, chapters) -> None:
        episodes = [c for c in chapters if c.kind == "episode"]
        before = [c for c in episodes if c.order_index < episode.order_index]
        after = [c for c in episodes if c.order_index > episode.order_index]
        self.episode = episode
        self.number = 1 + len(before)
        self.sources = [c for c in chapters if str(c.id) in episode.source_chapter_ids]
        self.previous = max(before, key=lambda c: c.order_index, default=None)
        self.following = min(after, key=lambda c: c.order_index, default=None)

    @property
    def chapter_ids(self) -> set[UUID]:
        related = [self.episode, *self.sources, *([self.previous] if self.previous else [])]
        return {chapter.id for chapter in related}

    def material(self, scene_texts) -> dict:
        episode, previous, following = self.episode, self.previous, self.following
        briefs: dict[UUID, list[str]] = {identity: [] for identity in self.chapter_ids}
        for identity, title, summary in scene_texts:
            briefs[identity].append(f"{title}：{summary}"[:180])
        return {
            "number": self.number,
            "title": episode.title,
            "outline": episode.summary,
            "references": [
                {
                    "kind": ref["kind"],
                    "label": episode.summary[ref["start"] : ref["end"]][:100],
                    "character_id": ref["character_id"],
                }
                for ref in episode.summary_references[:30]
            ],
            "source_chapters": [
                {"title": c.title, "summary": (c.summary or "；".join(briefs[c.id]))[:240]}
                for c in self.sources
            ],
            "previous_episode": (
                {
                    "title": previous.title,
                    "ending": "；".join(briefs[previous.id][-2:]) or previous.summary[-360:],
                }
                if previous
                else None
            ),
            "next_episode": (
                {"title": following.title, "outline": following.summary[:500]}
                if following
                else None
            ),
            "existing_scenes": briefs[episode.id],
        }
