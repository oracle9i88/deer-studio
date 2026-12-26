import React from "react";
import { formatUnits, type ChaosMode } from "@deer-studio/core";
import { AlertTriangle, CheckCircle2, Lock, X } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

export const ApprovalModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    activeQuote,
    activeQuoteError,
    usage,
    chaosMode,
    setChaosMode,
    confirmApprovalAndSubmit,
  } = useStudioStore();

  if (openModal !== "approval") return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="服务端报价与一次性审批确认"
    >
      <div className="w-full max-w-[600px] max-h-[88vh] flex flex-col rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#df9e42]" />
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              服务端最终路由报价与一次性审批
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            aria-label="关闭"
            className="p-1 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeQuoteError && (
            <div className="p-3.5 rounded-lg bg-[#d15b4b]/15 border border-[#d15b4b]/60 text-[14px] text-[#f2b3a9] flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0 text-[#d15b4b] mt-0.5" />
              <div>{activeQuoteError}</div>
            </div>
          )}

          {activeQuote && (
            <>
              <div className="text-[13px] text-[#98a8a0] tabular-nums flex flex-wrap gap-x-4 gap-y-1">
                <span>报价单号：{activeQuote.quoteId}</span>
                <span>绑定内容版本：r{activeQuote.contentRevision}</span>
                <span>价表：{activeQuote.priceVersion}</span>
              </div>

              <div className="space-y-2.5">
                {activeQuote.items.map((item) => (
                  <div
                    key={item.nodeId}
                    className="p-3.5 rounded-lg bg-[#0e1210] border border-[#242f2a] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[14px] font-semibold text-[#f1f4f2]">
                          {item.nodeTitle}
                        </div>
                        <div className="text-[13px] text-[#98a8a0]">
                          解析路由：{item.resolvedRoute}（{item.resolvedModel}）
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="text-[15px] font-semibold text-[#df9e42]">
                          {formatUnits(item.totalWeightedMs)} 支
                        </div>
                        <div className="text-[12px] text-[#98a8a0]">
                          {item.totalWeightedMs.toLocaleString()} wms
                        </div>
                      </div>
                    </div>

                    {item.routeChanged && item.routeChangeReason && (
                      <div className="px-3 py-2 rounded bg-[#df9e42]/14 border border-[#df9e42]/50 text-[13px] text-[#f6c478] flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>改价提醒：{item.routeChangeReason}</span>
                      </div>
                    )}

                    <div className="pt-1.5 border-t border-[#1e2723] space-y-1">
                      {item.feeBreakdown.map((fee, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between text-[13px] text-[#98a8a0] tabular-nums"
                        >
                          <span>{fee.label}</span>
                          <span>
                            {fee.weightedMs.toLocaleString()} wms（{formatUnits(fee.weightedMs)} 支）
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {/* Total Lock Bar */}
              <div className="p-4 rounded-lg bg-[#161d1a] border border-[#34433c] flex items-center justify-between gap-4 tabular-nums">
                <div>
                  <div className="text-[14px] font-semibold text-[#f1f4f2]">
                    本次审批总额上限（整批精确求和）
                  </div>
                  <div className="text-[13px] text-[#98a8a0]">
                    当前可用 {usage.availableUnitsDisplay} 支 · 失败项按独立预占自动全额释放
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[20px] font-bold text-[#df9e42]">
                    {activeQuote.displayUnits} 支
                  </div>
                  <div className="text-[12px] text-[#98a8a0]">
                    {activeQuote.totalWeightedMs.toLocaleString()} weightedMs
                  </div>
                </div>
              </div>

              {/* M1a Offline Resilience Drill Selector */}
              <label className="block space-y-1.5 pt-1">
                <span className="text-[13px] font-medium text-[#98a8a0]">
                  M1a 本地模拟演练模式（用于验收断网恢复与账本安全）
                </span>
                <select
                  value={chaosMode}
                  onChange={(e) => setChaosMode(e.target.value as ChaosMode)}
                  className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2]"
                >
                  <option value="normal">正常执行并结算（保留不可变原片与精修双产物）</option>
                  <option value="drop_receipt_after_accept">
                    演练：网关已受理但断网丢回执（验证进入 unknown 并找回原单）
                  </option>
                  <option value="partial_batch_fail">
                    演练：批次部分失败（验证成功项复用、失败项单独退额）
                  </option>
                  <option value="enhance_fail_keep_orig">
                    演练：原片成功但精修失败（验证独立结算原片、释放精修费）
                  </option>
                </select>
              </label>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#242f2a] flex items-center justify-end gap-3 bg-[#0e1210]">
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            className="px-4 py-2 rounded-md text-[14px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            取消
          </button>
          {activeQuote && (
            <button
              type="button"
              onClick={() => void confirmApprovalAndSubmit()}
              className="flex items-center gap-1.5 px-5 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>批准并执行（上限 {activeQuote.displayUnits} 支）</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
