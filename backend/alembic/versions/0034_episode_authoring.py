"""Add independently ordered episodes to the existing plot documents."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0034_episode_authoring"
down_revision = "0033_character_image_sheet"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "plot_chapters",
        sa.Column("kind", sa.String(16), nullable=False, server_default="chapter"),
    )
    for name in ("summary_references", "source_chapter_ids"):
        op.add_column(
            "plot_chapters",
            sa.Column(name, JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        )
    op.create_check_constraint(
        "plot_chapter_kind", "plot_chapters", "kind IN ('chapter', 'episode')"
    )


def downgrade() -> None:
    op.drop_constraint("plot_chapter_kind", "plot_chapters", type_="check")
    op.drop_column("plot_chapters", "source_chapter_ids")
    op.drop_column("plot_chapters", "summary_references")
    op.drop_column("plot_chapters", "kind")
