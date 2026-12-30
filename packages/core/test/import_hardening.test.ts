import { describe, expect, test } from "bun:test";
import JSZip from "jszip";
import {
  canvasGraphWireSchema,
  createBlankStoryboard,
  createDemoClayStoryboard,
  exportFullProjectZip,
  exportManifestJson,
  importFullProjectZip,
  importManifestJson,
  isLocalPreviewUrl,
  MAX_IMPORT_MANIFEST_BYTES,
  readZipEntryCapped,
} from "../src";

/** Rewrites every central-directory "uncompressed size" field so the archive under-reports its sizes. */
function forgeCentralDirectorySizes(zipBytes: Uint8Array, fakeSize: number): Uint8Array {
  const out = new Uint8Array(zipBytes);
  const view = new DataView(out.buffer);
  for (let i = 0; i + 46 <= out.length; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 24, fakeSize, true);
    }
  }
  return out;
}

describe("Import hardening: untrusted .deer.json / .deer.zip", () => {
  test("keeps local preview URLs and strips remote / script / data URLs on import", () => {
    const graph = createDemoClayStoryboard(1000);
    graph.nodes[0]!.previewUrl = "https://tracker.example.com/pixel.gif?u=1";
    graph.nodes[1]!.previewUrl = "javascript:alert(1)";
    graph.nodes[2]!.previewUrl = "//cdn.example.com/a.jpg";
    graph.nodes[3]!.previewUrl = "data:image/png;base64,AAAA";
    graph.nodes[4]!.previewUrl = "/samples/../../etc/passwd";
    graph.nodes[5]!.previewUrl = "asset://cas_tenant_alpha_abc123";
    graph.nodes[5]!.enhancedPreviewUrl = "http://192.168.0.1/x.jpg";
    graph.nodes[6]!.previewUrl = "/samples/shot_01_cottage.jpg";

    const res = importManifestJson(exportManifestJson(graph, []), 2000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const nodes = res.data.graph.nodes;
    for (let i = 0; i <= 4; i++) {
      expect(nodes[i]!.previewUrl).toBeUndefined();
    }
    expect(nodes[5]!.previewUrl).toBe("asset://cas_tenant_alpha_abc123");
    expect(nodes[5]!.enhancedPreviewUrl).toBeUndefined();
    expect(nodes[6]!.previewUrl).toBe("/samples/shot_01_cottage.jpg");

    // Every preview URL the bundled demo ships with must survive import untouched.
    const demo = createDemoClayStoryboard(1000);
    for (const n of demo.nodes) {
      if (n.previewUrl) expect(isLocalPreviewUrl(n.previewUrl)).toBe(true);
      if (n.enhancedPreviewUrl) expect(isLocalPreviewUrl(n.enhancedPreviewUrl)).toBe(true);
    }
  });

  test("rejects a manifest.json decompression bomb before inflating it fully", async () => {
    const zip = new JSZip();
    // ~9 MiB of spaces compresses to a few KB but exceeds the 8 MiB manifest cap once inflated.
    zip.file("manifest.json", " ".repeat(MAX_IMPORT_MANIFEST_BYTES + 1024 * 1024));
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    expect(bytes.byteLength).toBeLessThan(256 * 1024);

    const res = await importFullProjectZip(bytes, 3000);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("8 MB");
  });

  test("capped reader stops at the limit, even when ZIP headers lie about the uncompressed size", async () => {
    const big = new Uint8Array(4 * 1024 * 1024); // 4 MiB of zeros -> a few KB compressed
    const zip = new JSZip();
    zip.file("assets/bomb.bin", big);
    zip.file("assets/small.bin", new Uint8Array([1, 2, 3]));
    const honest = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });

    // Honest headers: rejected up front from the declared size.
    const honestZip = await JSZip.loadAsync(honest);
    expect(await readZipEntryCapped(honestZip.file("assets/bomb.bin")!, 1024 * 1024)).toBeNull();

    // Forged headers claim 16 bytes: the declared-size check passes, real inflated bytes still trip the cap.
    const forgedZip = await JSZip.loadAsync(forgeCentralDirectorySizes(honest, 16));
    expect(await readZipEntryCapped(forgedZip.file("assets/bomb.bin")!, 1024 * 1024)).toBeNull();

    // Entries within the cap come back byte-for-byte.
    expect(await readZipEntryCapped(honestZip.file("assets/small.bin")!, 1024)).toEqual(new Uint8Array([1, 2, 3]));
    expect(await readZipEntryCapped(honestZip.file("assets/bomb.bin")!, big.byteLength)).toEqual(big);
  });

  test("a normal full bundle still round-trips through the capped reader", async () => {
    const graph = createDemoClayStoryboard(1000);
    const imageBytes = new Uint8Array(64 * 1024).map((_, i) => i % 251);
    const zipBytes = await exportFullProjectZip({
      graph,
      assetPayloads: [
        {
          meta: {
            artifactId: "art_roundtrip_1",
            ownerTenantId: "tenant_alpha",
            variant: "orig",
            mediaKind: "image",
            mimeType: "image/png",
            fileName: "a.png",
            bytes: imageBytes.byteLength,
            sha256: "",
            pinned: true,
            createdAt: 1000,
          },
          bytes: imageBytes,
        },
      ],
      now: 1000,
    });
    const res = await importFullProjectZip(zipBytes, 4000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.restoredAssets).toHaveLength(1);
    expect(res.data.restoredAssets[0]!.bytes).toEqual(imageBytes);
    expect(res.data.graph.nodes.length).toBe(graph.nodes.length);
  });

  test("BFF wire schema accepts real client graphs and rejects malformed ones", () => {
    expect(canvasGraphWireSchema.safeParse(createDemoClayStoryboard(1000)).success).toBe(true);
    expect(canvasGraphWireSchema.safeParse(createBlankStoryboard("空白", 1000)).success).toBe(true);

    // Unknown fields pass through so newer clients keep working.
    const withExtra = { ...createDemoClayStoryboard(1000), futureField: { a: 1 } };
    const parsed = canvasGraphWireSchema.safeParse(withExtra);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect((parsed.data as Record<string, unknown>).futureField).toEqual({ a: 1 });

    for (const bad of [
      {},
      { ...createDemoClayStoryboard(1000), nodes: "x" },
      { ...createDemoClayStoryboard(1000), timeline: undefined },
      { ...createDemoClayStoryboard(1000), nodes: [{ id: "n1", kind: "image" }] },
    ]) {
      expect(canvasGraphWireSchema.safeParse(bad).success).toBe(false);
    }
  });
});
