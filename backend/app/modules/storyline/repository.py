from uuid import UUID

from sqlalchemy import column, func, select, text, true
from sqlalchemy.dialects.postgresql import JSONB, insert

from app.modules.storyline.domain import ACTIVE_STATUSES
from app.modules.storyline.models import Chapter, PlotJob, PlotState, Scene


class PlotRepository:
    async def lock(self, session, project: UUID, story: UUID):
        # Transaction-scoped lock also covers initial state creation and append/reorder races.
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": f"plot:{project}:{story}"},
        )
        await session.execute(
            insert(PlotState)
            .values(project_id=project, story_id=story, version=1)
            .on_conflict_do_nothing()
        )
        return await session.scalar(
            select(PlotState)
            .where(PlotState.project_id == project, PlotState.story_id == story)
            .with_for_update()
        )

    async def rows(self, session, model, project, story, **filters):
        statement = select(model).where(model.project_id == project, model.story_id == story)
        for key, value in filters.items():
            statement = statement.where(getattr(model, key) == value)
        return list(await session.scalars(statement.order_by(model.order_index, model.id)))

    async def reference_values(self, session, project: UUID, story: UUID, field, kind: str):
        def inline(model):
            # Summary offsets are zero-based Unicode characters. PostgreSQL substr is one-based.
            refs = (
                func.jsonb_array_elements(model.summary_references)
                .table_valued(column("item", JSONB))
                .render_derived(name="reference")
            )
            start = refs.c.item["start"].as_integer()
            length = refs.c.item["end"].as_integer() - start
            return (
                select(func.btrim(func.substr(model.summary, start + 1, length)).label("label"))
                .select_from(model)
                .join(refs, true())
                .where(
                    model.project_id == project,
                    model.story_id == story,
                    refs.c.item["kind"].as_string() == kind,
                )
            )

        existing = select(func.btrim(field).label("label")).where(
            Scene.project_id == project, Scene.story_id == story
        )
        values = existing.union(inline(Scene), inline(Chapter)).subquery()
        statement = select(values.c.label).where(values.c.label != "").order_by(values.c.label)
        return list(await session.scalars(statement.limit(300)))

    async def get(self, session, model, project, story, identity):
        return await session.scalar(
            select(model).where(
                model.project_id == project, model.story_id == story, model.id == identity
            )
        )

    async def state(self, session, project: UUID, story: UUID) -> PlotState | None:
        return await session.scalar(
            select(PlotState).where(PlotState.project_id == project, PlotState.story_id == story)
        )

    async def scene_texts(self, session, project: UUID, story: UUID, chapters: set[UUID]):
        return await session.execute(
            select(Scene.chapter_id, Scene.title, Scene.summary)
            .where(
                Scene.project_id == project, Scene.story_id == story, Scene.chapter_id.in_(chapters)
            )
            .order_by(Scene.order_index, Scene.id)
        )

    async def recent_jobs(
        self, session, project: UUID, story: UUID, episode: UUID | None = None
    ) -> list[PlotJob]:
        statement = select(PlotJob).where(PlotJob.project_id == project, PlotJob.story_id == story)
        if episode is not None:
            statement = statement.where(PlotJob.request["episode_id"].as_string() == str(episode))
        return list(await session.scalars(statement.order_by(PlotJob.created_at.desc()).limit(30)))

    async def job_by_key(
        self, session, project: UUID, story: UUID, actor: UUID, key: str
    ) -> PlotJob | None:
        return await session.scalar(
            select(PlotJob).where(
                PlotJob.project_id == project,
                PlotJob.story_id == story,
                PlotJob.actor_id == actor,
                PlotJob.idempotency_key == key,
            )
        )

    async def has_active_job(self, session, project: UUID, story: UUID) -> bool:
        return bool(
            await session.scalar(
                select(PlotJob.id).where(
                    PlotJob.project_id == project,
                    PlotJob.story_id == story,
                    PlotJob.status.in_(ACTIVE_STATUSES),
                )
            )
        )

    async def active_job_ids(self, session) -> list[UUID]:
        """Worker recovery scan across projects; each job is then handled in its own scope."""
        return list(
            await session.scalars(
                select(PlotJob.id)
                .where(PlotJob.status.in_(ACTIVE_STATUSES))
                .order_by(PlotJob.created_at)
                .limit(100)
            )
        )

    async def claim_job(self, session, identity: UUID) -> PlotJob | None:
        return await session.scalar(
            select(PlotJob).where(PlotJob.id == identity).with_for_update(skip_locked=True)
        )
