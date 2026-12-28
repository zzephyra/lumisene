"""Independent visual assets; serialize mutations on the character, not its text version."""

import base64
import hashlib
import json
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import select

from app.core.errors import ApplicationError, ConflictError, NotFoundError, ValidationError
from app.core.logging import get_logger
from app.infrastructure.ai.catalog import require_assigned
from app.infrastructure.ai.text_completion import TextCompletionService
from app.infrastructure.db.session import UnitOfWork
from app.modules.characters.image_schemas import (
    CharacterImageJobView,
    CharacterImagesView,
    CharacterImageView,
)
from app.modules.characters.models import Character, CharacterImage, CharacterImageJob
from app.modules.characters.service import CharacterService
from app.modules.generation.deletion import AssetDeletionService
from app.modules.generation.inputs import GenerationInputService
from app.modules.generation.service import ImageGenerationService
from app.modules.settings.service import SettingsService
from app.modules.stories.styles import style_name

SHEET_FIELDS = (
    "character_name",
    "role",
    "appearance",
    "personality",
    "background",
    "visual_style",
)
SHEET_DEFAULTS = {
    "visual_style": "影视写实",
}
SHEET_SIZE = "2048x1152"
REFERENCE_PROMPT_MAX_LENGTH = 800  # wanx2.1-imageedit character limit.
SHEET_PROMPT = (
    "生成一张 16:9 横向角色设定图。同一角色只出现四次，按以下顺序排成一行。"
    "右侧三张全身图必须分别展示 0° 正面、90° 左侧面和 180° 背面。\n"
    "左侧约 40%：一个正面面部近景，显示头部、颈部和肩部。头顶接近画面上沿，肩部延伸至下沿，"
    "保留完整头部与清晰五官。\n"
    "右侧约 60%：紧挨近景的第一张全身图为 0° 正面。头、胸、髋、膝和脚尖正对镜头，"
    "双眼、两边肩膀和衣襟正面同时可见，左右肢体对称。禁止转头、侧身和三分之四视角。\n"
    "中间的全身图为 90° 左侧面。头到脚统一朝画面左缘，只看见一只眼和一侧肩膀。\n"
    "最右的全身图为 180° 背面。头到脚完全背对镜头，露出后脑、衣服后背和鞋跟。\n"
    "三个全身视图比例一致，完整显示头顶到鞋底，头顶和脚底分别对齐。角色自然直立，双臂垂于身侧。\n"
    "四个视图必须是同一个人。保持脸型、五官、肤色、发型、身材与表情一致，"
    "服装从内到外的款式、颜色、材质以及鞋和配饰也完全一致。\n"
    "整张图使用连续的白色至浅灰色无缝棚拍背景和统一柔光。各视图仅留窄间距，轮廓清晰且互不遮挡。"
    "画面只含设定图，无分栏线、边框、文字、标注、界面、场景布景或水印。"
)
SHEET_CHARACTER_DETAILS = (
    "以下资料用于角色设计，视角与姿势按上文执行。\n"
    "角色姓名：{character_name}\n"
    "角色定位：{role}\n"
    "外貌与服装：{appearance}\n"
    "性格与气质：{personality}\n"
    "角色背景：{background}\n"
    "视觉风格：{visual_style}"
)
SHEET_REFERENCE_IDENTITY = (
    "以输入参考图为人物身份和造型依据，按上文逐一重绘四个视图。"
    "准确复现参考图中可见的五官、发型、衣着、配饰与视觉风格。"
    "参考图中未显示的部位应与可见造型自然衔接。忽略参考图中的构图、姿势、朝向、文字和背景。"
)
logger = get_logger(__name__)


def _profile_dict(character) -> dict:
    profile = character.profile_data
    if hasattr(profile, "model_dump"):
        profile = profile.model_dump()
    return profile if isinstance(profile, dict) else {}


def _fact_text(profile: dict, group: str) -> str:
    facts = profile.get(group)
    if not isinstance(facts, dict):
        return ""
    parts = []
    for name, fact in facts.items():
        value = fact.get("value") if isinstance(fact, dict) else ""
        if isinstance(value, str) and value.strip():
            parts.append(f"{name}：{value.strip()}" if name else value.strip())
    return "；".join(parts)


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def character_sheet_source(character, story, instruction: str) -> dict[str, str]:
    profile = _profile_dict(character)
    role = " ".join(
        part
        for part in (
            _text(getattr(character, "role_type", "")),
            _text(character.title),
            _text(character.occupation),
        )
        if part
    )
    return {
        "character_name": _text(character.name),
        "role": role,
        "appearance": _fact_text(profile, "appearance"),
        "personality": _fact_text(profile, "personality"),
        "background": _fact_text(profile, "background"),
        "story": _text(getattr(story, "description", "")),
        "visual_style": style_name(getattr(story, "visual_style", None)),
        "instruction": _text(instruction),
    }


def extraction_prompt(source: dict[str, str]) -> str:
    known = "\n".join(f"{key}：{value or '无'}" for key, value in source.items())
    keys = "、".join(SHEET_FIELDS)
    return (
        "根据下列人物资料提取角色设定图字段。只输出一个 JSON 对象，不要解释。"
        f"字段为：{keys}。"
        "资料里已经明确的内容必须原样保留；能从资料合理归纳的写入对应字段；"
        "资料没有的字段输出空字符串，不要编造外貌、性格、背景或视觉风格。\n"
        f"{known}"
    )


def parse_sheet_fields(content: str) -> dict[str, str]:
    start = content.find("{")
    end = content.rfind("}")
    if start < 0 or end <= start:
        raise ValidationError("人物设定提取结果无效")
    try:
        payload = json.loads(content[start : end + 1])
    except json.JSONDecodeError as exc:
        raise ValidationError("人物设定提取结果无效") from exc
    if not isinstance(payload, dict):
        raise ValidationError("人物设定提取结果无效")
    return {key: _text(payload.get(key)) for key in SHEET_FIELDS}


def merge_sheet_fields(source: dict[str, str], extracted: dict[str, str]) -> dict[str, str]:
    merged = {}
    for key in SHEET_FIELDS:
        value = _text(source.get(key)) or _text(extracted.get(key))
        if not value and key == "visual_style":
            value = _text(source.get("story")) or SHEET_DEFAULTS["visual_style"]
        merged[key] = value or "无"
    if not merged["character_name"]:
        merged["character_name"] = "无"
    return merged


def character_image_prompt(
    character: Character,
    story,
    instruction: str,
    reference: bool,
    fields: dict[str, str] | None = None,
) -> str:
    """Fill the character sheet prompt. Missing extracted fields use defaults."""
    source = character_sheet_source(character, story, instruction)
    return _render_sheet_prompt(source, fields or {}, reference=reference)


def _render_sheet_prompt(source: dict[str, str], fields: dict[str, str], *, reference: bool) -> str:
    values = merge_sheet_fields(source, fields)
    if not reference:
        return f"{SHEET_PROMPT}\n\n{SHEET_CHARACTER_DETAILS.format(**values)}"

    prompt = f"{SHEET_PROMPT}\n\n{SHEET_REFERENCE_IDENTITY}"
    if values["appearance"] != "无":
        prompt += "\n以下外貌和服装资料仅补充参考图中看不到的细节："
        available = REFERENCE_PROMPT_MAX_LENGTH - len(prompt)
        prompt += values["appearance"][:available].strip()
    return prompt


class CharacterImagesService:
    def __init__(
        self,
        characters: CharacterService,
        generations: ImageGenerationService,
        completions: TextCompletionService | None = None,
    ):
        self.characters = characters
        self.generations = generations
        self.completions = completions or TextCompletionService(generations.settings)

    async def require(self, uow, actor, project, story, character, *, write=False):
        if write:
            await self.characters.projects.authorize_content_write(uow, actor, project)
        return await self.characters.get(uow, actor, project, story, character)

    async def rows(self, session, project, character):
        return list(
            await session.scalars(
                select(CharacterImage)
                .where(
                    CharacterImage.project_id == project, CharacterImage.character_id == character
                )
                .order_by(CharacterImage.created_at, CharacterImage.id)
            )
        )

    async def view(self, uow, actor, project, story, character):
        await self.require(uow, actor, project, story, character)
        rows = await self.rows(uow.session, project, character)
        urls = await self.characters.stories.uploads.cover_urls(
            uow.session, {r.upload_id for r in rows if r.upload_id}
        )
        images = [
            CharacterImageView(
                id=r.id,
                character_id=r.character_id,
                image_url=urls.get(r.upload_id, "")
                if r.upload_id
                else f"/api/v1/projects/{project}/assets/{r.asset_id}/content",
                source="upload" if r.upload_id else "ai_generated",
                is_primary=r.is_primary,
                created_at=r.created_at,
            )
            for r in rows
        ]
        links = list(
            await uow.session.scalars(
                select(CharacterImageJob)
                .where(
                    CharacterImageJob.project_id == project,
                    CharacterImageJob.character_id == character,
                )
                .order_by(CharacterImageJob.created_at.desc())
                .limit(20)
            )
        )
        jobs = []
        for link in links:
            jobs.append(await self._job_view(uow, project, link))
        return CharacterImagesView(images=images, jobs=jobs)

    async def _job_view(self, uow, project, link: CharacterImageJob) -> CharacterImageJobView:
        if link.error:
            return CharacterImageJobView(
                id=link.id,
                task_id=link.task_id,
                status="failed",
                error=link.error,
                collected=link.collected,
            )
        if link.task_id:
            task = await self.generations.get(uow, project_id=project, task_id=link.task_id)
            return CharacterImageJobView(
                id=link.id,
                task_id=task.id,
                status=task.status,
                error=task.error_message,
                progress=task.progress,
                collected=link.collected,
            )
        status = "queued"
        if link.completion_id:
            completion = await self.completions.get(
                uow, project_id=project, completion_id=link.completion_id
            )
            status = "running" if completion.status == "succeeded" else completion.status
        return CharacterImageJobView(
            id=link.id,
            task_id=None,
            status=status,
            collected=link.collected,
        )

    async def reference_bytes(self, uow, actor, project, story, character, image_id):
        """Resolve a chosen character image for another authorized application service."""
        await self.require(uow, actor, project, story, character)
        image = next(
            (r for r in await self.rows(uow.session, project, character) if r.id == image_id), None
        )
        if image is None:
            raise NotFoundError("人物参考图片不存在")
        if image.asset_id:
            return await self.generations.reference_image_bytes(
                uow, project_id=project, asset_id=image.asset_id
            )
        from app.infrastructure.storage.objects import QiniuObjectStorage

        media = await self.characters.stories.uploads.referenced_file(uow.session, image.upload_id)
        if media.size > self.generations.settings.image_max_size:
            raise ValidationError("参考图片过大")
        return await QiniuObjectStorage(self.generations.settings).get_object(
            object_key=media.object_key
        )

    async def add(self, uow, actor, project, story, character, upload_id):
        row = await self.require(uow, actor, project, story, character, write=True)
        await self.characters.stories.uploads.owned_image(uow.session, actor, upload_id)
        images = await self.rows(uow.session, project, character)
        if not any(image.upload_id == upload_id for image in images):
            if len(images) >= 100:
                raise ValidationError("每个人物最多保存 100 张形象图片")
            uow.session.add(
                CharacterImage(
                    project_id=project,
                    character_id=character,
                    upload_id=upload_id,
                    is_primary=not images,
                )
            )
            if not images:
                row.avatar_upload_id = upload_id
        await uow.commit()
        return await self.view(uow, actor, project, story, character)

    async def mutate(self, uow, actor, project, story, character, image_id, *, delete=False):
        row = await self.require(uow, actor, project, story, character, write=True)
        images = await self.rows(uow.session, project, character)
        target = next((image for image in images if image.id == image_id), None)
        if target is None:
            if delete:
                return await self.view(uow, actor, project, story, character)
            raise NotFoundError("人物图片不存在")
        if delete:
            await uow.session.delete(target)
            remaining = [image for image in images if image.id != target.id]
            await uow.session.flush()
            if target.is_primary:
                row.avatar_upload_id = remaining[0].upload_id if remaining else None
                if remaining:
                    remaining[0].is_primary = True
        else:
            for image in images:
                image.is_primary = False
            await uow.session.flush()
            target.is_primary = True
            row.avatar_upload_id = target.upload_id
        await uow.commit()
        return await self.view(uow, actor, project, story, character)

    async def generate(self, uow, actor, project, story, character, payload, key):
        if not key.strip() or len(key) > 120:
            raise ValidationError("无效的幂等键")
        row = await self.require(uow, actor, project, story, character, write=True)
        request_hash = hashlib.sha256(
            json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode()
        ).hexdigest()
        existing = await self._job(uow.session, character, key)
        if existing:
            if existing.request_hash != request_hash:
                raise ConflictError("幂等键已用于其他生成方式")
            return await self.view(uow, actor, project, story, character)
        pending = list(
            await uow.session.scalars(
                select(CharacterImageJob).where(
                    CharacterImageJob.character_id == character,
                    CharacterImageJob.collected.is_(False),
                )
            )
        )
        for link in pending:
            if link.task_id is None:
                raise ConflictError("人物形象正在生成，请等待当前任务完成")
            task = await self.generations.get(uow, project_id=project, task_id=link.task_id)
            if task.status in {"queued", "running"}:
                raise ConflictError("人物形象正在生成，请等待当前任务完成")
        images = await self.rows(uow.session, project, character)
        if len(images) >= 100:
            raise ValidationError("每个人物最多保存 100 张形象图片")
        story_data = await self.characters.stories.get(uow, actor, project, story)
        if payload.mode == "reference":
            inputs = GenerationInputService(self.generations.settings, self.generations.storage)
            options = await inputs.options(uow)
            if not any(o["capability"] == "image_to_image" and o["available"] for o in options):
                raise ValidationError("当前图片模型不支持参考图，请选择生成候选形象")
            if not any(image.is_primary for image in images):
                raise ValidationError("请先设置主要形象")
        profile = payload.profile or row
        source = character_sheet_source(profile, story_data, payload.instruction)
        completion = await self.completions.submit(
            uow,
            project_id=project,
            actor_id=actor,
            prompt=extraction_prompt(source),
            commit=False,
        )
        uow.session.add(
            CharacterImageJob(
                project_id=project,
                character_id=character,
                actor_id=actor,
                completion_id=completion.id,
                source_snapshot={
                    "source": source,
                    "instruction": payload.instruction,
                    "reference": payload.mode == "reference",
                    "story_id": str(story),
                },
                idempotency_key=key,
                mode=payload.mode,
                request_hash=request_hash,
            )
        )
        await uow.commit()
        return await self.view(uow, actor, project, story, character)

    async def _job(self, session, character, key):
        return await session.scalar(
            select(CharacterImageJob).where(
                CharacterImageJob.character_id == character,
                CharacterImageJob.idempotency_key == key,
            )
        )

    async def _start_image(self, session_factory, identity):
        async with session_factory() as session:
            uow = UnitOfWork(session)
            link = await session.get(CharacterImageJob, identity)
            if link is None or link.collected or link.task_id or not link.completion_id:
                return
            completion = await self.completions.get(
                uow, project_id=link.project_id, completion_id=link.completion_id
            )
            if completion.status in {"queued", "running"}:
                return
            if completion.status != "succeeded" or not completion.content:
                link.error = completion.error_message or "人物设定提取失败"
                link.collected = True
                await uow.commit()
                return
            try:
                fields = parse_sheet_fields(completion.content)
                source = link.source_snapshot.get("source")
                if not isinstance(source, dict):
                    raise ValidationError("人物设定提取结果无效")
                input_id = None
                parameters = {} if link.mode == "reference" else {"size": SHEET_SIZE}
                if link.mode == "reference":
                    images = await self.rows(session, link.project_id, link.character_id)
                    primary = next((image for image in images if image.is_primary), None)
                    if primary is None:
                        raise ValidationError("请先设置主要形象")
                    if primary.upload_id:
                        source_key = await self.characters.stories.uploads.referenced_image_key(
                            session, primary.upload_id
                        )
                    else:
                        asset = await self.generations.asset_for_download(
                            uow, project_id=link.project_id, asset_id=primary.asset_id
                        )
                        source_key = asset.object_key
                    content = await self.generations.storage.get_object(object_key=source_key)
                    input_id = uuid4()
                    await GenerationInputService(
                        self.generations.settings, self.generations.storage
                    ).save(
                        uow,
                        project_id=link.project_id,
                        actor_id=link.actor_id,
                        input_id=input_id,
                        image_base64=base64.b64encode(content).decode(),
                        mask_base64=None,
                    )
                    link = await session.get(CharacterImageJob, identity)
                    if link is None or link.collected or link.task_id:
                        return
                prompt = _render_sheet_prompt(source, fields, reference=input_id is not None)
                if self.generations.settings.environment == "development":
                    capability = "image_to_image" if input_id else "text_to_image"
                    model_name = ""
                    try:
                        model_name = (await require_assigned(session, capability)).model_name
                    except ValidationError:
                        model_name = ""
                    logger.info(
                        "character_image_prompt",
                        prompt=prompt,
                        model_name=model_name,
                        reference_images=1 if input_id else 0,
                        parameters=parameters,
                    )
                task = await self.generations.submit(
                    uow,
                    project_id=link.project_id,
                    actor_id=link.actor_id,
                    prompt=prompt,
                    parameters=parameters,
                    input_id=input_id,
                    idempotency_key=str(
                        uuid5(
                            NAMESPACE_URL,
                            f"character:{link.character_id}:{link.idempotency_key}",
                        )
                    ),
                    commit=False,
                )
                link.task_id = task.id
                await uow.commit()
            except ApplicationError as exc:
                link = await session.get(CharacterImageJob, identity)
                if link is None or link.collected:
                    return
                link.error = exc.message
                link.collected = True
                await uow.commit()

    async def _drop_replaced(self, uow, session, link: CharacterImageJob, kept: list[UUID]):
        previous = [
            image
            for image in await self.rows(session, link.project_id, link.character_id)
            if image.asset_id not in kept
        ]
        asset_ids = [image.asset_id for image in previous if image.asset_id]
        for image in previous:
            await session.delete(image)
        await session.flush()
        deletion = AssetDeletionService(SettingsService(self.generations.settings))
        for asset_id in asset_ids:
            try:
                await deletion.delete(
                    session,
                    project_id=link.project_id,
                    asset_id=asset_id,
                    actor_id=link.actor_id,
                )
            except (ConflictError, NotFoundError):
                continue

    async def collect(self, session_factory):
        """Called by the existing image worker; replay-safe even if the browser is closed."""
        async with session_factory() as session:
            ids = list(
                await session.scalars(
                    select(CharacterImageJob.id)
                    .where(CharacterImageJob.collected.is_(False))
                    .order_by(CharacterImageJob.created_at)
                    .limit(100)
                )
            )
        for identity in ids:
            await self._start_image(session_factory, identity)
        for identity in ids:
            async with session_factory() as session:
                uow = UnitOfWork(session)
                link = await session.get(CharacterImageJob, identity)
                if link is None:
                    continue
                row = await session.scalar(
                    select(Character).where(Character.id == link.character_id).with_for_update()
                )
                if row is None:
                    continue
                await session.refresh(link)
                if link.collected:
                    continue
                if link.task_id is None:
                    continue
                task = await self.generations.get(
                    uow, project_id=link.project_id, task_id=link.task_id
                )
                if task.status not in {"succeeded", "failed", "canceled"}:
                    continue
                if task.status == "succeeded":
                    try:
                        await self.characters.projects.authorize_content_write(
                            uow, link.actor_id, link.project_id
                        )
                    except ApplicationError:
                        link.error = "生成已完成，但当前用户已无权将结果添加到此人物"
                        link.collected = True
                        await uow.commit()
                        continue
                    outputs = await self.generations.output_ids(
                        uow, project_id=link.project_id, task_ids=[task.id]
                    )
                    images = await self.rows(session, link.project_id, row.id)
                    if not outputs.get(task.id):
                        link.error = "生成任务没有可用的图片结果"
                    kept: list[UUID] = []
                    for asset_id in outputs.get(task.id, []):
                        if any(image.asset_id == asset_id for image in images):
                            kept.append(asset_id)
                            continue
                        # Lock the asset against deletion while creating the reference.
                        try:
                            await self.generations.lock_asset_for_reference(
                                uow, project_id=link.project_id, asset_id=asset_id
                            )
                        except NotFoundError:
                            link.error = "生成作品已被删除，无法添加到人物形象"
                            continue
                        for image in images:
                            image.is_primary = False
                        await session.flush()
                        image = CharacterImage(
                            project_id=link.project_id,
                            character_id=row.id,
                            asset_id=asset_id,
                            is_primary=True,
                        )
                        session.add(image)
                        images.append(image)
                        kept.append(asset_id)
                        row.avatar_upload_id = None
                    if kept:
                        await self._drop_replaced(uow, session, link, kept)
                link.collected = True
                await uow.commit()
