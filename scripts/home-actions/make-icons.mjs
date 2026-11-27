/**
 * make-icons.mjs — Home quick-action icons added with the simpler Home
 * (Option A, 2026-11-27):
 *
 *   node scripts/home-actions/make-icons.mjs
 *
 *   scanner   Trade Scanner (a chubby camera with a smiling lens and yellow scan corners)
 *   neon-planner  Neon & Mega Planner (a glowing green paw in a purple sparkle ring)
 *
 * Same friendly style as scripts/home-cards/make-art.mjs: chunky rounded
 * shapes, two-tone shading, one white shine, no outlines. Writes
 * assets/home-actions/<name>.png at 128 px, the size of the other quick-action
 * icons (shown at 42 pt). HOME_ACTIONS_OUT sends drafts to a scratch folder.
 */
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const OUT = process.env.HOME_ACTIONS_OUT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/home-actions');
const SIZE = 128;
const INK = '#2B1B3A';

const grad = (id, stops, vertical = true) => `<linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="1">${
  stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
const svg = (defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>${defs}</defs>${body}</svg>`;

const face = (cx, cy, w, k = 1) => `
  <ellipse cx="${cx - w - 3 * k}" cy="${cy + 3.2 * k}" rx="${2.6 * k}" ry="${1.7 * k}" fill="#FF7EB6" opacity="0.6"/>
  <ellipse cx="${cx + w + 3 * k}" cy="${cy + 3.2 * k}" rx="${2.6 * k}" ry="${1.7 * k}" fill="#FF7EB6" opacity="0.6"/>
  <ellipse cx="${cx - w}" cy="${cy}" rx="${1.9 * k}" ry="${2.3 * k}" fill="${INK}"/>
  <ellipse cx="${cx + w}" cy="${cy}" rx="${1.9 * k}" ry="${2.3 * k}" fill="${INK}"/>
  <circle cx="${cx - w + 0.6 * k}" cy="${cy - 0.8 * k}" r="${0.7 * k}" fill="#fff"/>
  <circle cx="${cx + w + 0.6 * k}" cy="${cy - 0.8 * k}" r="${0.7 * k}" fill="#fff"/>
  <path d="M${cx - 2.4 * k} ${cy + 2.8 * k} Q${cx} ${cy + 5.2 * k} ${cx + 2.4 * k} ${cy + 2.8 * k}" stroke="${INK}" stroke-width="${1.5 * k}" stroke-linecap="round" fill="none"/>`;

const corner = (d) => `<path d="${d}" stroke="#FBBF24" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;

const ICONS = {
  scanner: svg(
    grad('body', [[0, '#60A5FA'], [1, '#4F46E5']]) + grad('lens', [[0, '#E0E7FF'], [1, '#A5B4FC']]),
    `${corner('M5 18 V10 Q5 5 10 5 H18')}${corner('M46 5 H54 Q59 5 59 10 V18')}
     ${corner('M59 46 V54 Q59 59 54 59 H46')}${corner('M18 59 H10 Q5 59 5 54 V46')}
     <rect x="23" y="14" width="13" height="7" rx="3" fill="#4338CA"/>
     <rect x="11" y="18" width="42" height="32" rx="10" fill="url(#body)"/>
     <rect x="11" y="38" width="42" height="12" rx="6" fill="#4338CA" opacity="0.28"/>
     <circle cx="44.5" cy="24.5" r="2.3" fill="#FDE68A"/>
     <circle cx="32" cy="34" r="11.5" fill="#fff"/>
     <circle cx="32" cy="34" r="9" fill="url(#lens)"/>
     ${face(32, 33.2, 3.6, 0.95)}
     <ellipse cx="18" cy="23" rx="4.5" ry="2.2" fill="#fff" opacity="0.45" transform="rotate(-20 18 23)"/>`,
  ),
  // Neon & Mega Planner (2026-11-27): a glowing neon-green paw inside a purple sparkle ring.
  'neon-planner': svg(
    grad('ring', [[0, '#C084FC'], [1, '#7C3AED']]) + grad('paw', [[0, '#86EFAC'], [1, '#16A34A']])
      + '<radialGradient id="glow"><stop offset="0" stop-color="#4ADE80" stop-opacity="0.55"/><stop offset="1" stop-color="#4ADE80" stop-opacity="0"/></radialGradient>',
    `<circle cx="32" cy="33" r="29" fill="url(#glow)"/>
     <circle cx="32" cy="33" r="22" fill="none" stroke="url(#ring)" stroke-width="5"/>
     <ellipse cx="32" cy="39" rx="9" ry="7.4" fill="url(#paw)"/>
     <ellipse cx="22.5" cy="29" rx="3.8" ry="4.6" fill="url(#paw)"/>
     <ellipse cx="28.5" cy="23.5" rx="3.8" ry="4.8" fill="url(#paw)"/>
     <ellipse cx="35.5" cy="23.5" rx="3.8" ry="4.8" fill="url(#paw)"/>
     <ellipse cx="41.5" cy="29" rx="3.8" ry="4.6" fill="url(#paw)"/>
     ${face(32, 38.5, 3.2, 0.8)}
     <path d="M50 8 L52 13 L57 15 L52 17 L50 22 L48 17 L43 15 L48 13 Z" fill="#FDE047"/>
     <path d="M12 46 L13.2 49 L16 50 L13.2 51 L12 54 L10.8 51 L8 50 L10.8 49 Z" fill="#FDE047"/>
     <ellipse cx="25" cy="36" rx="2" ry="3.4" fill="#fff" opacity="0.45"/>`,
  ),
};

fs.mkdirSync(OUT, { recursive: true });
for (const [name, s] of Object.entries(ICONS)) {
  const file = path.join(OUT, `${name}.png`);
  await sharp(Buffer.from(s), { density: 400 }).resize(SIZE, SIZE).png({ compressionLevel: 9 }).toFile(file);
  console.log('wrote', path.relative(process.cwd(), file));
}
