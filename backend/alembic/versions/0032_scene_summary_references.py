"""Persist inline references alongside the scene's plain-text summary."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0032_scene_summary_references"
down_revision = "0031_production_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "plot_scenes",
        sa.Column(
            "summary_references", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")
        ),
    )


def downgrade() -> None:
    op.drop_column("plot_scenes", "summary_references")
