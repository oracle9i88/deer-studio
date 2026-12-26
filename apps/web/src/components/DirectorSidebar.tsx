import React, { useState } from "react";
import {
  CAMERA_APERTURES,
  CAMERA_BODIES,
  CAMERA_FOCAL_LENGTHS,
  CAMERA_FRAMINGS,
  CAMERA_LIGHTINGS,
  CAMERA_MOVEMENTS,
  compileCameraPrompt,
  formatUnits,
  type AspectRatio,
  type CameraNodeConfig,
  type EnhanceMode,
  type ImageNodeConfig,
  type MasterNodeConfig,
  type VideoNodeConfig,
  type VideoTier,
} from "@deer-studio/core";
import {
  AlertTriangle,
  Check,
  Columns2,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
} from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

export const DirectorSidebar: React.FC<{ forcedTab?: "director" | "inspector" | "ledger" }> = ({
  forcedTab,
}) => {
  const {
    graph,
    runs,
    ledger,
    usage,
    selectedNodeId,
    rightTab,
    setRightTab,
    messages,
    sendDirectorPrompt,
    applyProposal,
    undoLastProposal,
    lastAppliedUndoGraph,
    updateNodeConfig,
    deleteNode,
    requestQuoteForNodes,
    openABCompare,
    reconcileUnknownRuns,
    testCrossTenantMergeGuard,
  } = useStudioStore();

  const [input, setInput] = useState("");
  const tab = forcedTab ?? rightTab;
  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId) ?? null;

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    sendDirectorPrompt(input);
    setInput("");
  };

  return (
    <aside className="h-full flex flex-col bg-[#101513] border-l border-[#242f2a] min-w-0">
      {/* Compact Tab Bar (hidden when mobile forcedTab is active) */}
      {!forcedTab && (
        <div className="h-[44px] shrink-0 border-b border-[#242f2a] px-3 flex items-center gap-1">
          {(
            [
              { id: "director", label: "导演提案" },
              { id: "inspector", label: "节点参数" },
              { id: "ledger", label: "任务与账本" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setRightTab(item.id)}
              className={`px-3 py-1.5 rounded-md text-[13px] font-medium transition-colors duration-150 cursor-pointer ${
                tab === item.id
                  ? "bg-[#1b231f] text-[#f1f4f2]"
                  : "text-[#98a8a0] hover:text-[#f1f4f2]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {/* TAB 1: DIRECTOR COPILOT */}
      {tab === "director" && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {lastAppliedUndoGraph && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#19201d] border border-[#242f2a] text-[13px]">
                <span className="text-[#c5d0ca]">已应用导演画布提案</span>
                <button
                  type="button"
                  onClick={undoLastProposal}
                  className="flex items-center gap-1 text-[#df9e42] hover:underline cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>撤销</span>
                </button>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-lg p-3 text-[14px] leading-relaxed ${
                  m.role === "user"
                    ? "bg-[#1a231f] border border-[#2d3b34] text-[#f1f4f2] ml-5"
                    : "bg-[#141a17] border border-[#242f2a] text-[#d5ded9]"
                }`}
              >
                <p>{m.text}</p>
                {m.proposal && (
                  <div className="mt-3 pt-2.5 border-t border-[#242f2a] space-y-2">
                    <div className="text-[13px] font-medium text-[#df9e42]">
                      plan_canvas 候选变更（基线 r{m.proposal.plan.baseRevision}，仅改结构不扣费）
                    </div>
                    <ul className="space-y-1 text-[13px] text-[#98a8a0]">
                      {m.proposal.summaryLines.map((line, i) => (
                        <li key={i}>· {line}</li>
                      ))}
                    </ul>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={m.proposal.applied}
                        onClick={() => applyProposal(m.id)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-semibold transition-colors duration-150 ${
                          m.proposal.applied
                            ? "bg-[#1f2924] text-[#3ca374] cursor-default"
                            : "bg-[#df9e42] text-[#0b0e0d] hover:bg-[#eab05c] cursor-pointer"
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{m.proposal.applied ? "已应用到画布" : "应用提案到画布"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="shrink-0 border-t border-[#242f2a] p-3 space-y-2.5 bg-[#0e1210]">
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: "音乐 MV 宫格提案", prompt: "请规划一个赛博雨夜音乐 MV 5秒卡点定妆宫格" },
                { label: "短剧三视图防串脸", prompt: "请规划古风短剧女主单角色三视图与首镜精准接线" },
                { label: "新增首帧驱动镜头", prompt: "雪夜壁炉旁小驯鹿摇铃特写镜头" },
              ].map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => sendDirectorPrompt(tpl.prompt)}
                  className="px-2.5 py-1 rounded-md bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] text-[13px] text-[#c5d0ca] transition-[border-color] duration-150 cursor-pointer"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
            <form onSubmit={handleSend} className="flex items-center gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="输入分镜想法，由导演生成结构提案…"
                className="flex-1 min-w-0 rounded-md bg-[#161d1a] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] placeholder:text-[#6f7f77] focus:outline-none focus:border-[#df9e42]"
              />
              <button
                type="submit"
                aria-label="发送导演指令"
                className="p-2 rounded-md bg-[#df9e42] text-[#0b0e0d] hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: NODE INSPECTOR */}
      {tab === "inspector" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!selectedNode ? (
            <p className="text-[14px] text-[#98a8a0]">在左侧分镜流或画布点击任意节点即可编辑参数。</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#242f2a]">
                <input
                  type="text"
                  value={selectedNode.title}
                  onChange={(e) => updateNodeConfig(selectedNode.id, {}, e.target.value)}
                  className="flex-1 min-w-0 bg-transparent text-[16px] font-semibold text-[#f1f4f2] focus:outline-none border-b border-transparent focus:border-[#df9e42]"
                />
                <button
                  type="button"
                  onClick={() => deleteNode(selectedNode.id)}
                  title="删除节点"
                  className="p-1.5 rounded text-[#98a8a0] hover:text-[#d15b4b] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="text-[13px] text-[#98a8a0]">
                别名 <code className="text-[#f1f4f2]">{selectedNode.alias}</code> · 类型 {selectedNode.kind}
              </div>

              {/* Camera Node Controls */}
              {selectedNode.kind === "camera" && (() => {
                const cfg = selectedNode.config as CameraNodeConfig;
                const compiled = compileCameraPrompt(cfg);
                return (
                  <div className="space-y-3">
                    {(
                      [
                        { key: "body", label: "机身与质感", options: CAMERA_BODIES },
                        { key: "focalLength", label: "镜头焦段", options: CAMERA_FOCAL_LENGTHS },
                        { key: "aperture", label: "景深光圈", options: CAMERA_APERTURES },
                        { key: "framing", label: "构图景别", options: CAMERA_FRAMINGS },
                        { key: "movement", label: "运镜方式", options: CAMERA_MOVEMENTS },
                        { key: "lighting", label: "布光氛围", options: CAMERA_LIGHTINGS },
                      ] as const
                    ).map((field) => (
                      <label key={field.key} className="block space-y-1">
                        <span className="text-[13px] text-[#98a8a0]">{field.label}</span>
                        <select
                          value={cfg[field.key]}
                          onChange={(e) =>
                            updateNodeConfig(selectedNode.id, { [field.key]: e.target.value })
                          }
                          className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                        >
                          {field.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <label className="block space-y-1">
                      <span className="text-[13px] text-[#98a8a0]">自定义补充词（生成前可编辑）</span>
                      <textarea
                        rows={2}
                        value={cfg.customSuffix}
                        onChange={(e) =>
                          updateNodeConfig(selectedNode.id, { customSuffix: e.target.value })
                        }
                        className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] p-2.5 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                      />
                    </label>
                    <div className="p-3 rounded-md bg-[#0b0e0d] border border-[#242f2a] space-y-1">
                      <div className="text-[13px] font-medium text-[#df9e42]">实时编译提示词预览</div>
                      <p className="text-[13px] text-[#c5d0ca] leading-relaxed">{compiled.promptEn}</p>
                    </div>
                  </div>
                );
              })()}

              {/* Image Node Controls */}
              {selectedNode.kind === "image" && (() => {
                const cfg = selectedNode.config as ImageNodeConfig;
                return (
                  <div className="space-y-3">
                    <label className="block space-y-1">
                      <span className="text-[13px] text-[#98a8a0]">画面提示词</span>
                      <textarea
                        rows={4}
                        value={cfg.prompt}
                        onChange={(e) => updateNodeConfig(selectedNode.id, { prompt: e.target.value })}
                        className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] p-2.5 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[13px] text-[#98a8a0]">画幅比例</span>
                      <select
                        value={cfg.ratio}
                        onChange={(e) =>
                          updateNodeConfig(selectedNode.id, { ratio: e.target.value as AspectRatio })
                        }
                        className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2]"
                      >
                        {(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as AspectRatio[]).map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => requestQuoteForNodes([selectedNode.id])}
                      className="w-full flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
                    >
                      <Play className="w-4 h-4" />
                      <span>服务端询价并生成</span>
                    </button>
                  </div>
                );
              })()}

              {/* Video Node Controls */}
              {selectedNode.kind === "video" && (() => {
                const cfg = selectedNode.config as VideoNodeConfig;
                return (
                  <div className="space-y-3">
                    <label className="block space-y-1">
                      <span className="text-[13px] text-[#98a8a0]">分镜动作与运镜描述</span>
                      <textarea
                        rows={4}
                        value={cfg.prompt}
                        onChange={(e) => updateNodeConfig(selectedNode.id, { prompt: e.target.value })}
                        className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] p-2.5 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="block space-y-1">
                        <span className="text-[13px] text-[#98a8a0]">意向档位</span>
                        <select
                          value={cfg.requestedTier}
                          onChange={(e) =>
                            updateNodeConfig(selectedNode.id, { requestedTier: e.target.value as VideoTier })
                          }
                          className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2]"
                        >
                          <option value="fast">高清均衡 (1.0×)</option>
                          <option value="cinema">电影旗舰 (1.8×)</option>
                          <option value="omni">全能首尾帧 (6.0×)</option>
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[13px] text-[#98a8a0]">时长（秒）</span>
                        <select
                          value={cfg.seconds}
                          onChange={(e) =>
                            updateNodeConfig(selectedNode.id, { seconds: Number(e.target.value) })
                          }
                          className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2] tabular-nums"
                        >
                          {[4, 5, 8, 10, 15].map((s) => (
                            <option key={s} value={s}>
                              {s} 秒
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="block space-y-1">
                        <span className="text-[13px] text-[#98a8a0]">画幅</span>
                        <select
                          value={cfg.ratio}
                          onChange={(e) =>
                            updateNodeConfig(selectedNode.id, { ratio: e.target.value as AspectRatio })
                          }
                          className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2]"
                        >
                          {(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as AspectRatio[]).map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[13px] text-[#98a8a0]">内联 7B-Sharp 精修</span>
                        <select
                          value={cfg.inlineEnhance}
                          onChange={(e) =>
                            updateNodeConfig(selectedNode.id, { inlineEnhance: e.target.value as EnhanceMode })
                          }
                          className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2]"
                        >
                          <option value="none">关闭（原生 1080p）</option>
                          <option value="1080p_master">1080p 锐化 (+0.8×)</option>
                          <option value="2k">2K 精修 (+1.0×)</option>
                          <option value="4k">4K 母带 (+1.5×)</option>
                        </select>
                      </label>
                    </div>
                    {cfg.ratio !== "16:9" && cfg.inlineEnhance !== "none" && (
                      <div className="p-2.5 rounded-md bg-[#d15b4b]/15 border border-[#d15b4b]/50 text-[13px] text-[#f0a599]">
                        当前精修仅开放 16:9；{cfg.ratio} 竖屏/方片需待 SeedVR2 v2.1.0 内部补边裁剪实测通过后放行。
                      </div>
                    )}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => requestQuoteForNodes([selectedNode.id])}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
                      >
                        <Play className="w-4 h-4" />
                        <span>服务端询价</span>
                      </button>
                      {selectedNode.enhancedPreviewUrl && (
                        <button
                          type="button"
                          onClick={() => openABCompare(selectedNode.id)}
                          className="px-3 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#3ca374] text-[13px] font-medium cursor-pointer"
                        >
                          <Columns2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Master Node Controls */}
              {selectedNode.kind === "master" && (() => {
                const cfg = selectedNode.config as MasterNodeConfig;
                return (
                  <div className="space-y-3">
                    <label className="block space-y-1">
                      <span className="text-[13px] text-[#98a8a0]">独立精修档位（单独定价，保留原片不可变）</span>
                      <select
                        value={cfg.enhanceMode}
                        onChange={(e) =>
                          updateNodeConfig(selectedNode.id, { enhanceMode: e.target.value as EnhanceMode })
                        }
                        className="w-full rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-2 text-[14px] text-[#f1f4f2]"
                      >
                        <option value="none">仅无损叠化合片（0 支）</option>
                        <option value="1080p_master">合片 + 1080p 7B-Sharp 精修</option>
                        <option value="2k">合片 + 2K 精修</option>
                        <option value="4k">合片 + 4K 精修</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => requestQuoteForNodes([selectedNode.id])}
                      className="w-full py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                    >
                      询价并执行合片
                    </button>
                  </div>
                );
              })()}
            </>
          )}
        </div>
      )}

      {/* TAB 3: RUN HISTORY, RECOVERY & INTEGER LEDGER */}
      {tab === "ledger" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Quota Summary */}
          <div className="p-3.5 rounded-lg bg-[#141a17] border border-[#242f2a] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-semibold text-[#f1f4f2]">{usage.label}</span>
              <span className="text-[13px] text-[#98a8a0]">整数加权毫秒账本</span>
            </div>
            <div className="grid grid-cols-3 gap-2 pt-1 tabular-nums">
              <div>
                <div className="text-[12px] text-[#98a8a0]">可用配额</div>
                <div className="text-[16px] font-semibold text-[#df9e42]">{usage.availableUnitsDisplay} 支</div>
              </div>
              <div>
                <div className="text-[12px] text-[#98a8a0]">在途预占</div>
                <div className="text-[16px] font-semibold text-[#5294d8]">{usage.reservedUnitsDisplay} 支</div>
              </div>
              <div>
                <div className="text-[12px] text-[#98a8a0]">已结算</div>
                <div className="text-[16px] font-semibold text-[#3ca374]">{usage.settledUnitsDisplay} 支</div>
              </div>
            </div>
          </div>

          {/* Recovery & Security Drill Actions */}
          <div className="space-y-2">
            {runs.some((r) => r.status === "unknown") && (
              <button
                type="button"
                onClick={() => void reconcileUnknownRuns()}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>按原幂等键核对并恢复未知状态原单</span>
              </button>
            )}
            <button
              type="button"
              onClick={testCrossTenantMergeGuard}
              className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-[#19201d] border border-[#34433c] text-[#c5d0ca] text-[13px] hover:text-[#f1f4f2] cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4 text-[#3ca374]" />
              <span>演练跨租户合片防串读校验</span>
            </button>
          </div>

          {/* Run Records */}
          <div className="space-y-2">
            <h3 className="text-[14px] font-semibold text-[#f1f4f2]">运行记录（NodeRun 独立历史）</h3>
            {runs.length === 0 ? (
              <p className="text-[13px] text-[#98a8a0]">暂无运行记录。在左侧任意节点点击「询价执行」可体验审批、断网恢复与互斥终态账本。</p>
            ) : (
              runs.slice(0, 12).map((r) => (
                <div key={r.runId} className="p-3 rounded-md bg-[#141a17] border border-[#242f2a] space-y-1 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#f1f4f2]">{r.nodeAlias} · {r.resolvedRoute}</span>
                    <span
                      className={`font-medium ${
                        r.status === "unknown"
                          ? "text-[#df9e42]"
                          : r.status === "succeeded"
                            ? "text-[#3ca374]"
                            : r.status === "failed"
                              ? "text-[#d15b4b]"
                              : "text-[#5294d8]"
                      }`}
                    >
                      {r.status === "unknown" ? "正在核对 (unknown)" : r.status}
                    </span>
                  </div>
                  <div className="text-[#98a8a0] tabular-nums">
                    报价 {r.quotedWeightedMs.toLocaleString()} wms（{formatUnits(r.quotedWeightedMs)} 支）
                    {r.remoteJobId ? ` · ${r.remoteJobId}` : ""}
                  </div>
                  {r.staleReason && (
                    <div className="flex items-center gap-1 text-[#df9e42]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{r.staleReason}</span>
                    </div>
                  )}
                  {r.error && <div className="text-[#d15b4b]">{r.error}</div>}
                </div>
              ))
            )}
          </div>

          {/* Ledger Entries */}
          {ledger.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-[14px] font-semibold text-[#f1f4f2]">互斥终态账本流水（settled XOR released）</h3>
              <div className="space-y-1.5">
                {ledger
                  .slice()
                  .reverse()
                  .slice(0, 12)
                  .map((entry) => (
                    <div
                      key={entry.entryId}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0e1210] border border-[#242f2a] text-[12px] tabular-nums"
                    >
                      <span className="text-[#c5d0ca] truncate">
                        {entry.feeKind} · {entry.phase}
                      </span>
                      <span className="text-[#98a8a0] shrink-0">
                        {entry.weightedMs.toLocaleString()} wms ({formatUnits(entry.weightedMs)} 支)
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
