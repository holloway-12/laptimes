// Generic car silhouettes by body style, colored by class. Not modeled on any specific car.

export const CLASS_COLORS = {
  "Street": "#6fb6ff",
  "Tuned": "#4fd1c5",
  "Supercar": "#ffb020",
  "Track Day": "#ff7a45",
  "Cup": "#f7d046",
  "GT4": "#9be15d",
  "GT3": "#e8202a",
  "GT2/GTE": "#ff4d8d",
  "GT1": "#c77dff",
  "Prototype": "#b26bff",
  "Touring": "#3dd6d0",
  "Rally": "#d98c4a",
  "Drift": "#ff5fd2",
  "Formula": "#ff3b30",
  "Classic Race": "#c9a66b",
  "Classic Formula": "#a88b5c",
};

const BODIES = {
  hatch: "M16 56 Q16 44 30 42 L56 40 Q72 23 98 21 L140 21 Q156 23 162 40 L176 42 Q186 44 186 56 Z",
  coupe: "M14 56 Q14 46 30 44 L62 40 Q84 25 110 25 Q136 25 150 38 L180 42 Q190 44 190 56 Z",
  sedan: "M12 56 Q12 44 28 42 L58 40 Q74 24 104 24 Q132 24 146 38 L178 40 Q190 42 190 56 Z",
  suv: "M14 56 L14 38 Q16 30 32 30 L60 30 Q74 14 100 14 L148 14 Q162 16 168 32 L182 34 Q190 36 190 56 Z",
  roadster: "M14 56 Q14 46 30 44 L72 42 L86 33 L94 33 L102 40 L152 40 L182 44 Q190 46 190 56 Z",
  gt: "M10 56 Q10 46 28 44 L64 40 Q86 27 110 27 Q136 27 150 38 L184 42 Q192 44 192 56 Z M170 30 L194 30 L194 34 L170 34 Z M180 34 L184 34 L184 41 L180 41 Z",
  proto: "M6 56 Q6 48 22 46 L72 44 Q94 31 114 31 Q132 31 142 40 L188 42 Q196 44 196 56 Z M150 26 L156 26 L160 40 L150 40 Z M172 30 L196 30 L196 34 L172 34 Z",
  openwheel: "M24 52 L72 48 L92 37 L106 37 L112 46 L168 46 L188 49 L188 55 L24 56 Z M6 52 L30 52 L30 56 L6 56 Z M176 30 L198 30 L198 36 L176 36 Z M186 36 L190 36 L190 47 L186 47 Z",
};

const WHEELS = {
  default: [[50, 56, 12], [154, 56, 12]],
  openwheel: [[40, 54, 12], [160, 52, 14]],
  proto: [[46, 56, 12], [160, 56, 12]],
  suv: [[50, 56, 14], [154, 56, 14]],
};

export function carSvg(car) {
  const body = BODIES[car?.body] || BODIES.coupe;
  const color = CLASS_COLORS[car?.class] || "#8b95a3";
  const wheels = WHEELS[car?.body] || WHEELS.default;
  const w = wheels.map(([x, y, r]) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="#0b0d10" stroke="#3a414c" stroke-width="2"/><circle cx="${x}" cy="${y}" r="${r * 0.45}" fill="#5b6472"/>`
  ).join("");
  return `<svg viewBox="0 0 200 74" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <ellipse cx="100" cy="68" rx="92" ry="4" fill="rgba(0,0,0,.45)"/>
    <path d="${body}" fill="${color}" opacity=".95"/>
    ${w}
  </svg>`;
}

// Placeholder track badge until real layouts are added.
export function trackBadge(track) {
  const initials = (track?.venue || "?").split(/[\s-]+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 3).toUpperCase();
  return `<svg viewBox="0 0 120 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M18 46 C8 36 14 16 34 16 L78 16 C96 16 104 26 98 36 C92 46 72 38 64 46 C58 52 40 56 18 46 Z" fill="none" stroke="#3a414c" stroke-width="5" stroke-linejoin="round"/>
    <text x="60" y="38" text-anchor="middle" font-family="ui-monospace,Menlo,monospace" font-size="18" font-weight="800" fill="#e9edf2">${initials}</text>
  </svg>`;
}
