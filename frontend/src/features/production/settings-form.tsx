import type { ReactNode } from "react";
import { Select } from "../../components/ui/select";
import type { Capability, Settings } from "./api";

export function SettingsField({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`production-settings-field ${className}`}>
      <span>{label}</span>
      {children}
    </div>
  );
}

export function modelResolutions(
  capabilities: Capability[] = [],
): Settings["resolution"][] {
  const model = capabilities.find(
    (item) => item.operation === "image_to_video" && item.available,
  );
  if (!model) return [];
  const raw = model.parameters?.resolution;
  const resolutions = (Array.isArray(raw) ? raw : []).map((v) =>
    String(v).toLowerCase().replace(/p$/, ""),
  );
  if (!resolutions.length) {
    const sizes = model.parameters?.size;
    for (const size of Array.isArray(sizes) ? sizes : []) {
      const dimensions = String(size).split(/[x*]/i).map(Number);
      if (dimensions.length === 2 && dimensions.every(Number.isFinite))
        resolutions.push(String(Math.min(...dimensions)));
    }
  }
  return (["720", "1080"] as const).filter((value) =>
    resolutions.includes(value),
  );
}

export function SettingsForm({
  value,
  onChange,
  capabilities,
  ratioLocked = false,
}: {
  capabilities?: Capability[];
  ratioLocked?: boolean;
  value: Settings;
  onChange: (value: Settings) => void;
}) {
  const resolutions = modelResolutions(capabilities);
  const videoModel = capabilities?.find(
    (item) => item.operation === "image_to_video",
  );
  const patch = (p: Partial<Settings>) => onChange({ ...value, ...p });
  return (
    <div className="production-settings-form production-settings-layout">
      <section className="production-settings-group" aria-label="制作计划">
        <h3>制作计划</h3>
        <SettingsField label="制作模式">
          <Select
            id="production-mode"
            label="制作模式"
            value={value.mode}
            onChange={(v) => patch({ mode: v as Settings["mode"] })}
            options={[
              { value: "smart", label: "智能模式 · 引导规划" },
              { value: "professional", label: "专业模式 · 逐镜编辑" },
            ]}
          />
        </SettingsField>
        <SettingsField label="剧情保留策略">
          <Select
            id="retention"
            label="剧情保留策略"
            value={value.retention ?? "balanced"}
            onChange={(v) => patch({ retention: v as Settings["retention"] })}
            options={[
              { value: "strict", label: "严格保留 · 优先保留事件与对白" },
              { value: "balanced", label: "平衡改编 · 压缩次要情节" },
              { value: "concise", label: "精简提炼 · 聚焦关键冲突" },
            ]}
          />
        </SettingsField>
        <SettingsField label="目标时长" className="production-field-wide">
          <div className="production-duration-control">
            <div className="production-duration-presets">
              {[15, 30, 60, 90, 120, 180].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={value.target_duration === n}
                  onClick={() => patch({ target_duration: n })}
                >
                  {n}s
                </button>
              ))}
            </div>
            <label className="production-duration-custom">
              <input
                aria-label="自定义目标时长"
                type="number"
                min={5}
                max={600}
                value={value.target_duration}
                onChange={(e) =>
                  patch({ target_duration: Number(e.target.value) })
                }
              />
              <span>秒</span>
            </label>
          </div>
        </SettingsField>
        <p className="production-settings-note">
          整片目标时长，系统将按模型能力分段制作。
        </p>
      </section>
      <section className="production-settings-group" aria-label="画面与风格">
        <h3>画面与风格</h3>
        <div className="production-settings-row">
          <SettingsField label="成片画幅">
            <Select
              id="aspect-ratio"
              label="成片画幅"
              disabled={ratioLocked}
              value={value.aspect_ratio ?? "9:16"}
              onChange={(v) =>
                patch({ aspect_ratio: v as Settings["aspect_ratio"] })
              }
              options={["9:16", "16:9", "1:1"].map((v) => ({
                value: v,
                label: v,
              }))}
            />
          </SettingsField>
          <SettingsField label="输出分辨率">
            <Select
              id="output-resolution"
              label="输出分辨率"
              value={value.resolution ?? "1080"}
              onChange={(v) =>
                patch({ resolution: v as Settings["resolution"] })
              }
              options={resolutions.map((resolution) => ({
                value: resolution,
                label: `${resolution}P`,
              }))}
              placeholder={
                resolutions.length ? "请选择模型支持的分辨率" : "暂无可用分辨率"
              }
            />
          </SettingsField>
        </div>
        {ratioLocked && (
          <p className="production-settings-note">
            画幅沿用故事的画面比例，创建后固定。
          </p>
        )}
        <p className="production-settings-note">
          {videoModel?.available
            ? `视频模型：${videoModel.model_name}`
            : "视频模型暂不可用"}
          {resolutions.length > 0 &&
            !resolutions.includes(value.resolution) &&
            " · 请重新选择支持的分辨率"}
        </p>
        <SettingsField label="叙事语言">
          <input
            value={value.language}
            maxLength={30}
            onChange={(e) => patch({ language: e.target.value })}
          />
        </SettingsField>
        <SettingsField label="视觉风格" className="production-field-wide">
          <textarea
            rows={2}
            maxLength={500}
            placeholder="例如：日系动画、克制的电影感"
            value={value.visual_style}
            onChange={(e) => patch({ visual_style: e.target.value })}
          />
        </SettingsField>
        <label className="production-check">
          <input
            type="checkbox"
            checked={value.prefer_character_images}
            onChange={(e) =>
              patch({ prefer_character_images: e.target.checked })
            }
          />
          优先采用已有人物参考形象
        </label>
      </section>
      <details className="production-settings-advanced">
        <summary>高级制作设置</summary>
        <div className="production-advanced-grid">
          <SettingsField label="目标镜头数量（可留空）">
            <input
              type="number"
              min={1}
              max={100}
              value={value.target_shots ?? ""}
              onChange={(e) =>
                patch({
                  target_shots: e.target.value ? Number(e.target.value) : null,
                })
              }
            />
          </SettingsField>
          <SettingsField label="镜头节奏">
            <Select
              id="pacing"
              label="镜头节奏"
              value={value.pacing ?? "balanced"}
              onChange={(v) => patch({ pacing: v as Settings["pacing"] })}
              options={[
                { value: "slow", label: "舒缓" },
                { value: "balanced", label: "平衡" },
                { value: "fast", label: "紧凑" },
              ]}
            />
          </SettingsField>
          <SettingsField label="对白保留">
            <Select
              id="dialogue-retention"
              label="对白保留"
              value={value.dialogue_retention ?? "core"}
              onChange={(v) =>
                patch({
                  dialogue_retention: v as Settings["dialogue_retention"],
                })
              }
              options={[
                { value: "full", label: "尽量完整" },
                { value: "core", label: "核心对白" },
                { value: "minimal", label: "尽量精简" },
              ]}
            />
          </SettingsField>
          <SettingsField label="摄影机运动风格">
            <input
              value={value.camera_style}
              maxLength={200}
              onChange={(e) => patch({ camera_style: e.target.value })}
            />
          </SettingsField>
          <SettingsField label="场景首帧生成方式">
            <Select
              id="character-consistency"
              label="场景首帧生成方式"
              value={value.character_consistency ?? "reference"}
              onChange={(v) =>
                patch({
                  character_consistency: v as Settings["character_consistency"],
                })
              }
              options={[
                { value: "reference", label: "同场景沿用上一镜首帧" },
                { value: "text", label: "每镜按描述独立绘制" },
              ]}
            />
          </SettingsField>
          <p className="production-settings-note">
            场景首帧按人物外貌和场景描述绘制，不把人物照片当作底图，因此不能保证与参考照片完全同脸。
            {value.character_consistency === "text"
              ? "每镜独立绘制，不沿用上一镜画面。"
              : "同一场景的后续镜头沿用上一镜首帧。"}
            已采用首帧保留，连续片段仍接前段尾帧。
          </p>
          <SettingsField label="场景一致性">
            <Select
              id="scene-continuity"
              label="场景一致性"
              value={value.scene_consistency ?? "continuous"}
              onChange={(v) =>
                patch({
                  scene_consistency: v as Settings["scene_consistency"],
                })
              }
              options={[
                {
                  value: "continuous_take",
                  label: "连续长镜头 · 前段尾帧续接",
                },
                { value: "continuous", label: "多场景剪辑 · 保持视觉一致" },
                { value: "independent", label: "允许独立场景设计" },
              ]}
            />
          </SettingsField>
          {value.scene_consistency === "continuous_take" && (
            <p className="production-settings-note">
              聚焦一个连续事件，后段使用前段实际尾帧。已有多场景分镜需重新规划并确认；不会自动改变已生成视频。
            </p>
          )}
          <label className="production-check">
            <input
              type="checkbox"
              checked={value.allow_transitions}
              onChange={(e) => patch({ allow_transitions: e.target.checked })}
            />
            允许补充不改变关键剧情的过渡镜头
          </label>
          <p className="production-settings-note">
            当前导出为
            30fps。配音、背景音乐、音效与字幕制作尚未接入，不会因填写制作计划而自动生成。
          </p>
        </div>
      </details>
    </div>
  );
}
