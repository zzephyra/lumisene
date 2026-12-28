"""Durable preview jobs composed with the existing text gateway and worker."""

import hashlib

from app.core.errors import ApplicationError, NotFoundError, ValidationError
from app.infrastructure.db.session import UnitOfWork
from app.modules.storyline.context import (
    EpisodeSurroundings,
    chapter_briefs,
    mentioned_first,
    scene_material,
)
from app.modules.storyline.domain import (
    ACTIVE_STATUSES,
    MAX_REPAIRS,
    check_episode_ready,
    check_episode_request,
    check_scene_request,
    check_version,
    is_stalled,
    merge_blocks,
    referenced_characters,
    validate_result,
)
from app.modules.storyline.models import Chapter, PlotJob, Scene
from app.modules.storyline.prompts import REPAIR_NOTE, build_prompt
from app.modules.storyline.reply_contract import parse_result
from app.modules.storyline.schemas import ChapterInput, PlotGenerateInput, PlotResult, SceneUpdate


class PlotAIService:
    def __init__(self, plots, completions):
        self.plots, self.completions = plots, completions
        self.repo = plots.repo

    async def jobs(self, uow, actor, project, story, episode=None) -> list[PlotJob]:
        await self.plots.authorize(uow, actor, project, story)
        return await self.repo.recent_jobs(uow.session, project, story, episode)

    async def submit(self, uow, actor, project, story, payload: PlotGenerateInput, key) -> PlotJob:
        if not key or len(key) > 120:
            raise ValidationError("需要有效的幂等键")
        await self.plots.authorize(uow, actor, project, story, True)
        digest = _request_digest(payload)
        old = await self.repo.job_by_key(uow.session, project, story, actor, key)
        if old:
            if old.request_hash != digest:
                raise ValidationError("幂等键已用于其他请求")
            return old
        if await self.repo.has_active_job(uow.session, project, story):
            raise ValidationError("当前剧本已有 AI 任务正在执行")
        context = await self._context(uow, actor, project, story, payload)
        completion = await self.completions.submit(
            uow,
            project_id=project,
            actor_id=actor,
            prompt=build_prompt(payload, context),
            commit=False,
        )
        job = PlotJob(
            project_id=project,
            story_id=story,
            actor_id=actor,
            completion_id=completion.id,
            request=payload.model_dump(mode="json"),
            request_hash=digest,
            idempotency_key=key,
            status="queued",
            applied=False,
            repairs=0,
        )
        uow.session.add(job)
        await uow.commit()
        return job

    async def _context(self, uow, actor, project, story, request) -> dict:
        header = await self.plots.stories.get(uow, actor, project, story)
        context = await self.plots.characters.storyline_context(uow, actor, project, story)
        chapters = await self.repo.rows(uow.session, Chapter, project, story)
        context["story"] = {"title": header.title, "description": header.description}
        context["chapters"] = chapter_briefs(chapters)
        if request.operation == "episode_plan":
            episode = await self._episode(uow, project, story, request)
            surroundings = EpisodeSurroundings(episode, chapters)
            scene_texts = await self.repo.scene_texts(
                uow.session, project, story, surroundings.chapter_ids
            )
            context["chapters"] = []
            context["episode"] = surroundings.material(scene_texts)
            context["characters"] = mentioned_first(context["characters"], episode)
        elif request.episode_id or request.scenes_version:
            raise ValidationError("只有分集规划可指定分集范围")
        elif request.operation != "outline":
            if not request.scene_id or not request.expected_version:
                raise ValidationError("场景辅助需要场景和版本")
            scene = await self._scene(uow, project, story, request)
            check_scene_request(request, scene.blocks)
            context["scene"] = scene_material(scene, request.block_id)
        elif request.scene_id or request.block_id:
            raise ValidationError("整篇生成不能指定局部范围")
        return context

    async def _episode(self, uow, project, story, request) -> Chapter:
        check_episode_request(request)
        episode = await self.plots.required(uow, Chapter, project, story, request.episode_id)
        check_episode_ready(episode, request)
        return episode

    async def _scene(self, uow, project, story, request) -> Scene:
        scene = await self.plots.required(uow, Scene, project, story, request.scene_id)
        check_version(scene, request.expected_version)
        return scene

    async def collect(self, factory) -> None:
        async with factory() as session:
            identities = await self.repo.active_job_ids(session)
        for identity in identities:
            async with factory() as session:
                uow = UnitOfWork(session)
                job = await self.repo.claim_job(session, identity)
                if not job or job.status not in ACTIVE_STATUSES:
                    continue
                await self._settle(uow, job)
                await uow.commit()

    async def _settle(self, uow, job) -> None:
        """Bring a job up to date with its text completion."""
        completion = await self.completions.get(
            uow, project_id=job.project_id, completion_id=job.completion_id
        )
        if completion.status in ACTIVE_STATUSES:
            if is_stalled(completion.updated_at):
                _fail(job, "任务等待超时，请检查文本 Worker 后重新生成")
            else:
                job.status = completion.status
            return
        if completion.status != "succeeded":
            _fail(job, completion.error_message or "AI 生成失败")
            return
        try:
            result = await self._read_result(uow, job, completion.content or "")
            job.result, job.status = result.model_dump(mode="json"), "succeeded"
        except ValueError:
            await self._repair(uow, job, completion.prompt)
        except ApplicationError:
            _fail(job, "生成后剧本或权限已变化，无法读取预览")

    async def _read_result(self, uow, job, content: str) -> PlotResult:
        request = PlotGenerateInput.model_validate(job.request)
        result = parse_result(content, request)
        validate_result(result, request)
        graph = await self.plots.characters.graph(uow, job.actor_id, job.project_id, job.story_id)
        if not referenced_characters(result).issubset({c.id for c in graph.characters}):
            raise ValueError("AI 引用了不存在的角色")
        return result

    async def _repair(self, uow, job, prompt: str) -> None:
        if job.repairs >= MAX_REPAIRS:
            _fail(job, "AI 返回结构无效，已修复一次，请调整要求后重试")
            return
        repaired = await self.completions.submit(
            uow,
            project_id=job.project_id,
            actor_id=job.actor_id,
            prompt=prompt + REPAIR_NOTE,
            commit=False,
        )
        job.completion_id, job.repairs, job.status = repaired.id, job.repairs + 1, "queued"

    async def apply(self, uow, actor, project, story, identity, result: PlotResult) -> PlotJob:
        await self.plots.authorize(uow, actor, project, story, True)
        job = await self._job(uow, project, story, identity)
        if job.applied:
            return job
        if job.status != "succeeded":
            raise ValidationError("任务尚未生成成功")
        request = PlotGenerateInput.model_validate(job.request)
        if request.operation == "inline_continue":
            raise ValidationError("行内续写建议由场景编辑器接受并保存")
        try:
            validate_result(result, request)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        scope = (uow, actor, project, story)
        if request.operation == "episode_plan":
            episode = await self._episode(uow, project, story, request)
            await self._add_scenes(scope, episode.id, result.chapters[0].scenes)
        elif request.operation == "outline":
            await self._add_chapters(scope, result.chapters)
        else:
            await self._edit_scene(scope, request, result.blocks)
        job.applied = True
        job.result = result.model_dump(mode="json")
        await uow.commit()
        return job

    async def _add_scenes(self, scope, chapter, scenes) -> None:
        for scene in scenes:
            await self.plots.save(*scope, scene, chapter=chapter, scene=True, commit=False)

    async def _add_chapters(self, scope, chapters) -> None:
        for chapter in chapters:
            payload = ChapterInput.model_validate(chapter.model_dump())
            saved = await self.plots.save(*scope, payload, commit=False)
            await self._add_scenes(scope, saved.id, chapter.scenes)

    async def _edit_scene(self, scope, request, replacements) -> None:
        uow, _, project, story = scope
        scene = await self._scene(uow, project, story, request)
        blocks = merge_blocks(
            scene.blocks, [b.model_dump(mode="json") for b in replacements], request
        )
        unchanged = {
            key: getattr(scene, key)
            for key in [
                "title",
                "summary",
                "summary_references",
                "status",
                "location",
                "time_of_day",
                "setting",
                "character_ids",
            ]
        }
        payload = SceneUpdate(**unchanged, blocks=blocks, expected_version=scene.version)
        await self.plots.save(*scope, payload, identity=scene.id, scene=True, commit=False)

    async def cancel(self, uow, actor, project, story, identity) -> None:
        await self.plots.authorize(uow, actor, project, story, True)
        job = await self._job(uow, project, story, identity)
        if not job.applied:
            job.status = "canceled"
        await uow.commit()

    async def _job(self, uow, project, story, identity) -> PlotJob:
        job = await self.repo.get(uow.session, PlotJob, project, story, identity)
        if not job:
            raise NotFoundError("生成任务不存在")
        return job


def _request_digest(payload: PlotGenerateInput) -> str:
    # Omits fields added later, so keys used before they existed still match.
    absent = {name for name in ("episode_id", "scenes_version") if getattr(payload, name) is None}
    return hashlib.sha256(payload.model_dump_json(exclude=absent).encode()).hexdigest()


def _fail(job, reason: str) -> None:
    job.status, job.error = "failed", reason
