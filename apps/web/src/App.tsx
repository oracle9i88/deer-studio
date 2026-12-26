import React, { lazy, Suspense, useEffect } from "react";
import { X } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { ABComparatorModal } from "./components/ABComparatorModal";
import { ApprovalModal } from "./components/ApprovalModal";
import { DirectorSidebar } from "./components/DirectorSidebar";
import { EngineConfigModal } from "./components/EngineConfigModal";
import { ExportImportModal } from "./components/ExportImportModal";
import { FeedbackModal } from "./components/FeedbackModal";
import { MobileBottomNav } from "./components/MobileBottomNav";
import { StoryboardView } from "./components/StoryboardView";
import { TopBar } from "./components/TopBar";

// Codex perf rule: lazy-load React Flow canvas so mobile storyboard opens immediately without paying canvas bundle cost
const LazyCanvasView = lazy(() => import("./components/CanvasView"));

const CanvasFallback = () => (
  <div className="h-full w-full flex items-center justify-center text-[14px] text-[#98a8a0] bg-[#0b0e0d]">
    正在载入无限画布引擎…
  </div>
);

export const App: React.FC = () => {
  const { hydrate, viewMode, mobileTab, toast, clearToast } = useStudioStore();

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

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
            <DirectorSidebar forcedTab="ledger" />
          </div>
        )}
      </main>

      <MobileBottomNav />

      {/* Modals */}
      <ApprovalModal />
      <ABComparatorModal />
      <EngineConfigModal />
      <ExportImportModal />
      <FeedbackModal />

      {/* Crisp Non-Intrusive Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-[72px] md:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] md:max-w-[540px] px-4 py-2.5 rounded-lg border shadow-xl flex items-center gap-3 text-[13px] ${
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
