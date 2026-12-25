from uuid import UUID

from sqlalchemy import column, func, select, text, true
from sqlalchemy.dialects.postgresql import JSONB, insert

from app.modules.storyline.models import PlotState, Scene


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
        scope = (Scene.project_id == project, Scene.story_id == story)
        # Summary offsets are zero-based Unicode characters. PostgreSQL substr is one-based.
        refs = (
            func.jsonb_array_elements(Scene.summary_references)
            .table_valued(column("item", JSONB))
            .render_derived(name="reference")
        )
        start = refs.c.item["start"].as_integer()
        length = refs.c.item["end"].as_integer() - start
        inline = (
            select(func.btrim(func.substr(Scene.summary, start + 1, length)).label("label"))
            .select_from(Scene)
            .join(refs, true())
            .where(*scope, refs.c.item["kind"].as_string() == kind)
        )
        existing = select(func.btrim(field).label("label")).where(*scope)
        values = existing.union(inline).subquery()
        statement = select(values.c.label).where(values.c.label != "").order_by(values.c.label)
        return list(await session.scalars(statement.limit(300)))

    async def get(self, session, model, project, story, identity):
        return await session.scalar(
            select(model).where(
                model.project_id == project, model.story_id == story, model.id == identity
            )
        )
