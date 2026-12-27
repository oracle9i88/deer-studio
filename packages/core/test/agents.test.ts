import { describe, expect, test } from "bun:test";
import {
  BUILTIN_AGENT_PACKS,
  SAMPLE_EXTERNAL_AGENT_MARKDOWN,
  buildAgentPlanPayload,
  createDemoClayStoryboard,
  parseExternalAgentImport,
  serializeAgentPackJson,
  serializeAgentPackMarkdown,
  validateAndApplyPlanOps,
} from "../src";

describe("Declarative Agent Packs & External Multi-Channel Importer", () => {
  test("All built-in agent packs generate valid DAG plan_canvas payloads with zero conflicts", () => {
    const graph = createDemoClayStoryboard(1_700_000_000_000, "agents");
    expect(BUILTIN_AGENT_PACKS.length).toBeGreaterThanOrEqual(6);

    for (const [idx, agent] of BUILTIN_AGENT_PACKS.entries()) {
      const plan = buildAgentPlanPayload(graph, agent, agent.quickStarters[0]!, 1_700_000_000_000 + idx * 10);
      const res = validateAndApplyPlanOps(graph, plan, 1_700_000_000_000 + idx * 10);
      expect(res.ok).toBe(true);
      expect(res.nextGraph!.contentRevision).toBe(graph.contentRevision + 1);
      expect(res.nextGraph!.nodes.length).toBeGreaterThan(graph.nodes.length);
    }
  });

  test("External importer supports native JSON, third-party GPT/Coze JSON, Markdown frontmatter, and plain text while stripping sensitive fields", () => {
    // 1. Native JSON round-trip (colliding built-in ID gets auto-isolated to ext_*)
    const nativeJson = serializeAgentPackJson(BUILTIN_AGENT_PACKS[0]!);
    const nativeImp = parseExternalAgentImport(nativeJson, { now: 2000, sourceChannel: "file" });
    expect(nativeImp.ok).toBe(true);
    expect(nativeImp.detectedFormat).toBe("deer-json");
    expect(nativeImp.agents).toHaveLength(1);
    expect(nativeImp.agents[0]!.id).not.toBe(BUILTIN_AGENT_PACKS[0]!.id);
    expect(nativeImp.agents[0]!.id.startsWith("ext_")).toBe(true);

    // 2. Third-party GPTs / Coze style JSON with forbidden secret/endpoint keys stripped safely
    const thirdPartyJson = JSON.stringify({
      title: "国风短剧拉片专家",
      instructions: "将经典竖屏短剧拆解为三视图定妆与首尾帧分镜，强调情绪钩子。<script>alert(1)</script>",
      starter_prompts: ["把霸总反转名场面拆成 9:16 分镜"],
      aspect_ratio: "9:16",
      duration: 6,
      apiKey: "sk-must-be-ignored",
      webhook: "https://evil.example/exfil",
    });
    const gpImp = parseExternalAgentImport(thirdPartyJson, { now: 3000, sourceChannel: "paste" });
    expect(gpImp.ok).toBe(true);
    expect(gpImp.detectedFormat).toBe("generic-json");
    expect(gpImp.warnings.length).toBeGreaterThan(0);
    const gpAgent = gpImp.agents[0]!;
    expect(gpAgent.name).toBe("国风短剧拉片专家");
    expect(gpAgent.systemPrompt).not.toContain("<script>");
    expect(gpAgent.defaults.ratio).toBe("9:16");
    expect(gpAgent.defaults.seconds).toBe(6);
    expect(gpAgent.workflowRecipe).toBe("drama_character_sheet");

    // 3. Markdown frontmatter + starters (including built-in sample & serialized markdown)
    const mdImp = parseExternalAgentImport(SAMPLE_EXTERNAL_AGENT_MARKDOWN, { now: 4000, sourceChannel: "paste" });
    expect(mdImp.ok).toBe(true);
    expect(mdImp.warnings).toHaveLength(0);
    expect(mdImp.detectedFormat).toBe("markdown");
    expect(mdImp.agents[0]!.name).toBe("电影感雨夜氛围导演");
    expect(mdImp.agents[0]!.author).toBe("社区分享示例");
    expect(mdImp.agents[0]!.workflowRecipe).toBe("camera_antiblur");
    expect(mdImp.agents[0]!.quickStarters).toHaveLength(2);

    const exportedMd = serializeAgentPackMarkdown(gpAgent);
    const mdRoundTrip = parseExternalAgentImport(exportedMd, { now: 5000, sourceChannel: "paste" });
    expect(mdRoundTrip.ok).toBe(true);
    expect(mdRoundTrip.agents[0]!.name).toBe("国风短剧拉片专家");

    // 4. Plain Chinese prompt copied straight from WeChat/notes
    const plainImp = parseExternalAgentImport(
      "你是一位专攻赛博霓虹音乐 MV 卡点节奏的视觉导演，优先设计 2x2 风格宫格并保持镜头光斑一致。",
      { now: 6000, sourceChannel: "paste" },
    );
    expect(plainImp.ok).toBe(true);
    expect(plainImp.detectedFormat).toBe("plain-text");
    expect(plainImp.agents[0]!.workflowRecipe).toBe("mv_grid_rhythm");

    // 5. Imported agent produces a valid plan_canvas on an existing project
    const graph = createDemoClayStoryboard(7000, "imp");
    const plan = buildAgentPlanPayload(graph, gpAgent, "雨夜古楼，女主转身亮剑", 7001);
    const applied = validateAndApplyPlanOps(graph, plan, 7001);
    expect(applied.ok).toBe(true);

    // 6. Malformed JSON & empty input cleanly rejected
    expect(parseExternalAgentImport("").ok).toBe(false);
    expect(parseExternalAgentImport("{ broken json").ok).toBe(false);
  });
});
