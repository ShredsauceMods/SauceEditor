// Drawings for objects that come without a picture or a model (by Gheat1).
const SHAPES: Record<string, string> = {
  lighttower: '<path d="M64 86V34M54 86h20M64 60l-8 26M64 60l8 26" /><path d="M42 14h44v20H42z" fill="#55555b"/><circle cx="52" cy="24" r="4.5" fill="#c9c9cf"/><circle cx="64" cy="24" r="4.5" fill="#c9c9cf"/><circle cx="76" cy="24" r="4.5" fill="#c9c9cf"/>',
  bigcylinder: '<path d="M34 26v44c0 7 13 12 30 12s30-5 30-12V26" fill="#4a4a50"/><ellipse cx="64" cy="26" rx="30" ry="12" fill="#77777e"/>',
  sbox: '<path d="M18 62c22 0 22-30 46-30s24-14 46-14v14c-22 0-22 14-46 14S40 76 18 76z" fill="#55555b"/><path d="M18 62c22 0 22-30 46-30s24-14 46-14" stroke="#8a8a92"/>',
  cbox: '<path d="M22 76c0-34 20-54 42-54s42 20 42 54H92c0-24-13-39-28-39S36 52 36 76z" fill="#55555b"/><path d="M22 76c0-34 20-54 42-54s42 20 42 54" stroke="#8a8a92"/>',
  lightsource: '<circle cx="64" cy="48" r="13" fill="#c9c9cf"/><path d="M64 14v10M64 72v10M30 48h10M88 48h10M40 24l7 7M81 65l7 7M88 24l-7 7M47 65l-7 7"/>',
  shinylightcube: '<path d="M64 16l28 15v32L64 79 36 63V31z" fill="#8a8a92"/><path d="M64 16l28 15-28 15-28-15z" fill="#c9c9cf"/><path d="M64 46v33"/>',
};
export function drawing(prefab: string): string | null {
  const inner = SHAPES[prefab.split("/").pop() ?? ""];
  if (!inner) return null;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 96" fill="none" stroke="#8a8a92" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">${inner}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
