"""Queue character sheet extraction before the image task."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0033_character_image_sheet"
down_revision = "0032_scene_summary_references"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column(
        "character_image_jobs",
        "task_id",
        existing_type=UUID(as_uuid=True),
        nullable=True,
    )
    op.add_column(
        "character_image_jobs",
        sa.Column("completion_id", UUID(as_uuid=True), sa.ForeignKey("text_completions.id")),
    )
    op.add_column(
        "character_image_jobs",
        sa.Column(
            "source_snapshot",
            JSONB(),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("character_image_jobs", "source_snapshot")
    op.drop_column("character_image_jobs", "completion_id")
    op.alter_column(
        "character_image_jobs",
        "task_id",
        existing_type=UUID(as_uuid=True),
        nullable=False,
    )
