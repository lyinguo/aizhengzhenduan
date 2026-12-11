/** Numeric measurements and protocol values must retain their units and exact text. */
export function isTechnicalDisplayValue(text: string): boolean {
  if (/^(?:rgb|rgba|cpu|cuda|rocm|mps|mask|classes|heatmap|pytorch|torch|torchvision|tensorflow|onnx|onnxruntime|numpy|safetensors|timm|float16|float32|bfloat16|image-to-image)$/i.test(text.trim())) return true
  return /\d/.test(text) && /^(?:ROI\s+)?(?:\d+(?:[.,]\d+)*(?:e[-+]?\d+)?|[+\-−×x.·:()/%\s²³→]|µm|μm|um|mm|cm|px|ms|sec|s|mpp)+$/iu.test(text.trim())
}

/** A license field is a legal/technical identifier, not prose for machine translation. */
export function licenseDisplayValue(value: string | null | undefined, translate: (text: string) => string): string {
  if (!value || /^(?:license\s+)?(?:unspecified|unknown|not specified|none|n\/a)$/i.test(value.trim())) return translate('未声明许可证')
  return value
}
