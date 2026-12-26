import React from "react";
import { Film, GitBranch, MessageSquareText, Sparkles } from "lucide-react";
import { isCustomerBetaMode } from "@/lib/appMode";
import { useStudioStore, type MobileTab } from "@/store/useStudioStore";

export const MobileBottomNav: React.FC = () => {
  const { mobileTab, setMobileTab } = useStudioStore();
  const customerBeta = isCustomerBetaMode();

  const items: Array<{ id: MobileTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: "director", label: "导演", icon: MessageSquareText },
    { id: "storyboard", label: "分镜", icon: Film },
    { id: "canvas", label: "画布", icon: GitBranch },
    { id: "master", label: customerBeta ? "精修与导出" : "精修与账单", icon: Sparkles },
  ];

  return (
    <nav
      aria-label="移动端主导航"
      className="md:hidden min-h-[58px] shrink-0 border-t border-[#242f2a] bg-[#101513] grid grid-cols-4 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = mobileTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => setMobileTab(item.id)}
            className={`flex flex-col items-center justify-center gap-1 py-1 text-[12px] sm:text-[13px] font-medium transition-colors duration-150 cursor-pointer ${
              active ? "text-[#df9e42]" : "text-[#98a8a0]"
            }`}
          >
            <Icon className="w-[18px] h-[18px]" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
};
