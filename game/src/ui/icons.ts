// Line icons drawn for this game (24x24, stroke = currentColor).
const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICON = {
  army: svg('<path d="M4 20 15 9M15 9l1.5-4.5L21 3l-1.5 4.5L15 9"/><path d="M20 20 9 9M9 9 7.5 4.5 3 3l1.5 4.5L9 9"/><path d="M6 14l4 4M18 14l-4 4"/>'),
  industry: svg('<path d="M3 21V11l5 3v-3l5 3v-3l5 3V4h3v17z"/><path d="M7 18h2M12 18h2M17 18h1"/>'),
  build: svg('<path d="M3 21h18"/><path d="M5 21V9h6v12"/><path d="M11 13h8v8"/><path d="M8 9V5l9-2v6"/><path d="M17 9v2"/>'),
  research: svg('<path d="M9 3h6M10 3v6L4.5 18.5A1.6 1.6 0 0 0 6 21h12a1.6 1.6 0 0 0 1.5-2.5L14 9V3"/><path d="M7 15h10"/>'),
  politics: svg('<path d="M3 21h18M4 18h16M5 18v-7M9 18v-7M15 18v-7M19 18v-7M3 11h18L12 4z"/>'),
  diplomacy: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'),
  log: svg('<path d="M6 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5"/><path d="M9 8h7M9 12h7M9 16h5"/>'),
  pause: svg('<path d="M8 5v14M16 5v14"/>'),
  play: svg('<path d="M7 4l13 8-13 8z"/>'),
  layers: svg('<path d="M12 3 2 8l10 5 10-5z"/><path d="M2 13l10 5 10-5"/>'),
  target: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  minus: svg('<path d="M5 12h14"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
};
