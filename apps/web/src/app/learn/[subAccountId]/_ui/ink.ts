/**
 * A colour the team picked (a tier, a team, a badge) as readable text: its own hue, held to the lightness that reads on
 * the theme's cards (--ink-l-min and --ink-l-max from themeCssVars). A browser that doesn't know relative colours drops
 * it and the text keeps the colour around it.
 */
export const inkOf = (color: string) => `oklch(from ${color} clamp(var(--ink-l-min), l, var(--ink-l-max)) c h)`;
