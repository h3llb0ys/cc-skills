export function menuColor(stored: string | null) {
  if (stored === null) return "#405675";
  return /^#[0-9a-f]{6}$/i.test(stored) ? stored : null;
}

export function menuCss(color: string | null) {
  if (!color) return "";

  // Pick whichever of black and white has the higher WCAG contrast ratio.
  const [r, g, b] = [1, 3, 5].map(i => {
    const s = parseInt(color.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179;

  // BB 0.52 uses text-foreground and hover:bg-surface-recessed on the buttons.
  return `[role="group"][aria-label="Selection actions"] {
    background-color: ${color};
    color: ${light ? "#000" : "#fff"};
    & button { color: inherit; }
    & button:hover {
      background-color: ${light ? "#fff" : "#000"};
      box-shadow: inset 0 0 0 1px currentColor;
    }
  }`;
}
