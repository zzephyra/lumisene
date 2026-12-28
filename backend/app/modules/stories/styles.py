"""Visual styles a story can choose. Slugs are stored; names go into generation prompts."""

from enum import StrEnum


class VisualStyle(StrEnum):
    CINEMATIC_REALISM = "cinematic_realism"
    URBAN_REALISM = "urban_realism"
    HISTORICAL_REALISM = "historical_realism"
    FANTASY_REALISM = "fantasy_realism"
    JAPANESE_ANIME = "japanese_anime"
    CHINESE_ANIME = "chinese_anime"
    KOREAN_MANHWA = "korean_manhwa"
    AMERICAN_COMIC = "american_comic"
    HAND_DRAWN_ANIMATION = "hand_drawn_animation"
    CHIBI = "chibi"
    STYLIZED_3D = "stylized_3d"
    CHINESE_3D = "chinese_3d"
    GAME_CINEMATIC = "game_cinematic"
    CEL_SHADING = "cel_shading"
    INK_WASH = "ink_wash"
    DIGITAL_ILLUSTRATION = "digital_illustration"


STYLE_NAMES: dict[VisualStyle, str] = {
    VisualStyle.CINEMATIC_REALISM: "电影级写实",
    VisualStyle.URBAN_REALISM: "现代都市写实",
    VisualStyle.HISTORICAL_REALISM: "古装影视写实",
    VisualStyle.FANTASY_REALISM: "奇幻影视写实",
    VisualStyle.JAPANESE_ANIME: "日系动漫",
    VisualStyle.CHINESE_ANIME: "国风动漫",
    VisualStyle.KOREAN_MANHWA: "韩漫风格",
    VisualStyle.AMERICAN_COMIC: "美式漫画",
    VisualStyle.HAND_DRAWN_ANIMATION: "手绘动画",
    VisualStyle.CHIBI: "Q版萌系",
    VisualStyle.STYLIZED_3D: "欧美3D卡通",
    VisualStyle.CHINESE_3D: "国漫3D",
    VisualStyle.GAME_CINEMATIC: "游戏CG",
    VisualStyle.CEL_SHADING: "三渲二",
    VisualStyle.INK_WASH: "中国水墨",
    VisualStyle.DIGITAL_ILLUSTRATION: "数字插画",
}


def style_name(slug: str | None) -> str:
    """Return the prompt wording, or an empty string for stories without a style."""
    return STYLE_NAMES[VisualStyle(slug)] if slug else ""
