"""Durable orchestration of existing video tasks, never a second provider client.

Input editing is locked while an execution is active. Advisory locking serializes
collectors even when underlying upload services commit. Stable per-shot keys make
worker restarts safe. Completed versions are adopted explicitly by this confirmed run.
"""

from datetime import UTC, datetime

import structlog
from sqlalchemy import select, text

from app.core.errors import ApplicationError, ValidationError
from app.infrastructure.db.session import UnitOfWork
from app.modules.production.continuity import preceding_continuation, require_clip_frames
from app.modules.production.media import ProductionMedia
from app.modules.production.models import ProductionRun
from app.modules.production.prompts import still_operation
from app.modules.production.readiness import readiness
from app.modules.production.schemas import Board, ExportInput, GenerateShot, SaveBoard


class ProductionExecution:
    def __init__(self, service):
        self.service = service

    async def submit(self, uow, actor, project, identity, payload, key):
        service = self.service
        row = await service.get(uow, actor, project, identity, lock=True)
        request = {"kind": "execution", **payload.model_dump(mode="json")}
        old, digest = await service.replay(uow, row, actor, key, request)
        if old:
            return await service.view(uow, actor, project, identity)
        service.version(row, payload.expected_version)
        await service.require_editable(uow, row)
        board = Board.model_validate(row.board)
        check = readiness(board)
        if not check.allowed:
            raise ValidationError(check.message)
        shots = [s for c in board.scenes for s in c.shots]
        scene_by_shot = {s.id: c for c in board.scenes for s in c.shots}
        if not shots or not all(s.confirmed for s in shots):
            raise ValidationError("请先采用并确认所有镜头")
        await service.validate(uow, actor, row, board)
        await ProductionMedia(service).validate_continuation_versions(uow, actor, row, board)
        capabilities = {c.operation: c for c in await ProductionMedia(service).capabilities(uow)}
        clip_lengths = [
            value
            for capability in capabilities.values()
            if capability.available and capability.operation == "image_to_video"
            for value in capability.parameters.get("duration", [])
            if type(value) is int
        ]
        max_clip = max(clip_lengths) if clip_lengths else None
        planned = sum(shot.duration for shot in shots)
        target = row.settings.get("target_duration")
        if isinstance(target, int) and max_clip and planned + 0.5 < target:
            needed = min(100, max(1, -(-target // max_clip)))
            raise ValidationError(
                f"当前分镜合计约 {planned:.0f} 秒，低于目标 {target} 秒。"
                f"模型单次最长 {max_clip} 秒，请重新规划，大约需要 {needed} 个镜头。"
                "也可以把目标时长改成与现有分镜一致后再生成。"
            )
        tasks = []
        for shot in shots:
            if shot.selected_video_id:
                continue
            # Identity/environment references are image-generation inputs, never video first frames.
            predecessor = preceding_continuation(board, shot, row.settings)
            needs_image = not shot.selected_image_id and predecessor is None
            image_operation = still_operation(scene_by_shot[shot.id], shot, row.settings)
            capability = capabilities["image_to_video"]
            if needs_image and not capabilities[image_operation].available:
                raise ValidationError(
                    "需要先生成当前镜头的场景首帧："
                    + (capabilities[image_operation].reason or "图片模型不可用")
                )
            if not capability.available:
                raise ValidationError(capability.reason or "视频模型不可用")
            durations = sorted(
                value for value in capability.parameters.get("duration", []) if type(value) is int
            )
            duration = (
                shot.generation_duration
                if shot.generation_duration in durations
                and shot.generation_duration >= shot.duration
                else None
            )
            if duration is None:
                duration = next((value for value in durations if value >= shot.duration), None)
            if duration is None:
                raise ValidationError("镜头计划时长超过模型能力，请增加不同事件的镜头")
            parameters = {
                name: values[0] for name, values in capability.parameters.items() if values
            }
            parameters["duration"] = duration
            # Choose only advertised provider options; final export dimensions are independent.
            ratio = row.settings.get("aspect_ratio", "9:16")
            sizes = capability.parameters.get("size", [])
            target = {"9:16": 9 / 16, "16:9": 16 / 9, "1:1": 1}[ratio]
            if sizes:
                parameters["size"] = min(
                    sizes, key=lambda v: abs(int(v.split("*")[0]) / int(v.split("*")[1]) - target)
                )
            resolutions = capability.parameters.get("resolution", [])
            preferred = row.settings.get("resolution", "1080") + "P"
            if preferred in resolutions:
                parameters["resolution"] = preferred
            tasks.append(
                {
                    "shot_id": str(shot.id),
                    "parameters": parameters,
                    "needs_image": needs_image,
                    "continuation_shot_id": str(predecessor.id) if predecessor else None,
                    "image_operation": image_operation,
                    "image_model_config_id": str(capabilities[image_operation].model_config_id)
                    if needs_image
                    else None,
                    "operation": capability.operation,
                    "model_config_id": str(capability.model_config_id),
                }
            )
        request.update(
            {
                "tasks": tasks,
                "settings": row.settings,
                "board": row.board,
                "concurrency": {
                    "image": service.images.settings.production_image_concurrency,
                    "video": service.images.settings.production_video_concurrency,
                },
            }
        )
        uow.session.add(
            ProductionRun(
                project_id=project,
                production_id=identity,
                actor_id=actor,
                kind="execution",
                request=request,
                request_hash=digest,
                idempotency_key=key,
            )
        )
        await uow.commit()
        return await service.view(uow, actor, project, identity)

    async def collect(self, factory):
        async with factory() as session:
            ids = list(
                await session.scalars(
                    select(ProductionRun.id)
                    .where(
                        ProductionRun.kind == "execution",
                        ProductionRun.status.in_(["queued", "running"]),
                    )
                    .limit(100)
                )
            )
        for identity in ids:
            # Session-level lock survives commits; release before returning pooled connection.
            async with factory.kw["bind"].connect() as connection:
                token = identity.int % (2**63 - 1)
                locked = await connection.scalar(
                    text("SELECT pg_try_advisory_lock(:token)"), {"token": token}
                )
                await connection.commit()
                if not locked:
                    continue
                try:
                    async with factory(bind=connection) as session:
                        uow = UnitOfWork(session)
                        job = await session.get(ProductionRun, identity)
                        if not job or job.status not in {"queued", "running"}:
                            continue
                        try:
                            await self.advance(uow, job)
                        except ApplicationError as error:
                            await session.rollback()
                            job = await session.get(ProductionRun, identity)
                            job.status, job.error = "failed", error.message[:300]
                            await uow.commit()
                        except Exception:
                            # Unexpected failures must not leave a run spinning forever.
                            structlog.get_logger().exception(
                                "production_execution_failed", run_id=str(identity)
                            )
                            await session.rollback()
                            job = await session.get(ProductionRun, identity)
                            if job:
                                job.status, job.error = (
                                    "failed",
                                    "制作执行异常，请在工作台检查后重试",
                                )
                                await uow.commit()
                finally:
                    await connection.execute(
                        text("SELECT pg_advisory_unlock(:token)"), {"token": token}
                    )
                    await connection.commit()

    async def advance(self, uow, job):
        service = self.service
        row = await service.get(uow, job.actor_id, job.project_id, job.production_id, lock=True)
        job.status = "running"
        runs = await service.runs(uow, row)
        board = Board.model_validate(row.board)
        shots = {str(s.id): s for c in board.scenes for s in c.shots}
        # Harvest every completed child before dispatching more work. Do not let a
        # slow first shot hide independent completions or failures later in the board.
        active = {"image": 0, "video": 0}
        indexed = {r.idempotency_key: r for r in runs}
        error = job.error
        for item in job.request["tasks"]:
            shot = shots[item["shot_id"]]
            for kind in ("image", "video"):
                key = f"{job.id}:{shot.id}:{kind}"
                run = indexed.get(key)
                if run is None:
                    continue
                state = await service.run_view(uow, job.actor_id, row, run)
                if state.status in {"queued", "running", "submitting", "cancel_requested"}:
                    active[kind] += 1
                    continue
                if state.status in {"failed", "canceled"}:
                    error = error or state.error or "镜头生成失败，请检查失败详情后重试"
                    continue
                field = "selected_image_id" if kind == "image" else "selected_video_id"
                if state.status != "succeeded" or getattr(shot, field):
                    continue
                try:
                    if not state.output_asset_ids:
                        raise ValidationError("生成任务完成但没有可用输出")
                    asset_id = state.output_asset_ids[0]
                    if kind == "image" and shot.character_image_id:
                        await service.images.require_recomposed_scene(
                            uow, project_id=row.project_id, asset_id=asset_id
                        )
                    if kind == "video":
                        asset = await service.images.asset_for_download(
                            uow, project_id=row.project_id, asset_id=asset_id
                        )
                        require_clip_frames(shot, asset.duration_ms)
                    setattr(shot, field, asset_id)
                    await service.save(
                        uow,
                        job.actor_id,
                        row.project_id,
                        row.id,
                        SaveBoard(expected_version=row.version, board=board),
                        executing=True,
                    )
                except ApplicationError as exc:
                    error = error or exc.message
        if error:
            # Already submitted work may still incur cost. Drain and checkpoint it
            # before allowing a retry; never submit descendants after a failure.
            job.error = error[:300]
            job.status = "running" if any(active.values()) else "failed"
            job.updated_at = datetime.now(UTC)
            await uow.commit()
            return

        limits = job.request.get("concurrency", {"image": 2, "video": 2})
        capabilities = None
        for item in job.request["tasks"]:
            shot = shots[item["shot_id"]]
            if shot.selected_video_id:
                continue
            predecessor_id = item.get("continuation_shot_id")
            # Old requests can lack a stored dependency. Resolve with the same policy
            # used at submission and by media generation, never infer from list order.
            if "continuation_shot_id" not in item:
                predecessor = preceding_continuation(board, shot, row.settings)
                predecessor_id = str(predecessor.id) if predecessor else None
            if predecessor_id and not shots[predecessor_id].selected_video_id:
                continue
            needs_image = item.get("needs_image") and not shot.selected_image_id
            kind = "image" if needs_image else "video"
            key = f"{job.id}:{shot.id}:{kind}"
            if key in indexed or active[kind] >= limits[kind]:
                continue
            if capabilities is None:
                capabilities = {
                    c.operation: c for c in await ProductionMedia(service).capabilities(uow)
                }
            operation = (
                item.get("image_operation", "text_to_image")
                if kind == "image"
                else item.get("operation")
            )
            model = item.get("image_model_config_id" if kind == "image" else "model_config_id")
            current = capabilities.get(operation)
            try:
                if model and (
                    not current or not current.available or str(current.model_config_id) != model
                ):
                    raise ValidationError("生成模型配置已变更，请重新确认制作方案")
                await ProductionMedia(service).generate(
                    uow,
                    job.actor_id,
                    row.project_id,
                    row.id,
                    shot.id,
                    GenerateShot(
                        expected_version=row.version,
                        kind=kind,
                        parameters={} if kind == "image" else item["parameters"],
                    ),
                    key,
                    executing=True,
                )
                active[kind] += 1
            except ApplicationError as exc:
                # Preserve the error and drain tasks already dispatched in this pass.
                job.error = exc.message[:300]
                job.status = "running" if any(active.values()) else "failed"
                await uow.commit()
                return
        if any(active.values()) or any(
            not shots[item["shot_id"]].selected_video_id for item in job.request["tasks"]
        ):
            await uow.commit()
            return
        if job.request.get("auto_export"):
            export_key = f"{job.id}:export"
            export = next(
                (r for r in await service.runs(uow, row) if r.idempotency_key == export_key), None
            )
            if export is None:
                settings = job.request["settings"]
                short = 720 if settings.get("resolution") == "720" else 1080
                long = short * 16 // 9
                ratio = settings.get("aspect_ratio", "9:16")
                width, height = (
                    (short, long)
                    if ratio == "9:16"
                    else (long, short)
                    if ratio == "16:9"
                    else (short, short)
                )
                await ProductionMedia(service).export(
                    uow,
                    job.actor_id,
                    row.project_id,
                    row.id,
                    ExportInput(expected_version=row.version, width=width, height=height),
                    export_key,
                )
                return
            state = await service.run_view(uow, job.actor_id, row, export)
            if state.status not in {"succeeded", "failed", "canceled"}:
                await uow.commit()
                return
            job.status, job.error = state.status, state.error
        else:
            job.status = "succeeded"
        job.updated_at = datetime.now(UTC)
        await uow.commit()
