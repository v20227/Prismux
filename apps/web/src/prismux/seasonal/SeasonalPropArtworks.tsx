/**
 * Hand-crafted layered SVG artworks for all 4 native seasons and 12 Chinese & Western festivals.
 * Every festival piece includes rich micro-details (glowing lights, twinkling stars, flickering
 * flames, ribbons, gift boxes, mooncakes, dragon oars) and responds dynamically to `bursting`
 * when clicked directly by the user or triggered by the Composer Mascot pet plugin.
 */

import type { SeasonalPropKind } from "@prismux/appearance";

export interface SeasonalPropArtworkProps {
  readonly kind: SeasonalPropKind;
  /** True during user click or pet interaction burst (~1.6s). */
  readonly bursting?: boolean;
  /** Optional width/height override (defaults to 58×58 crisp display). */
  readonly sizePx?: number;
}

export function SeasonalPropArtwork({
  kind,
  bursting = false,
  sizePx = 58,
}: SeasonalPropArtworkProps) {
  const s = sizePx;

  switch (kind) {
    /* ============================ 12 FESTIVALS ============================ */

    case "christmas-tree":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-breathe"}
        >
          <defs>
            <radialGradient id="pmx-xmas-star-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#fef08a" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="pmx-xmas-pine" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22c55e" />
              <stop offset="55%" stopColor="#15803d" />
              <stop offset="100%" stopColor="#14532d" />
            </linearGradient>
          </defs>
          {/* Star aura */}
          <circle
            cx="32"
            cy="10"
            r={bursting ? 12 : 8.5}
            fill="url(#pmx-xmas-star-glow)"
            opacity={bursting ? 1 : 0.72}
          />
          {/* Snow ground shadow */}
          <ellipse cx="32" cy="59.5" rx="22" ry="3.2" fill="rgba(224,242,254,0.42)" />
          {/* Trunk */}
          <rect x="28.5" y="48" width="7" height="10" rx="1.5" fill="#7c2d12" />
          {/* 3 Layered Pine Boughs with snow tips */}
          <path
            d="M10 50 L32 29 L54 50 Q43 52.5 32 51.5 Q21 52.5 10 50 Z"
            fill="url(#pmx-xmas-pine)"
          />
          <path
            d="M14.5 38 L32 20.5 L49.5 38 Q40 40.2 32 39.4 Q24 40.2 14.5 38 Z"
            fill="url(#pmx-xmas-pine)"
          />
          <path d="M19.5 26.5 L32 12 L44.5 26.5 Q38 28 32 27.4 Q26 28 19.5 26.5 Z" fill="#22c55e" />
          {/* Delicate snow frosting along pine ridges */}
          <path
            d="M19.5 26.2 Q25 28.4 32 27.1 Q39 28.4 44.5 26.2"
            stroke="#e0f2fe"
            strokeWidth="1.6"
            strokeLinecap="round"
            opacity="0.88"
          />
          <path
            d="M14.5 37.8 Q23 40.3 32 39.2 Q41 40.3 49.5 37.8"
            stroke="#e0f2fe"
            strokeWidth="1.7"
            strokeLinecap="round"
            opacity="0.82"
          />
          {/* Golden garland swoosh */}
          <path
            d="M22 25 Q32 29 41 24 M17 36 Q32 41 47 35 M13 47 Q32 52 51 46"
            stroke="#fde047"
            strokeWidth="1.35"
            strokeDasharray="2.5 2.5"
            strokeLinecap="round"
            opacity="0.92"
          />
          {/* Twinkling ornaments & fairy lights */}
          <circle cx="27" cy="22" r="2.2" fill="#ef4444" />
          <circle cx="36" cy="24" r="2.0" fill="#38bdf8" />
          <circle cx="23" cy="34" r="2.3" fill="#fbbf24" />
          <circle cx="33" cy="33" r="2.1" fill="#f472b6" />
          <circle cx="42" cy="35" r="2.3" fill="#ef4444" />
          <circle cx="19" cy="45" r="2.4" fill="#38bdf8" />
          <circle cx="29" cy="46" r="2.2" fill="#fde047" />
          <circle cx="39" cy="45" r="2.4" fill="#ef4444" />
          <circle cx="46" cy="46.5" r="2.0" fill="#a78bfa" />
          {/* Candy cane accent */}
          <path
            d="M36.5 39.5 C36.5 37.2 39.5 37.2 39.5 39.5 L39.5 43.2"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path d="M36.8 38.6 L39.5 40.2 M39.5 41.8 L39.5 43" stroke="#ef4444" strokeWidth="1.2" />
          {/* Top 5-point golden star */}
          <path
            d="M32 3.2 L33.9 7.5 L38.6 7.9 L35 11 L36.1 15.6 L32 13.1 L27.9 15.6 L29 11 L25.4 7.9 L30.1 7.5 Z"
            fill="#fde047"
            stroke="#f59e0b"
            strokeWidth="0.9"
          />
          {/* Gift boxes nestled beneath the tree (hop when bursting!) */}
          <g transform={bursting ? "translate(-2,-3) rotate(-6 18 55)" : undefined}>
            <rect x="13" y="50" width="11" height="9" rx="1.5" fill="#ef4444" />
            <rect x="17.6" y="50" width="1.8" height="9" fill="#fde047" />
            <rect x="13" y="53.6" width="11" height="1.8" fill="#fde047" />
            <path
              d="M18.5 50 C16.5 47.5 14.5 49 17.5 50 M18.5 50 C20.5 47.5 22.5 49 19.5 50"
              stroke="#fde047"
              strokeWidth="1.2"
            />
          </g>
          <g transform={bursting ? "translate(2,-4) rotate(7 46 55)" : undefined}>
            <rect x="41" y="51" width="10" height="8" rx="1.5" fill="#3b82f6" />
            <rect x="45.2" y="51" width="1.6" height="8" fill="#fbcfe8" />
            <rect x="41" y="54.2" width="10" height="1.6" fill="#fbcfe8" />
          </g>
          {bursting ? (
            <g fill="#fef08a">
              <circle cx="14" cy="18" r="1.8" />
              <circle cx="51" cy="16" r="2" />
              <circle cx="9" cy="34" r="1.5" />
              <circle cx="55" cy="32" r="1.6" />
            </g>
          ) : null}
        </svg>
      );

    case "spring-lantern":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-sway"}
        >
          <defs>
            <radialGradient id="pmx-cny-glow" cx="50%" cy="48%" r="50%">
              <stop offset="0%" stopColor="#fde047" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="pmx-cny-body" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f87171" />
              <stop offset="45%" stopColor="#dc2626" />
              <stop offset="100%" stopColor="#991b1b" />
            </linearGradient>
          </defs>
          <circle cx="30" cy="30" r={bursting ? 24 : 19} fill="url(#pmx-cny-glow)" />
          {/* Hanging cord & gilded cap */}
          <line x1="30" y1="4" x2="30" y2="12" stroke="#fbbf24" strokeWidth="2" />
          <rect x="22" y="12" width="16" height="4" rx="1.5" fill="#fbbf24" />
          {/* Ribbed Red Lantern Body */}
          <ellipse
            cx="30"
            cy="30"
            rx="16.5"
            ry="14.5"
            fill="url(#pmx-cny-body)"
            stroke="#fbbf24"
            strokeWidth="1.2"
          />
          <ellipse
            cx="30"
            cy="30"
            rx="9.5"
            ry="14.2"
            stroke="#fca5a5"
            strokeWidth="0.9"
            opacity="0.55"
          />
          {/* Gilded Diamond Fu Plaque */}
          <polygon
            points="30,20 39,30 30,40 21,30"
            fill="#fef3c7"
            stroke="#f59e0b"
            strokeWidth="1.2"
          />
          <text
            x="30"
            y="34"
            textAnchor="middle"
            fontSize="11.5"
            fontWeight="800"
            fill="#b91c1c"
            fontFamily="serif"
          >
            福
          </text>
          {/* Bottom cap & golden tassel */}
          <rect x="23" y="44" width="14" height="3.5" rx="1.2" fill="#fbbf24" />
          <path
            d="M27 47.5 L25.5 58 M30 47.5 L30 60 M33 47.5 L34.5 58"
            stroke="#fbbf24"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          {/* Mini firecracker string beside lantern */}
          <g transform="translate(47,26)">
            <line x1="5" y1="0" x2="5" y2="26" stroke="#fbbf24" strokeWidth="1.2" />
            <rect
              x="0"
              y="3"
              width="6"
              height="3"
              rx="1"
              fill="#ef4444"
              transform="rotate(-18 3 4.5)"
            />
            <rect
              x="4"
              y="8"
              width="6"
              height="3"
              rx="1"
              fill="#dc2626"
              transform="rotate(18 7 9.5)"
            />
            <rect
              x="0"
              y="13"
              width="6"
              height="3"
              rx="1"
              fill="#ef4444"
              transform="rotate(-18 3 14.5)"
            />
            <rect
              x="4"
              y="18"
              width="6"
              height="3"
              rx="1"
              fill="#dc2626"
              transform="rotate(18 7 19.5)"
            />
            <circle cx="5" cy="27" r={bursting ? 3.5 : 1.8} fill="#fde047" />
          </g>
          {bursting ? (
            <g stroke="#fde047" strokeWidth="1.5" strokeLinecap="round">
              <path d="M10 12 L14 16 M12 8 L12 13 M6 14 L11 14" />
              <path d="M52 10 L48 14 M54 14 L49 14 M51 7 L51 12" />
            </g>
          ) : null}
        </svg>
      );

    case "riddle-lantern":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-sway"}
        >
          <circle cx="24" cy="26" r="17" fill="rgba(251,146,60,0.22)" />
          <line x1="24" y1="3" x2="24" y2="10" stroke="#fbbf24" strokeWidth="1.8" />
          {/* Hexagonal painted palace lantern */}
          <polygon
            points="15,12 33,12 38,26 33,40 15,40 10,26"
            fill="#fef3c7"
            stroke="#ea580c"
            strokeWidth="2"
          />
          <line x1="15" y1="12" x2="15" y2="40" stroke="#f97316" strokeWidth="1.2" opacity="0.65" />
          <line x1="33" y1="12" x2="33" y2="40" stroke="#f97316" strokeWidth="1.2" opacity="0.65" />
          <circle cx="24" cy="26" r="5" fill="#fb923c" opacity="0.7" />
          {/* Hanging riddle scroll */}
          <rect
            x="21"
            y="42"
            width="6"
            height="15"
            rx="1"
            fill="#fde047"
            stroke="#dc2626"
            strokeWidth="1"
          />
          <text x="24" y="52.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="#b91c1c">
            谜
          </text>
          {/* Steaming bowl of Tangyuan */}
          <g transform="translate(36,36)">
            <path d="M2 12 Q12 24 22 12 Z" fill="#f8fafc" stroke="#94a3b8" strokeWidth="1.3" />
            <path d="M5 12 Q12 16 19 12" stroke="#38bdf8" strokeWidth="1.2" />
            <circle cx="8.5" cy="10" r="3.2" fill="#fffbeb" stroke="#e2e8f0" strokeWidth="0.9" />
            <circle cx="15" cy="10" r="3.2" fill="#fffbeb" stroke="#e2e8f0" strokeWidth="0.9" />
            <circle cx="12" cy="7.5" r="3" fill="#fef08a" stroke="#fde047" strokeWidth="0.8" />
            <path
              d="M9 3 Q10 0 9 -2 M14 2 Q15 -1 14 -3"
              stroke="#e2e8f0"
              strokeWidth="1.1"
              strokeLinecap="round"
              opacity="0.7"
            />
          </g>
        </svg>
      );

    case "qingming-kite":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-sway"}
        >
          {/* Willow twig */}
          <path
            d="M6 12 Q18 14 26 24 M10 13 Q14 26 12 42 M18 16 Q21 28 19 40"
            stroke="#34d399"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <ellipse cx="12" cy="24" rx="2" ry="4.5" fill="#6ee7b7" transform="rotate(-15 12 24)" />
          <ellipse cx="19" cy="30" rx="2" ry="4.5" fill="#34d399" transform="rotate(12 19 30)" />
          {/* Swallow Kite */}
          <g transform={bursting ? "translate(2,-4) rotate(-8 42 26)" : "translate(0,0)"}>
            <path
              d="M26 26 Q38 12 46 18 Q54 12 58 26 L44 33 L38 40 L34 32 Z"
              fill="#38bdf8"
              stroke="#e0f2fe"
              strokeWidth="1.3"
            />
            <path
              d="M36 22 Q43 18 50 22"
              stroke="#fde047"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <circle cx="43" cy="20" r="1.4" fill="#0f172a" />
            {/* Flowing ribbon tail */}
            <path
              d="M38 40 Q34 48 42 54 Q46 57 40 60"
              stroke="#f472b6"
              strokeWidth="1.6"
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M35 37 Q26 48 20 58"
              stroke="#cbd5e1"
              strokeWidth="0.9"
              strokeDasharray="2 2"
            />
          </g>
        </svg>
      );

    case "dragon-boat":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-breathe"}
        >
          {/* Water ripples */}
          <path
            d="M6 54 Q18 50 30 54 T56 54"
            stroke="#38bdf8"
            strokeWidth="1.6"
            strokeLinecap="round"
            opacity="0.7"
          />
          {/* Dragon Boat hull */}
          <path
            d="M8 44 Q18 52 46 51 L55 42 L48 41 L44 45 L16 45 Z"
            fill="#dc2626"
            stroke="#fbbf24"
            strokeWidth="1.4"
          />
          {/* Dragon Head prow */}
          <path
            d="M46 43 C49 35 56 34 59 38 C56 41 54 44 49 44 Z"
            fill="#16a34a"
            stroke="#fbbf24"
            strokeWidth="1.2"
          />
          <circle cx="53.5" cy="38.2" r="1.3" fill="#fef08a" />
          {/* Little drum & oars */}
          <rect
            x="25"
            y="37"
            width="8"
            height="7"
            rx="2"
            fill="#f59e0b"
            stroke="#991b1b"
            strokeWidth="1.2"
          />
          <line
            x1="20"
            y1="45"
            x2="15"
            y2="54"
            stroke="#fde68a"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="30"
            y1="45"
            x2="26"
            y2="54"
            stroke="#fde68a"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="40"
            y1="45"
            x2="36"
            y2="54"
            stroke="#fde68a"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          {/* Bamboo Leaf Zongzi on left */}
          <g transform="translate(8,12)">
            <path
              d="M14 2 L27 22 Q14 26 1 22 Z"
              fill="#15803d"
              stroke="#86efac"
              strokeWidth="1.3"
            />
            <path
              d="M7 12 L21 15 M9 18 L20 10"
              stroke="#fde68a"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </g>
        </svg>
      );

    case "qixi-bridge":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          <defs>
            <linearGradient id="pmx-qixi-arc" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#a78bfa" />
              <stop offset="50%" stopColor="#f472b6" />
              <stop offset="100%" stopColor="#38bdf8" />
            </linearGradient>
          </defs>
          {/* Starlight arch */}
          <path
            d="M6 48 Q32 18 58 48"
            stroke="url(#pmx-qixi-arc)"
            strokeWidth="4.5"
            strokeLinecap="round"
            opacity="0.88"
          />
          <path d="M8 51 Q32 24 56 51" stroke="#fde68a" strokeWidth="1.2" strokeDasharray="2 3" />
          {/* Two facing magpies */}
          <path d="M17 31 Q22 25 27 29 L23 33 Z" fill="#e2e8f0" stroke="#6366f1" strokeWidth="1" />
          <path d="M47 31 Q42 25 37 29 L41 33 Z" fill="#e2e8f0" stroke="#ec4899" strokeWidth="1" />
          {/* Heart knot in center */}
          <path
            d="M32 27 C29.5 23.5 25 26 28.5 30 L32 33.5 L35.5 30 C39 26 34.5 23.5 32 27 Z"
            fill="#fb7185"
          />
          {/* Shooting star */}
          <path
            d={bursting ? "M12 10 L28 18" : "M46 12 L55 16"}
            stroke="#fef08a"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx={bursting ? 28 : 46} cy={bursting ? 18 : 12} r="2.2" fill="#fef08a" />
          <circle cx="14" cy="18" r="1.4" fill="#c4b5fd" />
          <circle cx="52" cy="24" r="1.6" fill="#fbcfe8" />
        </svg>
      );

    case "mid-autumn-moon":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          <defs>
            <radialGradient id="pmx-moon-g" cx="45%" cy="40%" r="55%">
              <stop offset="0%" stopColor="#fef9c3" />
              <stop offset="70%" stopColor="#fbbf24" />
              <stop offset="100%" stopColor="#d97706" />
            </radialGradient>
          </defs>
          {/* Full Harvest Moon */}
          <circle cx="36" cy="23" r={bursting ? 19 : 16.5} fill="rgba(251,191,36,0.22)" />
          <circle cx="36" cy="23" r="13.5" fill="url(#pmx-moon-g)" />
          {/* Jade Rabbit Silhouette */}
          <path
            d="M35 28 C32 28 31 24 33 22 C32 19 33 16 34.5 17 C35 19 35.5 20 36 20 C36.8 17 38.2 17 38 20.5 C39.5 22 39.5 26 37.5 28 Z"
            fill="#92400e"
            opacity="0.68"
          />
          {/* Osmanthus twig */}
          <path d="M8 16 Q18 20 26 14" stroke="#a16207" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="15" cy="15" r="2" fill="#fde047" />
          <circle cx="20" cy="17.5" r="1.8" fill="#fbbf24" />
          <circle cx="11" cy="19" r="1.5" fill="#fef08a" />
          {/* Carved Mooncake Plate */}
          <ellipse cx="26" cy="54" rx="18" ry="4" fill="#cbd5e1" opacity="0.55" />
          <rect
            x="14"
            y="42"
            width="24"
            height="11"
            rx="4.5"
            fill="#d97706"
            stroke="#fde68a"
            strokeWidth="1.4"
          />
          <ellipse
            cx="26"
            cy="44"
            rx="10"
            ry="3.2"
            fill="#f59e0b"
            stroke="#fef3c7"
            strokeWidth="1"
          />
          <text x="26" y="46.2" textAnchor="middle" fontSize="6" fontWeight="700" fill="#78350f">
            月
          </text>
        </svg>
      );

    case "chongyang-chrysanthemum":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-breathe"}
        >
          {/* Ceramic Pot */}
          <path
            d="M20 42 L44 42 L40 58 L24 58 Z"
            fill="#0f766e"
            stroke="#5eead4"
            strokeWidth="1.3"
          />
          <rect x="18" y="39" width="28" height="4" rx="1.5" fill="#14b8a6" />
          {/* Leaves */}
          <path d="M32 39 C24 36 19 31 22 28 C26 28 30 33 32 39 Z" fill="#15803d" />
          <path d="M32 39 C40 36 45 31 42 28 C38 28 34 33 32 39 Z" fill="#16a34a" />
          {/* Golden Layered Chrysanthemum Petals */}
          <g transform="translate(32,24)">
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => (
              <ellipse
                key={deg}
                cx="0"
                cy="-9"
                rx="2.6"
                ry="7.5"
                fill={deg % 60 === 0 ? "#fde047" : "#f59e0b"}
                transform={`rotate(${deg})`}
              />
            ))}
            <circle cx="0" cy="0" r="4.5" fill="#d97706" />
          </g>
          {/* Red Cornel berries */}
          <circle cx="50" cy="24" r="2.2" fill="#ef4444" />
          <circle cx="54" cy="28" r="2" fill="#dc2626" />
          <circle cx="48" cy="29" r="1.8" fill="#f87171" />
        </svg>
      );

    case "new-year-popper":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-hop"}
        >
          {/* Champagne party popper cone */}
          <polygon points="10,54 22,26 38,42" fill="#fbbf24" stroke="#fef08a" strokeWidth="1.4" />
          <line x1="16" y1="40" x2="30" y2="48" stroke="#ef4444" strokeWidth="2.4" />
          <line x1="19" y1="33" x2="34" y2="45" stroke="#38bdf8" strokeWidth="2.4" />
          {/* Confetti & champagne star burst */}
          <path
            d="M30 28 Q36 16 44 12 M34 34 Q46 28 54 24 M26 22 Q24 12 30 6"
            stroke="#fde047"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="46" cy="11" r="2.6" fill="#f472b6" />
          <circle cx="55" cy="22" r="2.4" fill="#38bdf8" />
          <circle cx="32" cy="7" r="2.2" fill="#fde047" />
          <rect
            x="44"
            y="34"
            width="5"
            height="3"
            rx="1"
            fill="#34d399"
            transform="rotate(24 46 35)"
          />
          <rect
            x="38"
            y="18"
            width="5"
            height="3"
            rx="1"
            fill="#a78bfa"
            transform="rotate(-30 40 19)"
          />
        </svg>
      );

    case "valentine-letter":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          {/* Floating hearts above envelope */}
          <path
            d="M22 16 C20 13 16 15 19 19 L22 22 L25 19 C28 15 24 13 22 16 Z"
            fill="#fb7185"
            opacity={bursting ? 1 : 0.85}
          />
          <path
            d="M44 12 C42.5 9.8 39.5 11.4 41.8 14.5 L44 16.8 L46.2 14.5 C48.5 11.4 45.5 9.8 44 12 Z"
            fill="#f43f5e"
          />
          {/* Cream Envelope */}
          <rect
            x="10"
            y="25"
            width="44"
            height="30"
            rx="4"
            fill="#fff1f2"
            stroke="#fda4af"
            strokeWidth="1.6"
          />
          <path
            d="M11 27 L32 42 L53 27"
            stroke="#fb7185"
            strokeWidth="1.6"
            fill={bursting ? "#ffe4e6" : "none"}
          />
          {/* Crimson Heart Wax Seal */}
          <circle cx="32" cy="40" r="6.5" fill="#e11d48" />
          <path
            d="M32 38.2 C30.5 36.2 28 37.6 30 40 L32 42.2 L34 40 C36 37.6 33.5 36.2 32 38.2 Z"
            fill="#ffe4e6"
          />
        </svg>
      );

    case "easter-basket":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          {/* Basket handle */}
          <path d="M16 36 C16 14 48 14 48 36" stroke="#d97706" strokeWidth="3.2" fill="none" />
          {/* Pastel Painted Eggs */}
          <ellipse
            cx="23"
            cy="34"
            rx="6.5"
            ry="9"
            fill="#c084fc"
            stroke="#f3e8ff"
            strokeWidth="1.2"
          />
          <path d="M17.5 34 L28.5 34" stroke="#fde047" strokeWidth="1.8" strokeDasharray="2 2" />
          <ellipse
            cx="33"
            cy="31"
            rx="6.8"
            ry="9.5"
            fill="#6ee7b7"
            stroke="#ecfdf5"
            strokeWidth="1.2"
          />
          <circle cx="31" cy="29" r="1.5" fill="#f472b6" />
          <circle cx="35.5" cy="33" r="1.5" fill="#fde047" />
          <ellipse
            cx="42"
            cy="34"
            rx="6.5"
            ry="9"
            fill="#fbcfe8"
            stroke="#fff1f2"
            strokeWidth="1.2"
          />
          <path d="M37 33 L40 31 L43 34 L47 31" stroke="#60a5fa" strokeWidth="1.6" fill="none" />
          {/* Woven Basket */}
          <path
            d="M12 36 L52 36 L47 56 Q32 60 17 56 Z"
            fill="#b45309"
            stroke="#fbbf24"
            strokeWidth="1.4"
          />
          <path d="M14 43 L50 43 M16 50 L48 50" stroke="#fde68a" strokeWidth="1.2" opacity="0.7" />
        </svg>
      );

    case "halloween-pumpkin":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-breathe"}
        >
          <defs>
            <radialGradient id="pmx-hw-glow" cx="50%" cy="56%" r="48%">
              <stop offset="0%" stopColor="#fde047" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="32" cy="36" r={bursting ? 26 : 20} fill="url(#pmx-hw-glow)" />
          {/* Little floating bat */}
          <path d="M46 13 Q49 9 52 13 Q55 9 58 13 Q55 15 52 14 Q49 15 46 13 Z" fill="#c084fc" />
          {/* Pumpkin stem */}
          <path d="M30 16 Q32 10 36 12 L34 20 Z" fill="#15803d" />
          {/* Ribbed Pumpkin Body */}
          <ellipse cx="22" cy="38" rx="12" ry="16" fill="#ea580c" />
          <ellipse cx="42" cy="38" rx="12" ry="16" fill="#ea580c" />
          <ellipse
            cx="32"
            cy="38"
            rx="13"
            ry="17"
            fill="#f97316"
            stroke="#c2410c"
            strokeWidth="1.3"
          />
          {/* Glowing Carved Jack-o'-lantern Face */}
          <polygon points="22,34 28,31 27,37" fill="#fef08a" />
          <polygon points="42,34 36,31 37,37" fill="#fef08a" />
          <polygon points="32,37 30,41 34,41" fill="#fef08a" />
          <path
            d="M21 44 L25 46 L28 43.5 L32 47 L36 43.5 L39 46 L43 44 Q38 51 32 51 Q26 51 21 44 Z"
            fill="#fef08a"
          />
          {bursting ? (
            <g>
              <circle cx="14" cy="18" r="2.2" fill="#f472b6" />
              <circle cx="20" cy="12" r="2" fill="#34d399" />
              <circle cx="48" cy="24" r="2.2" fill="#fde047" />
            </g>
          ) : null}
        </svg>
      );

    /* ============================ 4 SEASONS (SUBTLE) ============================ */

    case "spring-chime":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-sway"}
        >
          <path d="M8 10 Q28 14 48 8" stroke="#92400e" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="16" cy="11" r="3" fill="#fbcfe8" />
          <circle cx="44" cy="10" r="2.5" fill="#f9a8d4" />
          {/* Glass wind chime dome */}
          <path
            d="M22 24 C22 15 42 15 42 24 L40 32 L24 32 Z"
            fill="rgba(244,143,177,0.32)"
            stroke="#f9a8d4"
            strokeWidth="1.5"
          />
          <circle cx="32" cy="28" r="2.2" fill="#f472b6" />
          {/* Tanzaku paper strip */}
          <line x1="32" y1="30" x2="32" y2="38" stroke="#fbcfe8" strokeWidth="1.2" />
          <rect
            x="27"
            y="38"
            width="10"
            height="19"
            rx="1.5"
            fill="#fff1f2"
            stroke="#f472b6"
            strokeWidth="1.2"
          />
          <text x="32" y="51" textAnchor="middle" fontSize="8" fontWeight="700" fill="#db2777">
            春
          </text>
        </svg>
      );

    case "summer-watermelon":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          {/* Chilled Watermelon Wedge */}
          <path d="M10 42 A24 24 0 0 0 54 42 Z" fill="#16a34a" />
          <path d="M13 42 A21 21 0 0 0 51 42 Z" fill="#dcfce7" />
          <path d="M16 42 A18 18 0 0 0 48 42 Z" fill="#f43f5e" />
          <ellipse cx="25" cy="48" rx="1.2" ry="2" fill="#1e293b" />
          <ellipse cx="32" cy="51" rx="1.2" ry="2" fill="#1e293b" />
          <ellipse cx="39" cy="48" rx="1.2" ry="2" fill="#1e293b" />
          {/* Glowing fireflies */}
          <circle cx="20" cy="24" r="3" fill="rgba(253,224,71,0.35)" />
          <circle cx="20" cy="24" r="1.4" fill="#fef08a" />
          <circle cx="46" cy="20" r="3.5" fill="rgba(56,189,248,0.35)" />
          <circle cx="46" cy="20" r="1.5" fill="#7dd3fc" />
        </svg>
      );

    case "autumn-leaves-pile":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-shake" : "pmx-sprop-breathe"}
        >
          {/* Layered Maple & Ginkgo Leaves */}
          <path d="M10 52 Q24 38 38 52 Z" fill="#d97706" />
          <path d="M24 54 Q40 36 56 54 Z" fill="#ea580c" />
          {/* Hero crimson maple leaf */}
          <path
            d="M32 18 L35 28 L44 25 L39 34 L47 39 L36 41 L32 49 L28 41 L17 39 L25 34 L20 25 L29 28 Z"
            fill="#ef4444"
            stroke="#fde68a"
            strokeWidth="1.1"
          />
          {/* Ginkgo fan leaf */}
          <path d="M46 42 Q54 32 58 42 Q52 46 46 42 Z" fill="#fbbf24" />
        </svg>
      );

    case "winter-snowman":
      return (
        <svg
          width={s}
          height={s}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={bursting ? "pmx-sprop-hop" : "pmx-sprop-breathe"}
        >
          {/* Snow drift base */}
          <ellipse cx="32" cy="57" rx="20" ry="4" fill="#e0f2fe" opacity="0.65" />
          {/* Snowman lower & upper body */}
          <circle cx="32" cy="45" r="12" fill="#f8fafc" stroke="#bae6fd" strokeWidth="1.4" />
          <circle cx="32" cy="27" r="8.5" fill="#ffffff" stroke="#bae6fd" strokeWidth="1.4" />
          {/* Scarf */}
          <rect x="23.5" y="33" width="17" height="3.8" rx="1.8" fill="#ef4444" />
          <path d="M36 36 L39 44 L34.5 44 Z" fill="#dc2626" />
          {/* Face & Carrot Nose */}
          <circle cx="29" cy="25.5" r="1.2" fill="#0f172a" />
          <circle cx="35" cy="25.5" r="1.2" fill="#0f172a" />
          <polygon points="32,27 39,28.5 32,30" fill="#f97316" />
          {/* Mini top hat */}
          <rect x="24" y="17.5" width="16" height="2.4" rx="1" fill="#1e293b" />
          <rect x="26.5" y="10" width="11" height="8" rx="1.5" fill="#334155" />
          <rect x="26.5" y="15.5" width="11" height="2" fill="#ef4444" />
          {/* Buttons */}
          <circle cx="32" cy="43" r="1.2" fill="#334155" />
          <circle cx="32" cy="48" r="1.2" fill="#334155" />
        </svg>
      );
  }
}
