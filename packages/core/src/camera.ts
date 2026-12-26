import type { CameraNodeConfig } from "./schema";

export interface CameraPresetOption {
  value: string;
  label: string;
  promptFragment: string;
}

export const CAMERA_BODIES: CameraPresetOption[] = [
  { value: "arri_alexa_35", label: "ARRI Alexa 35 电影机", promptFragment: "shot on ARRI Alexa 35, natural cinema color science" },
  { value: "kodak_5219", label: "35mm 柯达 5219 胶片", promptFragment: "shot on 35mm Kodak Vision3 5219 film, subtle organic grain" },
  { value: "clay_miniature", label: "定格黏土棚拍微缩", promptFragment: "stop-motion handmade clay miniature photography, studio macro softbox" },
  { value: "anime_cel", label: "影院级赛璐璐动画", promptFragment: "theatrical hand-painted cel animation, crisp lineart, layered lighting" },
  { value: "red_v_raptor", label: "RED V-Raptor 锐利数字", promptFragment: "shot on RED V-Raptor 8K, crisp high-contrast micro detail" },
];

export const CAMERA_FOCAL_LENGTHS: CameraPresetOption[] = [
  { value: "24mm", label: "24mm 广角空间", promptFragment: "24mm wide-angle lens, expansive spatial depth" },
  { value: "35mm", label: "35mm 叙事电影", promptFragment: "35mm cinematic narrative lens" },
  { value: "50mm", label: "50mm 标准人眼", promptFragment: "50mm prime lens, natural perspective" },
  { value: "85mm", label: "85mm 肖像特写", promptFragment: "85mm portrait telephoto lens, gentle background compression" },
];

export const CAMERA_APERTURES: CameraPresetOption[] = [
  { value: "f/1.4", label: "f/1.4 奶油虚化", promptFragment: "shallow depth of field f/1.4, creamy bokeh" },
  { value: "f/2.8", label: "f/2.8 电影均衡", promptFragment: "balanced cinema depth of field f/2.8" },
  { value: "f/8", label: "f/8 全局锐利", promptFragment: "deep depth of field f/8, crisp front-to-back focus" },
];

export const CAMERA_FRAMINGS: CameraPresetOption[] = [
  { value: "establishing", label: "大远景建立镜头", promptFragment: "wide establishing shot" },
  { value: "medium", label: "中景叙事", promptFragment: "medium narrative shot" },
  { value: "closeup", label: "近景特写", promptFragment: "intimate close-up shot" },
  { value: "overhead", label: "顶拍微缩俯视", promptFragment: "high-angle tabletop miniature view" },
];

export const CAMERA_MOVEMENTS: CameraPresetOption[] = [
  { value: "static", label: "三脚架固定机位", promptFragment: "locked-off static tripod camera, zero camera shake" },
  { value: "push_in", label: "缓慢推镜 (Push-in)", promptFragment: "slow smooth dolly push-in" },
  { value: "tracking", label: "横移跟拍 (Tracking)", promptFragment: "smooth lateral tracking shot" },
  { value: "orbit", label: "低速环绕 (Orbit)", promptFragment: "gentle slow orbital camera arc" },
];

export const CAMERA_LIGHTINGS: CameraPresetOption[] = [
  { value: "warm_studio", label: "温暖棚拍柔光", promptFragment: "warm softbox key light, gentle rim highlights" },
  { value: "golden_hour", label: "黄金时刻逆光", promptFragment: "golden hour backlit glow, warm atmospheric haze" },
  { value: "snow_night", label: "雪夜烛光冷暖对撞", promptFragment: "cool moonlight window contrast with warm candlelight glow" },
  { value: "neon_rain", label: "雨夜霓虹冷峻", promptFragment: "moody neon rain reflections, crisp wet specular highlights" },
];

export const DEFAULT_CAMERA_CONFIG: CameraNodeConfig = {
  body: "clay_miniature",
  lens: "Zeiss Ultra Prime",
  focalLength: "35mm",
  aperture: "f/2.8",
  framing: "medium",
  movement: "static",
  lighting: "warm_studio",
  customSuffix: "",
};

function findFragment(list: CameraPresetOption[], val: string): string {
  return list.find((item) => item.value === val)?.promptFragment ?? val;
}

/**
 * Pure, deterministic compiler that turns a CameraNodeConfig into an editable
 * prompt suggestion preview before any generation is submitted.
 */
export function compileCameraPrompt(config: CameraNodeConfig): {
  summaryZh: string;
  promptEn: string;
} {
  const bodyOpt = CAMERA_BODIES.find((i) => i.value === config.body);
  const focalOpt = CAMERA_FOCAL_LENGTHS.find((i) => i.value === config.focalLength);
  const apertureOpt = CAMERA_APERTURES.find((i) => i.value === config.aperture);
  const framingOpt = CAMERA_FRAMINGS.find((i) => i.value === config.framing);
  const moveOpt = CAMERA_MOVEMENTS.find((i) => i.value === config.movement);
  const lightOpt = CAMERA_LIGHTINGS.find((i) => i.value === config.lighting);

  const summaryZh = [
    bodyOpt?.label ?? config.body,
    focalOpt?.label ?? config.focalLength,
    apertureOpt?.label ?? config.aperture,
    framingOpt?.label ?? config.framing,
    moveOpt?.label ?? config.movement,
    lightOpt?.label ?? config.lighting,
  ]
    .filter(Boolean)
    .join(" · ");

  const parts = [
    findFragment(CAMERA_FRAMINGS, config.framing),
    findFragment(CAMERA_BODIES, config.body),
    config.lens ? `${config.lens} optics` : "",
    findFragment(CAMERA_FOCAL_LENGTHS, config.focalLength),
    findFragment(CAMERA_APERTURES, config.aperture),
    findFragment(CAMERA_MOVEMENTS, config.movement),
    findFragment(CAMERA_LIGHTINGS, config.lighting),
    config.customSuffix.trim(),
  ].filter(Boolean);

  return {
    summaryZh,
    promptEn: parts.join(", "),
  };
}
