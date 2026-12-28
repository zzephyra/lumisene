"""Allow server-assembled text prompts of up to 30000 characters."""

from alembic import op

revision = "0036_text_prompt_length"
down_revision = "0035_story_visual_format"
branch_labels = None
depends_on = None

NAME = "ck_text_completions_prompt_length"


def upgrade() -> None:
    op.drop_constraint(NAME, "text_completions", type_="check")
    op.create_check_constraint(NAME, "text_completions", "char_length(prompt) BETWEEN 1 AND 30000")


def downgrade() -> None:
    op.drop_constraint(NAME, "text_completions", type_="check")
    # NOT VALID keeps longer historical prompts instead of failing or deleting them.
    op.execute(
        f"ALTER TABLE text_completions ADD CONSTRAINT {NAME} "
        "CHECK (char_length(prompt) BETWEEN 1 AND 10000) NOT VALID"
    )
