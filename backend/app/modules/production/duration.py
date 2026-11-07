"""Editorial estimates, not provider requests or measured audio durations."""

from app.modules.production.continuity import find_duplicates
from app.modules.production.schemas import Board, ProductionSettings

WEIGHTS = {
    "conflict": 1.5,
    "dialogue": 1.25,
    "climax": 1.8,
    "transition": 0.65,
    "establishing": 0.8,
    "action": 1.2,
    "turning_point": 1.6,
}


def allocate(board: Board, settings: ProductionSettings, supported: list[int]) -> Board:
    result = board.model_copy(deep=True)
    shots = [shot for scene in result.scenes for shot in scene.shots]
    if not shots:
        return result
    risks = list(result.risks)
    pace = {"slow": 1.4, "balanced": 1.0, "fast": 0.65}[settings.pacing]
    weights = [
        WEIGHTS[shot.narrative_role]
        * (pace if shot.narrative_role in {"transition", "establishing"} else 1)
        + min(len(shot.dialogue) / 80, 4)
        + min(len(shot.action) / 150, 1)
        for shot in shots
    ]
    target = settings.target_duration
    cap = min(max(supported), 120) if supported else 120
    durations = _bounded_durations(weights, target, cap)
    for shot, duration in zip(shots, durations, strict=True):
        shot.duration = duration
    if not supported:
        risks.append("尚未获取模型时长能力，请在生成前检查模型配置。")
    risks.extend(find_duplicates(result))
    for shot in shots:
        choices = sorted(value for value in supported if value >= shot.duration)
        shot.generation_duration = choices[0] if choices else None
        if shot.dialogue and len(shot.dialogue) / 4 > shot.duration:
            risks.append("部分对白可能超出分配时长；这是按文字长度的粗略提示，需配音后复核。")
        if supported and shot.generation_duration is None:
            risks.append("部分镜头时长超出当前模型单次能力，需拆分镜头或调整制作计划。")
    if abs(sum(shot.duration for shot in shots) - target) > 0.1:
        risks.append("镜头数量及单镜头边界无法满足目标时长，请调整范围或镜头数量。")
    risks.append("计划时长不等于成片时长；实际生成、剪辑和音频时长需单独确认。")
    too_much_dialogue = any(len(shot.dialogue) / 4 > shot.duration for shot in shots)
    if settings.retention == "strict" and too_much_dialogue:
        risks.append("严格保留策略与目标时长可能冲突，请延长目标时长。")
    result.risks = list(dict.fromkeys(risks))[:30]
    return result


def _bounded_durations(weights: list[float], target: int, cap: int) -> list[float]:
    """Distribute centiseconds within bounds without losing time to clipping/rounding."""
    minimum, maximum = 10, cap * 100
    count = len(weights)
    budget = max(count * minimum, min(target * 100, count * maximum))
    values = [minimum] * count
    remaining = budget - sum(values)
    while remaining:
        active = [i for i in range(count) if values[i] < maximum]
        total_weight = sum(weights[i] for i in active)
        shares = {i: remaining * weights[i] / total_weight for i in active}
        saturated = [i for i in active if shares[i] >= maximum - values[i]]
        if saturated:
            for i in saturated:
                remaining -= maximum - values[i]
                values[i] = maximum
            continue
        for i in active:
            increment = int(shares[i])
            values[i] += increment
            remaining -= increment
        # Largest-remainder rounding keeps the exact feasible target and stable order.
        for i in sorted(active, key=lambda i: -(shares[i] - int(shares[i])))[:remaining]:
            values[i] += 1
        remaining = 0
    return [value / 100 for value in values]
