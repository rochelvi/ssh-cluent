let seq = 0;

function svg(top: string, bottom: string, id: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" aria-hidden="true">
  <defs>
    <linearGradient id="bg${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#282726"/><stop offset="1" stop-color="#100F0F"/></linearGradient>
    <linearGradient id="fg${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
  </defs>
  <rect x="48" y="48" width="928" height="928" rx="216" fill="url(#bg${id})"/>
  <rect x="48.5" y="48.5" width="927" height="927" rx="215.5" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="3"/>
  <path d="M316 356 L476 512 L316 668" fill="none" stroke="url(#fg${id})" stroke-width="84" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M556 668 H716" fill="none" stroke="url(#fg${id})" stroke-width="84" stroke-linecap="round"/>
</svg>`;
}

/** Inline app logo whose glyph follows the global accent color (CSS variable --a400). */
export function createLogo(className: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  el.innerHTML = svg("color-mix(in srgb, var(--a400) 70%, white)", "var(--a400)", String(seq++));
  return el;
}

function currentAccent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--a400").trim() || "#4385BE";
}

function mix(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (255 - c) * amount));
  return "#" + ch.map((c) => c.toString(16).padStart(2, "0")).join("");
}

/** Renders the logo in the current accent to PNG bytes (for the window / taskbar icon). */
export async function renderLogoPng(size = 256): Promise<Uint8Array> {
  const accent = currentAccent();
  const markup = svg(mix(accent, 0.3), accent, "w");
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  canvas.getContext("2d")!.drawImage(img, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("png");
  return new Uint8Array(await blob.arrayBuffer());
}
