import React, { lazy, Suspense, useEffect, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { ABComparatorModal } from "./components/ABComparatorModal";
import { ApprovalModal } from "./components/ApprovalModal";
import { DirectorSidebar } from "./components/DirectorSidebar";
import { EngineConfigModal } from "./components/EngineConfigModal";
import { ExportImportModal } from "./components/ExportImportModal";
import { FeedbackModal } from "./components/FeedbackModal";
import { MobileBottomNav } from "./components/MobileBottomNav";
import { MobileMasterView } from "./components/MobileMasterView";
import { StoryboardView } from "./components/StoryboardView";
import { TopBar } from "./components/TopBar";

const LazyCanvasView = lazy(() => import("./components/CanvasView"));

const CanvasFallback = () => (
  <div className="h-full w-full flex items-center justify-center text-[14px] text-[#98a8a0] bg-[#0b0e0d]">
    正在载入无限画布引擎…
  </div>
);

export const App: React.FC = () => {
  const {
    hydrate,
    viewMode,
    mobileTab,
    selectedNodeId,
    graph,
    toast,
    clearToast,
    openModal,
    tenantId,
    sessionEpoch,
  } = useStudioStore();
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Close mobile inspector drawer whenever tenant switches
  useEffect(() => {
    setMobileInspectorOpen(false);
  }, [tenantId, sessionEpoch]);

  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId);

  return (
    <div className="h-dvh w-screen flex flex-col overflow-hidden bg-[#0b0e0d] text-[#f1f4f2]">
      <TopBar />

      {/* Desktop Split Workspace (>= md) */}
      <main className="hidden md:grid md:grid-cols-[minmax(0,1fr)_370px] flex-1 min-h-0 overflow-hidden">
        <div className="min-w-0 min-h-0 overflow-hidden">
          {viewMode === "storyboard" ? (
            <StoryboardView />
          ) : (
            <Suspense fallback={<CanvasFallback />}>
              <LazyCanvasView />
            </Suspense>
          )}
        </div>
        <div className="min-w-0 min-h-0 overflow-hidden">
          <DirectorSidebar />
        </div>
      </main>

      {/* Mobile Portrait 4-Tab Workspace (< md) */}
      <main className="flex md:hidden flex-1 min-h-0 overflow-hidden">
        {mobileTab === "director" && (
          <div className="w-full h-full">
            <DirectorSidebar forcedTab="director" />
          </div>
        )}
        {mobileTab === "storyboard" && (
          <div className="w-full h-full">
            <StoryboardView />
          </div>
        )}
        {mobileTab === "canvas" && (
          <div className="w-full h-full">
            <Suspense fallback={<CanvasFallback />}>
              <LazyCanvasView />
            </Suspense>
          </div>
        )}
        {mobileTab === "master" && (
          <div className="w-full h-full">
            <MobileMasterView />
          </div>
        )}
      </main>

      {/* Mobile Bottom Clearance Area: shared cleanly by Toast & Inspector Trigger (zero card overlap!) */}
      {(mobileTab === "storyboard" || mobileTab === "canvas") && selectedNode && !mobileInspectorOpen && (
        <div className="md:hidden shrink-0 px-3 py-2 border-t border-[#242f2a] bg-[#0e1210] flex items-center justify-between gap-2">
          <span className="text-[13px] text-[#98a8a0] truncate">
            已选：<strong className="text-[#f1f4f2] font-medium">{selectedNode.title}</strong>
          </span>
          <button
            type="button"
            onClick={() => setMobileInspectorOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#161d1a] border border-[#df9e42]/70 text-[#f1f4f2] text-[13px] font-medium shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#df9e42]" />
            <span>编辑参数</span>
          </button>
        </div>
      )}

      {mobileInspectorOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/70 flex flex-col justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="移动端节点参数抽屉"
        >
          <div className="h-[78dvh] rounded-t-2xl bg-[#101513] border-t border-[#34433c] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-[#242f2a] flex items-center justify-between">
              <span className="text-[15px] font-semibold text-[#f1f4f2]">节点参数编辑</span>
              <button
                type="button"
                onClick={() => setMobileInspectorOpen(false)}
                className="p-1 text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <DirectorSidebar forcedTab="inspector" />
            </div>
          </div>
        </div>
      )}

      <MobileBottomNav />

      {/* Modals: EngineConfigModal conditionally mounted & session-keyed so close/switch/logout destroys drafts! */}
      <ApprovalModal />
      <ABComparatorModal />
      {openModal === "engine" && <EngineConfigModal key={`${tenantId}:${sessionEpoch}`} />}
      <ExportImportModal />
      <FeedbackModal />

      {/* Non-Overlapping Toast Banner (bottom-anchored on BOTH mobile & desktop so it NEVER covers TopBar / 待核对 strip!) */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-[114px] md:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] md:max-w-[540px] px-4 py-2.5 rounded-lg border shadow-xl flex items-center gap-3 text-[13px] ${
            toast.tone === "error"
              ? "bg-[#261412] border-[#d15b4b]/60 text-[#f5c0b8]"
              : toast.tone === "warning"
                ? "bg-[#261e11] border-[#df9e42]/60 text-[#f6d198]"
                : toast.tone === "success"
                  ? "bg-[#12241c] border-[#3ca374]/60 text-[#b7ebd3]"
                  : "bg-[#141a17] border-[#34433c] text-[#f1f4f2]"
          }`}
        >
          <span className="leading-snug">{toast.text}</span>
          <button
            type="button"
            onClick={clearToast}
            aria-label="关闭通知"
            className="text-current opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
