"""Scoped plot CRUD, validated references and serial, versioned document writes."""

from datetime import UTC, datetime

from app.core.errors import NotFoundError, ValidationError, VersionConflictError
from app.modules.storyline.domain import (
    MAX_ITEMS,
    check_scene_people,
    check_summary_people,
    check_version,
)
from app.modules.storyline.models import Chapter, Scene
from app.modules.storyline.repository import PlotRepository
from app.modules.storyline.schemas import (
    ChapterList,
    ChapterView,
    SceneList,
    SceneReferenceOptions,
    SceneView,
)


class StorylineService:
    def __init__(self, stories, characters):
        self.stories, self.characters = stories, characters
        self.repo = PlotRepository()

    async def authorize(self, uow, actor, project, story, write=False):
        await self.stories.get(uow, actor, project, story)
        if write:
            await self.stories.projects.authorize_content_write(uow, actor, project)
            return await self.repo.lock(uow.session, project, story)

    async def required(self, uow, model, project, story, identity):
        row = await self.repo.get(uow.session, model, project, story, identity)
        if row is None:
            raise NotFoundError("章节或场景不存在")
        return row

    async def production_snapshot(self, uow, actor, project, story):
        """Read a consistent writing snapshot under the same lock used by writers."""
        await self.authorize(uow, actor, project, story)
        await self.repo.lock(uow.session, project, story)
        header = await self.stories.get(uow, actor, project, story)
        chapters = await self.repo.rows(uow.session, Chapter, project, story)
        scenes = await self.repo.rows(uow.session, Scene, project, story)
        return {
            "story": header.model_dump(mode="json"),
            "chapters": [
                {
                    "id": str(c.id),
                    "title": c.title,
                    "summary": c.summary,
                    "version": c.version,
                    "scenes": [
                        SceneView.model_validate(s).model_dump(
                            mode="json", exclude={"summary_references"}
                        )
                        for s in scenes
                        if s.chapter_id == c.id
                    ],
                }
                for c in chapters
            ],
        }

    async def chapters(self, uow, actor, project, story, kind="chapter"):
        await self.authorize(uow, actor, project, story)
        state = await self.repo.state(uow.session, project, story)
        rows = await self.repo.rows(uow.session, Chapter, project, story, kind=kind)
        scenes = await self.repo.rows(uow.session, Scene, project, story)
        return ChapterList(
            version=state.version if state else 1,
            items=[
                ChapterView.model_validate(row).model_copy(
                    update={"scene_count": sum(s.chapter_id == row.id for s in scenes)}
                )
                for row in rows
            ],
        )

    async def scenes(self, uow, actor, project, story, chapter):
        await self.authorize(uow, actor, project, story)
        parent = await self.required(uow, Chapter, project, story, chapter)
        return SceneList(
            version=parent.scenes_version,
            items=[
                SceneView.model_validate(row)
                for row in await self.repo.rows(
                    uow.session, Scene, project, story, chapter_id=chapter
                )
            ],
        )

    async def reference_options(self, uow, actor, project, story) -> SceneReferenceOptions:
        await self.authorize(uow, actor, project, story)
        return SceneReferenceOptions(
            locations=await self.repo.reference_values(
                uow.session, project, story, Scene.location, "location"
            ),
            times=await self.repo.reference_values(
                uow.session, project, story, Scene.time_of_day, "time"
            ),
        )

    async def detail(self, uow, actor, project, story, identity, scene=False):
        await self.authorize(uow, actor, project, story)
        row = await self.required(uow, Scene if scene else Chapter, project, story, identity)
        return (SceneView if scene else ChapterView).model_validate(row)

    async def validate_scene(self, uow, actor, project, story, payload, old=None):
        graph = await self.characters.graph(uow, actor, project, story)
        check_scene_people(payload, old, {str(c.id) for c in graph.characters})

    async def validate_chapter(self, uow, actor, project, story, payload, row, kind):
        if kind != "episode":
            if payload.source_chapter_ids or payload.summary_references:
                raise ValidationError("请在分集大纲中使用来源章节和行内引用")
            return
        if payload.summary_references:
            graph = await self.characters.graph(uow, actor, project, story)
            check_summary_people(payload, row, {str(c.id) for c in graph.characters})
        if payload.source_chapter_ids:
            chapters = await self.repo.rows(uow.session, Chapter, project, story, kind="chapter")
            allowed = {str(c.id) for c in chapters} | set(row.source_chapter_ids if row else [])
            if any(str(identity) not in allowed for identity in payload.source_chapter_ids):
                raise ValidationError("来源章节必须属于当前故事")

    @staticmethod
    def _changes(payload, row, kind) -> dict:
        """Omitted references and sources keep what is already stored."""
        values = payload.model_dump(mode="json", exclude={"expected_version"})
        if kind:
            values["kind"] = kind
            if row and "source_chapter_ids" not in payload.model_fields_set:
                values.pop("source_chapter_ids")
        if (
            row
            and "summary_references" not in payload.model_fields_set
            and row.summary == payload.summary
        ):
            values.pop("summary_references")
        values["title"] = values["title"].strip()
        if not values["title"]:
            raise ValidationError("标题不能为空")
        return values

    async def _append(self, uow, model, project, story, values, collection):
        rows = await self.repo.rows(uow.session, model, project, story, **collection)
        if len(rows) >= MAX_ITEMS:
            raise ValidationError(f"当前集合最多 {MAX_ITEMS} 项")
        row = model(
            project_id=project,
            story_id=story,
            order_index=max((r.order_index for r in rows), default=-1) + 1,
            version=1,
            **{**values, **collection},
        )
        uow.session.add(row)
        return row

    async def save(
        self,
        uow,
        actor,
        project,
        story,
        payload,
        identity=None,
        chapter=None,
        scene=False,
        commit=True,
    ):
        state = await self.authorize(uow, actor, project, story, True)
        model = Scene if scene else Chapter
        row = await self.required(uow, model, project, story, identity) if identity else None
        if row:
            check_version(row, payload.expected_version)
        kind = None
        if scene:
            parent = await self.required(
                uow, Chapter, project, story, row.chapter_id if row else chapter
            )
            await self.validate_scene(uow, actor, project, story, payload, row)
        else:
            kind = row.kind if row else payload.kind
            if row and "kind" in payload.model_fields_set and payload.kind != kind:
                raise ValidationError("已保存的章节和分集类型不可转换")
            await self.validate_chapter(uow, actor, project, story, payload, row, kind)
        values = self._changes(payload, row, kind)
        if row:
            for key, value in values.items():
                setattr(row, key, value)
            row.version += 1
            row.updated_at = datetime.now(UTC)
        else:
            collection = {"chapter_id": chapter} if scene else {"kind": kind}
            row = await self._append(uow, model, project, story, values, collection)
            if scene:
                parent.scenes_version += 1
            else:
                state.version += 1
        await uow.session.flush()
        if commit:
            await uow.commit()
        return (SceneView if scene else ChapterView).model_validate(row)

    async def delete(self, uow, actor, project, story, identity, version, scene=False):
        state = await self.authorize(uow, actor, project, story, True)
        row = await self.required(uow, Scene if scene else Chapter, project, story, identity)
        check_version(row, version)
        if scene:
            parent = await self.required(uow, Chapter, project, story, row.chapter_id)
            parent.scenes_version += 1
        else:
            state.version += 1
        await uow.session.delete(row)
        await uow.commit()

    async def reorder(self, uow, actor, project, story, payload, chapter=None):
        state = await self.authorize(uow, actor, project, story, True)
        parent = await self.required(uow, Chapter, project, story, chapter) if chapter else state
        version = parent.scenes_version if chapter else parent.version
        if payload.expected_version != version:
            raise VersionConflictError("列表已变化，请刷新后重新排序")
        rows = await self.repo.rows(
            uow.session,
            Scene if chapter else Chapter,
            project,
            story,
            **({"chapter_id": chapter} if chapter else {"kind": "chapter"}),
        )
        if len(payload.ids) != len(rows) or set(payload.ids) != {r.id for r in rows}:
            raise ValidationError("排序必须包含当前列表所有项目且不可重复")
        positions = {identity: index for index, identity in enumerate(payload.ids)}
        for row in rows:
            row.order_index = positions[row.id]
        if chapter:
            parent.scenes_version += 1
        else:
            parent.version += 1
        await uow.commit()
