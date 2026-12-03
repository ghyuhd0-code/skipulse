/**
 * SkiPulse Avatar System:
 * - Two custom cartoon helmet heads:
 *     1) 'helmet_male'   — Male skier head in blue helmet & ski goggles
 *     2) 'helmet_female' — Female skier head in berry/white helmet, ski goggles & hair locks
 * - Or custom user-uploaded photo (center-cropped square JPEG Data URL, ~8-14 KB, syncs to Supabase!)
 */

export const AVATAR_MALE = 'helmet_male';
export const AVATAR_FEMALE = 'helmet_female';

const MALE_HELMET_SVG = `<svg viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="mBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#0369A1"/>
    </linearGradient>
    <linearGradient id="mHelm" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1E3A8A"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
    <linearGradient id="mGog" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#FF7A18"/>
      <stop offset="55%" stop-color="#FFB800"/>
      <stop offset="100%" stop-color="#38BDF8"/>
    </linearGradient>
  </defs>
  <circle cx="40" cy="40" r="40" fill="url(#mBg)"/>
  <!-- Jacket collar / neck buff -->
  <path d="M18 76 C21 62, 59 62, 62 76 Z" fill="#0F172A"/>
  <rect x="27" y="57" width="26" height="11" rx="5" fill="#0284C7"/>
  <!-- Helmet ear pads -->
  <rect x="15" y="37" width="8" height="16" rx="4" fill="#1E293B"/>
  <rect x="57" y="37" width="8" height="16" rx="4" fill="#1E293B"/>
  <!-- Face -->
  <rect x="22" y="30" width="36" height="31" rx="16" fill="#FFDCB8"/>
  <!-- Helmet shell -->
  <path d="M15 38 C15 17, 65 17, 65 38 L62 41 L18 41 Z" fill="url(#mHelm)"/>
  <!-- Helmet racing stripe -->
  <path d="M37 16 L43 16 L44 26 L36 26 Z" fill="#38BDF8"/>
  <!-- Ski Goggles perched on helmet -->
  <rect x="19" y="22" width="42" height="15" rx="7.5" fill="#0F172A" stroke="#E2E8F0" stroke-width="1.6"/>
  <path d="M22 29 C22 25, 36 24, 38 29 L38 33 C34 34, 22 34, 22 29 Z" fill="url(#mGog)"/>
  <path d="M42 29 C44 24, 58 25, 58 29 C58 34, 46 34, 42 33 Z" fill="url(#mGog)"/>
  <path d="M25 26 L32 26" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" opacity="0.8"/>
  <!-- Eyebrows, Eyes & Smile -->
  <path d="M28 43 Q32 41 35 43" fill="none" stroke="#334155" stroke-width="2" stroke-linecap="round"/>
  <path d="M45 43 Q48 41 52 43" fill="none" stroke="#334155" stroke-width="2" stroke-linecap="round"/>
  <circle cx="32" cy="47" r="2.3" fill="#0F172A"/>
  <circle cx="48" cy="47" r="2.3" fill="#0F172A"/>
  <path d="M34 54 Q40 58.5 46 54" fill="none" stroke="#9A3412" stroke-width="2.2" stroke-linecap="round"/>
</svg>`;

const FEMALE_HELMET_SVG = `<svg viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="fBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#F472B6"/>
      <stop offset="100%" stop-color="#7C3AED"/>
    </linearGradient>
    <linearGradient id="fHelm" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#FCE7F3"/>
    </linearGradient>
    <linearGradient id="fGog" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#EC4899"/>
      <stop offset="55%" stop-color="#FB7185"/>
      <stop offset="100%" stop-color="#FBBF24"/>
    </linearGradient>
  </defs>
  <circle cx="40" cy="40" r="40" fill="url(#fBg)"/>
  <!-- Cozy winter scarf & jacket -->
  <path d="M18 76 C21 63, 59 63, 62 76 Z" fill="#4C1D95"/>
  <!-- Wavy hair locks flowing under the helmet -->
  <path d="M18 39 C13 48, 14 59, 22 64 C25 59, 24 50, 24 42 Z" fill="#78350F"/>
  <path d="M62 39 C67 48, 66 59, 58 64 C55 59, 56 50, 56 42 Z" fill="#78350F"/>
  <rect x="26" y="57" width="28" height="11" rx="5.5" fill="#F43F5E"/>
  <!-- Face -->
  <rect x="23" y="30" width="34" height="30" rx="15" fill="#FFE2C6"/>
  <!-- White-pink ski helmet -->
  <path d="M16 38 C16 17, 64 17, 64 38 L61 41 L19 41 Z" fill="url(#fHelm)" stroke="#FBCFE8" stroke-width="1"/>
  <!-- Ski Goggles on helmet -->
  <rect x="19" y="22" width="42" height="14.5" rx="7.2" fill="#831843" stroke="#FFFFFF" stroke-width="1.6"/>
  <path d="M22 29 C22 25, 36 24, 38 29 L38 33 C34 34, 22 34, 22 29 Z" fill="url(#fGog)"/>
  <path d="M42 29 C44 24, 58 25, 58 29 C58 34, 46 34, 42 33 Z" fill="url(#fGog)"/>
  <path d="M25 26 L32 26" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" opacity="0.85"/>
  <!-- Eyes, eyelashes, rosy cheeks & smile -->
  <circle cx="29" cy="50.5" r="2.6" fill="#FDA4AF" opacity="0.6"/>
  <circle cx="51" cy="50.5" r="2.6" fill="#FDA4AF" opacity="0.6"/>
  <circle cx="32.5" cy="46.5" r="2.3" fill="#1E1B4B"/>
  <circle cx="47.5" cy="46.5" r="2.3" fill="#1E1B4B"/>
  <path d="M29.5 44.5 L31.2 45.5 M50.5 44.5 L48.8 45.5" stroke="#1E1B4B" stroke-width="1.5" stroke-linecap="round"/>
  <path d="M35 53.5 Q40 57.5 45 53.5" fill="none" stroke="#BE123C" stroke-width="2.1" stroke-linecap="round"/>
</svg>`;

const MALE_SVG_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MALE_HELMET_SVG)}`;
const FEMALE_SVG_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FEMALE_HELMET_SVG)}`;

export function isCustomPhotoAvatar(val) {
  return (
    typeof val === 'string' &&
    !val.startsWith('data:image/svg+xml') &&
    (val.startsWith('data:image/') || val.startsWith('http'))
  );
}

export function normalizeAvatarValue(val) {
  if (isCustomPhotoAvatar(val)) return val;
  if (val === AVATAR_FEMALE) return AVATAR_FEMALE;
  return AVATAR_MALE;
}

/**
 * Returns safe HTML markup (`<img>` for uploaded photo or isolated Data-URI cartoon helmet SVG).
 */
export function renderAvatarHTML(val, extraClass = '') {
  const clean = normalizeAvatarValue(val);
  const cls = ['sp-avatar-media', extraClass].filter(Boolean).join(' ');
  if (isCustomPhotoAvatar(clean)) {
    const safeSrc = clean.replace(/"/g, '&quot;');
    return `<img src="${safeSrc}" alt="Аватар" class="${cls}" />`;
  }
  const src = clean === AVATAR_FEMALE ? FEMALE_SVG_URI : MALE_SVG_URI;
  return `<img src="${src}" alt="Аватар" class="${cls}" />`;
}

/**
 * Center-crops and compresses any uploaded image file into a crisp 160x160 JPEG Data URL (~8-14 KB).
 */
export function processUploadedAvatarFile(file, targetSize = 160) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Выберите файл изображения'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать фото'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Некорректный формат изображения'));
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const sx = Math.max(0, (img.width - side) / 2);
        const sy = Math.max(0, (img.height - side) / 2);

        const canvas = document.createElement('canvas');
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
