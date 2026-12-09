/**
 * Render a deterministic, crisp 17x17 SVG pass QR matrix for a voucher code.
 */
export function renderVoucherQrSvg(code) {
  const size = 17;
  let hash = 2166136261;
  const text = String(code || 'VERDANT');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const isFinder = (r, c) => {
    const inTopLeft = r < 5 && c < 5;
    const inTopRight = r < 5 && c >= size - 5;
    const inBottomLeft = r >= size - 5 && c < 5;
    if (!inTopLeft && !inTopRight && !inBottomLeft) return null;

    const lr = r >= size - 5 ? r - (size - 5) : r;
    const lc = c >= size - 5 ? c - (size - 5) : c;
    if (lr === 0 || lr === 4 || lc === 0 || lc === 4) return true;
    if (lr === 2 && lc === 2) return true;
    return false;
  };

  const rects = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const finder = isFinder(r, c);
      let filled = false;
      if (finder !== null) {
        filled = finder;
      } else {
        hash ^= (r * 31 + c * 17) & 0xff;
        hash = Math.imul(hash, 16777619) >>> 0;
        filled = (hash & 1) === 1;
      }
      if (filled) {
        rects.push(`<rect x="${c + 1}" y="${r + 1}" width="1" height="1" rx="0.18" fill="#183f32"/>`);
      }
    }
  }

  return `
    <svg viewBox="0 0 ${size + 2} ${size + 2}" width="126" height="126" role="img" aria-label="Voucher code QR">
      <rect width="${size + 2}" height="${size + 2}" rx="1.5" fill="#ffffff"/>
      ${rects.join('')}
    </svg>
  `;
}
