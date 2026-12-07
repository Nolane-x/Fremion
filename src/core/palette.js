/**
 * Median-Lab Visual Design Tokens
 * Strict monochrome obsidian discipline: 95% crisp white/grey on deep matte black,
 * with at most 1-2 surgical accent colors reserved strictly for mathematical proof focus.
 */

export const PALETTE = Object.freeze({
  // Obsidian background ramp
  bg: '#060608',
  bgDeep: '#020203',
  bgElevated: '#101014',
  bgSubtle: '#17171D',

  // Foreground monochrome ramp
  ink: '#F5F5F7',
  inkPure: '#FFFFFF',
  inkMuted: '#A1A1AA',
  inkDim: '#52525B',
  inkFaint: '#27272A',

  // Surgical focal accents (use sparingly — never decorate!)
  accentAmber: '#EAB308',   // Primary proof focus highlight (Median's signature yellow box)
  accentAmberGlow: 'rgba(234, 179, 8, 0.32)',
  accentSlate: '#60A5FA',   // Geometric 3D slice / secondary curve contrast
  accentSlateGlow: 'rgba(96, 165, 250, 0.28)',
  accentCoral: '#F87171',   // Error / paradox / counterexample cross-out only
  accentTeal: '#14B8A6',    // Verified proof / limit convergence
});

export const TYPOGRAPHY = Object.freeze({
  // Bundled Vietnamese-complete geometric sans-serif + Windows VN-safe fallbacks
  sans: '"Be Vietnam Pro", "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
  // Bundled KaTeX math serif + Vietnamese-complete fallbacks
  math: '"KaTeX_Main", "Cambria Math", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif',
  // Bundled Vietnamese-complete technical monospace + Windows VN-safe fallbacks
  mono: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
  // Bundled Vietnamese-complete editorial display serif (Newsreader)
  editorialSerif: '"Newsreader", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif',
  // Bundled Vietnamese-complete hand-drawn sketch font (Playpen Sans)
  sketch: '"Playpen Sans", "Be Vietnam Pro", "Segoe UI", cursive, sans-serif',
});

export const LAYOUT = Object.freeze({
  width: 1920,
  height: 1080,
  fps: 60,
  safeX: 120,
  safeY: 80,
  rulerHeight: 132,
});
