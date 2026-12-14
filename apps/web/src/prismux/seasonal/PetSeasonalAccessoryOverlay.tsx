/**
 * Crisp lightweight seasonal & festival accessory overlay worn by the Composer Mascot pet
 * whenever the pet plugin is active and seasonal interactions are enabled.
 */

import type { PetAccessoryKind } from "@prismux/appearance";

export function PetSeasonalAccessoryOverlay({
  accessory,
  sizePx = 64,
}: {
  readonly accessory: PetAccessoryKind;
  readonly sizePx?: number;
}) {
  if (accessory === "none") return null;
  const scale = sizePx / 64;

  return (
    <svg
      aria-hidden="true"
      width={Math.round(36 * scale)}
      height={Math.round(24 * scale)}
      viewBox="0 0 36 24"
      fill="none"
      data-pmx-pet-accessory={accessory}
      className="pointer-events-none absolute -top-2 left-1/2 z-10 -translate-x-1/2 drop-shadow-xs"
    >
      {accessory === "santa-hat" ? (
        <g>
          <path
            d="M7 18 C10 6 21 3 29 10 L26 14 C22 10 15 11 12 18 Z"
            fill="#dc2626"
            stroke="#991b1b"
            strokeWidth="1"
          />
          <rect
            x="6"
            y="16.5"
            width="21"
            height="4.5"
            rx="2.2"
            fill="#ffffff"
            stroke="#e2e8f0"
            strokeWidth="0.8"
          />
          <circle cx="29.5" cy="11.5" r="3.2" fill="#ffffff" stroke="#e2e8f0" strokeWidth="0.8" />
        </g>
      ) : null}

      {accessory === "fu-hat" ? (
        <g>
          <path d="M8 18 C8 9 28 9 28 18 Z" fill="#dc2626" stroke="#fbbf24" strokeWidth="1.2" />
          <circle cx="18" cy="8.5" r="2.6" fill="#fbbf24" />
          <rect x="7" y="17" width="22" height="3.2" rx="1.4" fill="#fbbf24" />
          <polygon points="18,11 21,14 18,17 15,14" fill="#fef3c7" />
        </g>
      ) : null}

      {accessory === "witch-hat" ? (
        <g>
          <ellipse
            cx="18"
            cy="19"
            rx="14"
            ry="3.2"
            fill="#312e81"
            stroke="#a855f7"
            strokeWidth="1"
          />
          <path d="M10 18 L18 3 L26 18 Z" fill="#1e1b4b" stroke="#a855f7" strokeWidth="1" />
          <rect x="11.5" y="14.5" width="13" height="2.6" rx="1" fill="#f97316" />
          <rect x="16.5" y="14" width="3" height="3.6" rx="0.6" fill="#fde047" />
        </g>
      ) : null}

      {accessory === "jade-rabbit-ears" || accessory === "easter-ears" ? (
        <g>
          <ellipse
            cx="13"
            cy="11"
            rx="3.4"
            ry="8.5"
            transform="rotate(-14 13 11)"
            fill="#ffffff"
            stroke={accessory === "easter-ears" ? "#c084fc" : "#fde68a"}
            strokeWidth="1.2"
          />
          <ellipse
            cx="13"
            cy="11.5"
            rx="1.5"
            ry="5"
            transform="rotate(-14 13 11.5)"
            fill="#fbcfe8"
          />
          <ellipse
            cx="23"
            cy="11"
            rx="3.4"
            ry="8.5"
            transform="rotate(14 23 11)"
            fill="#ffffff"
            stroke={accessory === "easter-ears" ? "#34d399" : "#fde68a"}
            strokeWidth="1.2"
          />
          <ellipse
            cx="23"
            cy="11.5"
            rx="1.5"
            ry="5"
            transform="rotate(14 23 11.5)"
            fill="#fbcfe8"
          />
        </g>
      ) : null}

      {accessory === "party-cone" ? (
        <g>
          <polygon points="11,20 18,4 25,20" fill="#38bdf8" stroke="#fde047" strokeWidth="1.2" />
          <line x1="13" y1="15" x2="23" y2="15" stroke="#f472b6" strokeWidth="2" />
          <circle cx="18" cy="4" r="2.6" fill="#fde047" />
        </g>
      ) : null}

      {accessory === "rose-bow" ? (
        <g>
          <path d="M18 15 L10 10 C8 14 8 18 11 19 Z" fill="#f43f5e" />
          <path d="M18 15 L26 10 C28 14 28 18 25 19 Z" fill="#f43f5e" />
          <circle cx="18" cy="15" r="3" fill="#fda4af" stroke="#e11d48" strokeWidth="1" />
        </g>
      ) : null}

      {accessory === "sakura-clip" ? (
        <g transform="translate(22,12)">
          {[0, 72, 144, 216, 288].map((deg) => (
            <ellipse
              key={deg}
              cx="0"
              cy="-4"
              rx="2.3"
              ry="3.8"
              fill="#fbcfe8"
              transform={`rotate(${deg})`}
            />
          ))}
          <circle cx="0" cy="0" r="1.8" fill="#f472b6" />
        </g>
      ) : null}

      {accessory === "sunglasses" ? (
        <g transform="translate(0,11)">
          <rect
            x="7"
            y="4"
            width="9"
            height="6"
            rx="2"
            fill="#0f172a"
            stroke="#38bdf8"
            strokeWidth="1.2"
          />
          <rect
            x="20"
            y="4"
            width="9"
            height="6"
            rx="2"
            fill="#0f172a"
            stroke="#38bdf8"
            strokeWidth="1.2"
          />
          <line x1="16" y1="6.5" x2="20" y2="6.5" stroke="#38bdf8" strokeWidth="1.2" />
        </g>
      ) : null}

      {accessory === "maple-leaf" ? (
        <path
          d="M18 4 L20 11 L26 9 L22 14 L26 18 L19.5 18.5 L18 22 L16.5 18.5 L10 18 L14 14 L10 9 L16 11 Z"
          fill="#ef4444"
          stroke="#fde68a"
          strokeWidth="0.9"
        />
      ) : null}

      {accessory === "winter-scarf" ? (
        <g transform="translate(0,13)">
          <rect
            x="8"
            y="4"
            width="20"
            height="5"
            rx="2.5"
            fill="#ef4444"
            stroke="#fecaca"
            strokeWidth="0.8"
          />
          <path d="M13 4 L13 9 M23 4 L23 9" stroke="#fde047" strokeWidth="1.2" />
        </g>
      ) : null}

      {accessory === "mini-lantern" ? (
        <g transform="translate(21,4)">
          <ellipse
            cx="6"
            cy="10"
            rx="5.5"
            ry="5"
            fill="#fb923c"
            stroke="#fde047"
            strokeWidth="1.1"
          />
          <line x1="6" y1="15" x2="6" y2="19" stroke="#fde047" strokeWidth="1.3" />
        </g>
      ) : null}

      {accessory === "willow-wreath" ? (
        <g>
          <ellipse cx="18" cy="17" rx="11" ry="3.2" stroke="#34d399" strokeWidth="2.2" />
          <circle cx="12" cy="15" r="2" fill="#a7f3d0" />
          <circle cx="24" cy="15" r="2" fill="#6ee7b7" />
        </g>
      ) : null}

      {accessory === "dragon-headband" ? (
        <g>
          <rect
            x="8"
            y="15"
            width="20"
            height="4"
            rx="2"
            fill="#10b981"
            stroke="#fbbf24"
            strokeWidth="1"
          />
          <polygon points="12,15 14,9 17,15" fill="#fbbf24" />
          <polygon points="19,15 22,9 24,15" fill="#fbbf24" />
        </g>
      ) : null}

      {accessory === "star-ribbon" ? (
        <g>
          <path d="M9 17 Q18 11 27 17" stroke="#a78bfa" strokeWidth="2.4" strokeLinecap="round" />
          <path
            d="M18 6 L19.4 9.5 L23 9.8 L20.2 12 L21 15.5 L18 13.5 L15 15.5 L15.8 12 L13 9.8 L16.6 9.5 Z"
            fill="#fef08a"
          />
        </g>
      ) : null}

      {accessory === "chrysanthemum-pin" ? (
        <g transform="translate(18,13)">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <ellipse
              key={deg}
              cx="0"
              cy="-4.5"
              rx="1.8"
              ry="4"
              fill="#facc15"
              transform={`rotate(${deg})`}
            />
          ))}
          <circle cx="0" cy="0" r="2" fill="#d97706" />
        </g>
      ) : null}
    </svg>
  );
}
