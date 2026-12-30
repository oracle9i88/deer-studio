import React, { memo, useCallback, useEffect, useMemo } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import type {
  CanvasNode,
  ImageNodeConfig,
  StudioNodeKind,
  TargetHandle,
  VideoNodeConfig,
} from "@deer-studio/core";
import { Columns2, Edit3, Play, Plus } from "lucide-react";
import { isCustomerBetaMode } from "@/lib/appMode";
import { useStudioStore } from "@/store/useStudioStore";

interface StudioFlowNodeData extends Record<string, unknown> {
  node: CanvasNode;
  resolvedPreviewUrl?: string;
  hasCompare: boolean;
  customerBeta: boolean;
  runStatus?: string;
  stale?: boolean;
  onGenerate: (nodeId: string) => void;
  onEdit: (nodeId: string) => void;
  onReconcile: () => void;
  onCompare: (nodeId: string) => void;
}

const KIND_LABELS: Record<StudioNodeKind, string> = {
  asset: "素材",
  script: "剧本",
  camera: "摄影机",
  image: "高清画面",
  video: "H3 视频",
  master: "母带合片",
};

const StudioNodeCard = memo(({ data, selected }: NodeProps<Node<StudioFlowNodeData>>) => {
  const { node, resolvedPreviewUrl, hasCompare, customerBeta, runStatus, stale, onGenerate, onEdit, onReconcile, onCompare } = data;
  const canExecute = node.kind === "image" || node.kind === "video" || node.kind === "master";
  const isPending = runStatus === "unknown" || runStatus === "submitting" || runStatus === "running";

  const statusTone =
    runStatus === "unknown"
      ? "border-[#df9e42]"
      : runStatus === "failed"
        ? "border-[#d15b4b]"
        : runStatus === "running" || runStatus === "submitting"
          ? "border-[#5294d8]"
          : runStatus === "succeeded"
            ? "border-[#3ca374]"
            : "border-[#242f2a]";

  const metaLine =
    node.kind === "video"
      ? `${(node.config as VideoNodeConfig).seconds}s · ${(node.config as VideoNodeConfig).resolution} · ${(node.config as VideoNodeConfig).requestedTier}`
      : node.kind === "image"
        ? `${(node.config as ImageNodeConfig).ratio}${(node.config as ImageNodeConfig).isGrid ? " · 2×2 宫格" : ""}`
        : node.alias;

  return (
    <div
      className={`w-[260px] rounded-lg bg-[#121715] border transition-[border-color] duration-150 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ${
        selected ? "border-[#df9e42]" : statusTone
      }`}
    >
      {node.kind === "image" && (
        <>
          <Handle type="target" position={Position.Left} id="prompt" style={{ top: "28%" }} title="提示词输入" />
          <Handle type="target" position={Position.Left} id="camera" style={{ top: "52%" }} title="摄影机参数" />
          <Handle type="target" position={Position.Left} id="reference" style={{ top: "76%" }} title="参考图" />
        </>
      )}
      {node.kind === "video" && (
        <>
          <Handle type="target" position={Position.Left} id="firstFrame" style={{ top: "18%" }} title="首帧 (I2V / F0-Pin)" />
          <Handle type="target" position={Position.Left} id="lastFrame" style={{ top: "36%" }} title="尾帧 (FL2VA)" />
          <Handle type="target" position={Position.Left} id="reference" style={{ top: "54%" }} title="多主体参考 (v1.7.0 Ref2VA)" />
          <Handle type="target" position={Position.Left} id="camera" style={{ top: "72%" }} title="摄影机参数" />
          <Handle type="target" position={Position.Left} id="sourceAudio" style={{ top: "88%" }} title="锁定源音频" />
        </>
      )}
      {node.kind === "master" && (
        <>
          <Handle type="target" position={Position.Left} id="clips" style={{ top: "38%" }} title="视频片段" />
          <Handle type="target" position={Position.Left} id="music" style={{ top: "68%" }} title="单轨配乐" />
        </>
      )}

      <div className="px-3 py-2 border-b border-[#242f2a] flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#f1f4f2] truncate">{node.title}</span>
        <span className="text-[12px] text-[#98a8a0] shrink-0">{KIND_LABELS[node.kind]}</span>
      </div>

      {resolvedPreviewUrl && (
        <div className="aspect-video bg-[#0b0e0d] border-b border-[#242f2a]">
          <img src={resolvedPreviewUrl} alt={node.title} className="w-full h-full object-cover" draggable={false} />
        </div>
      )}

      <div className="px-3 py-2 flex items-center justify-between gap-2">
        <span className="text-[12px] text-[#98a8a0] truncate tabular-nums">
          {stale ? "上游已改 · 待重算" : runStatus === "unknown" ? "待核对 (unknown)" : metaLine}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {hasCompare && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCompare(node.id);
              }}
              className="text-[#3ca374] hover:text-[#5cc294] cursor-pointer"
              title="原片 vs 精修 A/B 对比"
            >
              <Columns2 className="w-3.5 h-3.5" />
            </button>
          )}
          {canExecute && (
            customerBeta ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(node.id);
                }}
                className="flex items-center gap-1 text-[12px] font-semibold text-[#df9e42] hover:text-[#f3ba64] cursor-pointer"
              >
                <Edit3 className="w-3 h-3" />
                <span>编辑</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isPending) onReconcile();
                  else onGenerate(node.id);
                }}
                className="flex items-center gap-1 text-[12px] font-semibold text-[#df9e42] hover:text-[#f3ba64] cursor-pointer"
              >
                <Play className="w-3 h-3" />
                <span>{runStatus === "unknown" ? "核对原单" : isPending ? "执行中" : "生成"}</span>
              </button>
            )
          )}
        </div>
      </div>

      {node.kind !== "master" && <Handle type="source" position={Position.Right} id="out" />}
    </div>
  );
});

const NODE_TYPES = { studioNode: StudioNodeCard };

export const CanvasView: React.FC = () => {
  const {
    graph,
    resolvedAssetUrls,
    runs,
    selectedNodeId,
    selectNode,
    openNodeEditor,
    moveNodePosition,
    connectNodes,
    addQuickNode,
    generateNodes,
    reconcilePendingRuns,
    openABCompare,
  } = useStudioStore();
  const customerBeta = isCustomerBetaMode();

  const onGenerate = useCallback((id: string) => void generateNodes([id]), [generateNodes]);
  const onEdit = useCallback((id: string) => openNodeEditor(id), [openNodeEditor]);
  const onReconcile = useCallback(() => void reconcilePendingRuns(true), [reconcilePendingRuns]);
  const onCompare = useCallback((id: string) => openABCompare(id, customerBeta), [openABCompare, customerBeta]);

  const syncedNodes: Node<StudioFlowNodeData>[] = useMemo(
    () =>
      graph.nodes.map((n) => {
        const latest = runs.find((r) => r.nodeId === n.id && r.projectId === graph.projectId);
        const resolvedPreviewUrl = (n.previewUrl && resolvedAssetUrls[n.previewUrl]) || n.previewUrl;
        const hasCompare = Boolean(
          n.enhancedPreviewUrl || (latest?.artifactIds.orig && latest?.artifactIds.enhanced),
        );
        return {
          id: n.id,
          type: "studioNode",
          position: n.position,
          selected: selectedNodeId === n.id,
          data: {
            node: n,
            resolvedPreviewUrl,
            hasCompare,
            customerBeta,
            runStatus: customerBeta ? undefined : latest?.status,
            stale: customerBeta ? false : Boolean(latest?.staleReason),
            onGenerate,
            onEdit,
            onReconcile,
            onCompare,
          },
        };
      }),
    [graph.nodes, graph.projectId, resolvedAssetUrls, runs, selectedNodeId, customerBeta, onGenerate, onEdit, onReconcile, onCompare],
  );

  // Smooth local React Flow node state so dragging tracks pointer smoothly frame-by-frame,
  // while committing position to Zustand & IndexedDB ONCE on drag stop (Codex Round-1 UX fix!).
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<StudioFlowNodeData>>(syncedNodes);

  useEffect(() => {
    setNodes(syncedNodes);
  }, [syncedNodes, setNodes]);

  const flowEdges: Edge[] = useMemo(
    () =>
      graph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        targetHandle: e.targetHandle,
        label:
          e.targetHandle === "firstFrame"
            ? "首帧"
            : e.targetHandle === "lastFrame"
              ? "尾帧"
              : e.targetHandle === "camera"
                ? "机位"
                : e.targetHandle === "reference"
                  ? "参考"
                  : undefined,
        labelStyle: { fill: "#98a8a0", fontSize: 11 },
        labelBgStyle: { fill: "#0b0e0d", fillOpacity: 0.9 },
      })),
    [graph.edges],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      const targetHandle = (conn.targetHandle ?? "reference") as TargetHandle;
      connectNodes(conn.source, conn.target, targetHandle);
    },
    [connectNodes],
  );

  return (
    <div className="relative h-full w-full bg-[#0b0e0d]">
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 bg-[#121715]/95 border border-[#242f2a] rounded-lg px-2 py-1.5 max-w-[calc(100%-24px)]">
        {(["script", "camera", "image", "video", "master", "asset"] as StudioNodeKind[]).map((kind) => (
          <button
            key={kind}
            type="button"
            onClick={() => addQuickNode(kind)}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[13px] text-[#c5d0ca] hover:text-[#f1f4f2] hover:bg-[#1e2723] transition-colors duration-150 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#df9e42]" />
            <span>{KIND_LABELS[kind]}</span>
          </button>
        ))}
      </div>

      <div className="absolute bottom-3 left-3 z-10 px-2.5 py-1 rounded-md bg-[#121715]/90 border border-[#242f2a] text-[12px] text-[#98a8a0] tabular-nums pointer-events-none">
        {customerBeta
          ? `内容版本 r${graph.contentRevision} · 排版已自动保存`
          : `内容版本 r${graph.contentRevision} · 排版版本 L${graph.layoutRevision}（拖动不影响已生成结果）`}
      </div>

      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        minZoom={0.22}
        maxZoom={1.6}
        fitView
        fitViewOptions={{ padding: 0.14 }}
        onNodeClick={(_evt, n) => selectNode(n.id)}
        onNodeDragStop={(_evt, n) => moveNodePosition(n.id, n.position)}
        onConnect={handleConnect}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#25302b" />
        <Controls position="bottom-right" />
        <MiniMap
          position="bottom-left"
          className="!hidden xl:!block !bottom-12 !left-3"
          style={{ width: 148, height: 92 }}
          nodeColor={(n) => (n.selected ? "#df9e42" : "#2a3731")}
          maskColor="rgba(11, 14, 13, 0.72)"
        />
      </ReactFlow>
    </div>
  );
};

export default CanvasView;
