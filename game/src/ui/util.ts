// Small helpers for building the HTML of panels.

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function num(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return Math.round(v / 1e3) + 'k';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return String(Math.round(v));
}

export function pct(v: number): string {
  return Math.round(v * 100) + '%';
}

export function bar(v: number, cls = ''): string {
  return `<span class="bar ${cls}"><span style="width:${Math.max(0, Math.min(100, v * 100)).toFixed(1)}%"></span></span>`;
}

export function chip(color: string): string {
  return `<span class="chip" style="background:${color}"></span>`;
}

export function btn(label: string, act: string, opts: { x?: string | number; y?: string | number; why?: string | null; cls?: string } = {}): string {
  const dis = opts.why ? ' disabled' : '';
  const t = opts.why ? ` title="${esc(opts.why)}"` : '';
  const x = opts.x !== undefined ? ` data-x="${esc(String(opts.x))}"` : '';
  const y = opts.y !== undefined ? ` data-y="${esc(String(opts.y))}"` : '';
  return `<button class="b ${opts.cls ?? ''}" data-a="${act}"${x}${y}${dis}${t}>${label}</button>`;
}

export function row(label: string, value: string): string {
  return `<div class="kv"><span>${label}</span><b>${value}</b></div>`;
}

/** localStorage that never throws (it can be missing or blocked in embedded frames and private modes). */
export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): boolean {
    try {
      localStorage.setItem(k, v);
      return true;
    } catch {
      return false;
    }
  },
  remove(k: string) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};
