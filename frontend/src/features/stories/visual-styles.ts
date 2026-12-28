import type { components } from "../../api/schema";
import type { SelectOption } from "../../components/ui/select";

export type VisualStyle = components["schemas"]["VisualStyle"];
export type StoryRatio = NonNullable<
  components["schemas"]["StoryView"]["aspect_ratio"]
>;

type StyleInfo = { group: string; name: string; note: string };

/** Names match the backend catalogue, which writes them into generation prompts. */
export const VISUAL_STYLES: Record<VisualStyle, StyleInfo> = {
  cinematic_realism: {
    group: "真人",
    name: "电影级写实",
    note: "真人实拍质感，电影布光与景深，适合剧情短片",
  },
  urban_realism: {
    group: "真人",
    name: "现代都市写实",
    note: "现代城市实景与自然光，适合都市、职场和情感题材",
  },
  historical_realism: {
    group: "真人",
    name: "古装影视写实",
    note: "真人古装剧质感，考究的服饰与传统建筑",
  },
  fantasy_realism: {
    group: "真人",
    name: "奇幻影视写实",
    note: "真人表演结合奇幻场景与特效",
  },
  japanese_anime: {
    group: "2D",
    name: "日系动漫",
    note: "清晰线条与赛璐璐上色的日本动画质感",
  },
  chinese_anime: {
    group: "2D",
    name: "国风动漫",
    note: "2D 动画结合东方服饰、纹样与配色",
  },
  korean_manhwa: {
    group: "2D",
    name: "韩漫风格",
    note: "细腻线稿与柔和渐变，接近韩国网络漫画",
  },
  american_comic: {
    group: "2D",
    name: "美式漫画",
    note: "粗线条、强明暗与高对比配色",
  },
  hand_drawn_animation: {
    group: "2D",
    name: "手绘动画",
    note: "保留笔触和纸面质感的传统动画",
  },
  chibi: {
    group: "2D",
    name: "Q版萌系",
    note: "大头小身比例，造型圆润，表情夸张",
  },
  stylized_3d: {
    group: "3D",
    name: "欧美3D卡通",
    note: "圆润造型与夸张表情的 3D 动画电影质感",
  },
  chinese_3d: {
    group: "3D",
    name: "国漫3D",
    note: "半写实 3D 角色，适合玄幻、仙侠和漫剧",
  },
  game_cinematic: {
    group: "3D",
    name: "游戏CG",
    note: "游戏过场动画质感，材质与光影细节丰富",
  },
  cel_shading: {
    group: "3D",
    name: "三渲二",
    note: "3D 模型配合 2D 动画的线条与色块",
  },
  ink_wash: {
    group: "艺术",
    name: "中国水墨",
    note: "墨色浓淡、留白与写意笔触",
  },
  digital_illustration: {
    group: "艺术",
    name: "数字插画",
    note: "细节丰富的数字绘画，色彩与氛围突出",
  },
};

export const STYLE_OPTIONS: SelectOption[] = Object.entries(VISUAL_STYLES).map(
  ([value, style]) => ({ value, label: style.name, group: style.group }),
);

export const RATIO_OPTIONS: { value: StoryRatio; label: string }[] = [
  { value: "9:16", label: "9:16 · 竖屏" },
  { value: "16:9", label: "16:9 · 横屏" },
];
