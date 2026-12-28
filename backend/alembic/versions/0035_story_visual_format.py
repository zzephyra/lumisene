"""Store the visual style and frame ratio chosen when a story is created."""

import sqlalchemy as sa
from alembic import op

revision = "0035_story_visual_format"
down_revision = "0034_episode_authoring"
branch_labels = None
depends_on = None

STYLES = (
    "cinematic_realism",
    "urban_realism",
    "historical_realism",
    "fantasy_realism",
    "japanese_anime",
    "chinese_anime",
    "korean_manhwa",
    "american_comic",
    "hand_drawn_animation",
    "chibi",
    "stylized_3d",
    "chinese_3d",
    "game_cinematic",
    "cel_shading",
    "ink_wash",
    "digital_illustration",
)


def upgrade() -> None:
    # Existing stories keep NULL: they never chose a format, so none is invented.
    op.add_column("stories", sa.Column("visual_style", sa.String(32), nullable=True))
    op.add_column("stories", sa.Column("aspect_ratio", sa.String(8), nullable=True))
    styles = ", ".join(f"'{style}'" for style in STYLES)
    op.create_check_constraint("ck_stories_visual_style", "stories", f"visual_style IN ({styles})")
    op.create_check_constraint(
        "ck_stories_aspect_ratio", "stories", "aspect_ratio IN ('9:16', '16:9')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_stories_aspect_ratio", "stories", type_="check")
    op.drop_constraint("ck_stories_visual_style", "stories", type_="check")
    op.drop_column("stories", "aspect_ratio")
    op.drop_column("stories", "visual_style")
