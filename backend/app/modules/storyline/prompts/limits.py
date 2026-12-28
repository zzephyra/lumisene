"""Length budget shared by every plot prompt."""

from app.infrastructure.ai.domain import TEXT_COMPLETION_PROMPT_MAX

REPAIR_NOTE = (
    "\n上次返回的 JSON 不符合结构或数量要求。只返回严格合法 JSON，UUID 必须有效，不得添加代码围栏。"
)
# Leaves room for the repair note, so a retry never cuts off part of the prompt.
PROMPT_LIMIT = TEXT_COMPLETION_PROMPT_MAX - len(REPAIR_NOTE)
