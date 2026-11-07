# ADR-054：按镜头依赖调度并发制作

Status: Accepted — 用户明确授权“不同场景并发、连续片段串行”的流程调整。

## Decision
沿用 ProductionRun、GenerationTask、现有 PostgreSQL 领取与 Worker，不增加队列或状态。制作提交时保存前镜依赖和图片/视频并发上限；默认每个制作各 2 个在途任务（queued/running/submitting/cancel_requested 均计入），配置 PRODUCTION_IMAGE_CONCURRENCY 与 PRODUCTION_VIDEO_CONCURRENCY 可调整为 1–8。旧任务缺省使用 2。这些限制是单制作限制，不是供应商账户全局额度。

每次推进先收集所有子任务状态并立即保存成功版本，再按原镜头顺序派发所有满足依赖且有空闲名额的任务。独立场景首帧可提前生成，某张首帧完成即可生成对应视频，不必等待全部图片。连续段必须等待前段视频被采用，直接使用实际裁切尾帧，不另行生成首帧。媒体调用继续经过原 Service 和 Gateway。

保持制作级数据库 advisory lock、单 Session 内顺序提交、稳定子任务幂等键。并发发生在独立 GenerationTask 与供应商任务中，不在同一个数据库 Session 上 asyncio.gather。图片 Worker 以独立任务 Session 执行有界并发，IMAGE_WORKER_CONCURRENCY 默认 2（1–8），多副本仍通过原子 claim 防止重复领取；多副本并发总数需由部署控制。

出现失败后停止新增任务，保留失败原因，等待已提交任务结束并保存成功结果；期间制作保持 running，避免重试重复付费。收齐后标记 failed，不导出残缺成片。用户重试沿用已采用图片和视频，只提交失败或未执行的片段。全部视频就绪才沿原流程导出，成片顺序仍以分镜为准，不以完成先后为准。

## Verification and limits
覆盖独立镜头并发、分阶段限额、乱序完成、重启幂等、前镜依赖、失败收尾和续跑。真实 FFmpeg 尾帧测试保留。供应商限流、图片和视频模型耗时仍会限制提速；不承诺固定加速倍数。用户已经运行的任务不在有任务执行时强制重启 Worker。
