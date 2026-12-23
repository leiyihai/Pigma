// Mirrors Ligma's Figma theme sync (see THEME_JS in tabs.rs and dist/prompt.html)
// without injecting inline <style> or remote font stylesheets, preserving strict CSP.

export const THEME_VARS = {
  '--bg': 'bg',
  '--bg-secondary': 'bgSecondary',
  '--bg-tertiary': 'bgTertiary',
  '--border': 'border',
  '--text': 'text',
  '--text-secondary': 'textSecondary',
  '--text-tertiary': 'textTertiary',
  '--brand': 'brand',
  '--menu': 'menu',
  '--menu-selected': 'menuSelected',
  '--menu-text': 'menuText',
  '--menu-text-secondary': 'menuTextSecondary',
  '--menu-border': 'menuBorder',
};

export function parseCssColorLuminance(color) {
  const raw = String(color ?? '').trim();
  if (!raw) return null;

  let r;
  let g;
  let b;
  const hex6 = /^#([0-9a-f]{6})$/i.exec(raw);
  const hex3 = /^#([0-9a-f]{3})$/i.exec(raw);
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(raw);

  if (hex6) {
    const h = hex6[1];
    r = Number.parseInt(h.slice(0, 2), 16) / 255;
    g = Number.parseInt(h.slice(2, 4), 16) / 255;
    b = Number.parseInt(h.slice(4, 6), 16) / 255;
  } else if (hex3) {
    const h = hex3[1];
    r = Number.parseInt(h[0] + h[0], 16) / 255;
    g = Number.parseInt(h[1] + h[1], 16) / 255;
    b = Number.parseInt(h[2] + h[2], 16) / 255;
  } else if (rgb) {
    r = Math.min(255, Math.max(0, Number(rgb[1]))) / 255;
    g = Math.min(255, Math.max(0, Number(rgb[2]))) / 255;
    b = Math.min(255, Math.max(0, Number(rgb[3]))) / 255;
  } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return null;
    ctx.fillStyle = raw;
    const normalized = /^#([0-9a-f]{6})$/i.exec(ctx.fillStyle)?.[1];
    if (!normalized) return null;
    r = Number.parseInt(normalized.slice(0, 2), 16) / 255;
    g = Number.parseInt(normalized.slice(2, 4), 16) / 255;
    b = Number.parseInt(normalized.slice(4, 6), 16) / 255;
  } else {
    return null;
  }

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function applyTheme(theme) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;

  const family = typeof theme?.font?.family === 'string' ? theme.font.family.trim() : '';
  root.toggleAttribute?.('data-ligma-font', Boolean(family));
  if (family) {
    const safeFamily = family.replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, ' ');
    root.style.setProperty('--ligma-font', `"${safeFamily}"`);
    root.style.setProperty('--ligma-regular', '400');
  } else {
    root.style.removeProperty('--ligma-font');
    root.style.removeProperty('--ligma-regular');
  }

  if (!theme || typeof theme !== 'object') return;
  for (const [cssVar, key] of Object.entries(THEME_VARS)) {
    const value = theme[key];
    if (typeof value === 'string' && value.trim()) {
      root.style.setProperty(cssVar, value.trim());
    }
  }

  if (typeof theme.bg === 'string' && theme.bg.trim()) {
    const light = parseCssColorLuminance(theme.bg);
    if (light != null) {
      root.classList.toggle('light', light > 0.5);
      root.classList.toggle('dark', light <= 0.5);
    }
  }
}
