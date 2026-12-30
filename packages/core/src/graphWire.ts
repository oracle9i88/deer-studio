import { z } from "zod";

/** Upper bounds that keep a single BFF request from exhausting server memory or CPU. */
export const MAX_WIRE_GRAPH_NODES = 2000;
export const MAX_WIRE_GRAPH_EDGES = 8000;
export const MAX_WIRE_TIMELINE_CLIPS = 1000;

const wireNodeSchema = z.looseObject({
  id: z.string().min(1).max(120),
  kind: z.enum(["asset", "script", "camera", "image", "video", "master"]),
  alias: z.string().max(200),
  title: z.string().max(400),
  config: z.record(z.string(), z.unknown()),
});

const wireEdgeSchema = z.looseObject({
  id: z.string().min(1).max(160),
  source: z.string().min(1).max(120),
  target: z.string().min(1).max(120),
});

const wireClipSchema = z.looseObject({
  clipId: z.string().min(1).max(120),
  sourceNodeId: z.string().min(1).max(120),
  trimStartSec: z.number(),
  trimEndSec: z.number(),
});

const wireAudioTrackSchema = z.looseObject({
  startSec: z.number(),
  volume: z.number(),
});

/**
 * Structural validation for canvas graphs posted to the BFF (`/api/quote`, `/api/batches`).
 *
 * It checks only the shape of the fields the server reads (so malformed bodies get a 400
 * instead of crashing the ledger with a 500). Unknown fields pass through unchanged, and
 * value-range rules stay in the pricing/ledger code, so newer clients keep working.
 */
export const canvasGraphWireSchema = z.looseObject({
  projectId: z.string().min(1).max(200),
  contentRevision: z.number().int().nonnegative(),
  nodes: z.array(wireNodeSchema).max(MAX_WIRE_GRAPH_NODES),
  edges: z.array(wireEdgeSchema).max(MAX_WIRE_GRAPH_EDGES),
  timeline: z.looseObject({
    clips: z.array(wireClipSchema).max(MAX_WIRE_TIMELINE_CLIPS),
    audioTrack: wireAudioTrackSchema.nullable().optional(),
  }),
});
