import React from 'react';

const AMBIENT_SNOWFLAKES: Array<{
  left: string;
  size: number;
  dur: number;
  delay: number;
  drift: number;
  opacity: number;
}> = [
  { left: '4%', size: 4.5, dur: 17, delay: -2, drift: 14, opacity: 0.34 },
  { left: '11%', size: 3.2, dur: 22, delay: -9, drift: -12, opacity: 0.24 },
  { left: '19%', size: 5.0, dur: 19, delay: -5, drift: 16, opacity: 0.30 },
  { left: '27%', size: 3.4, dur: 24, delay: -14, drift: -10, opacity: 0.22 },
  { left: '35%', size: 4.2, dur: 20, delay: -7, drift: 11, opacity: 0.26 },
  { left: '44%', size: 3.0, dur: 25, delay: -18, drift: -14, opacity: 0.20 },
  { left: '53%', size: 4.6, dur: 18, delay: -4, drift: 13, opacity: 0.28 },
  { left: '62%', size: 3.5, dur: 23, delay: -12, drift: -11, opacity: 0.22 },
  { left: '71%', size: 5.2, dur: 19, delay: -8, drift: 15, opacity: 0.32 },
  { left: '79%', size: 3.3, dur: 21, delay: -16, drift: -13, opacity: 0.24 },
  { left: '88%', size: 4.8, dur: 17, delay: -6, drift: 12, opacity: 0.32 },
  { left: '95%', size: 3.6, dur: 22, delay: -11, drift: -15, opacity: 0.26 }
];

/**
 * Non-interactive, zero-clutter Festive Christmas UI backdrop for Shelves & Reading Room tabs.
 * Adds gentle ambient snowfall and a delicate scalloped evergreen & fairy-light valance at the top edge.
 */
export const FestiveTabBackdrop = React.memo(function FestiveTabBackdrop({
  isLight
}: {
  isLight: boolean;
}) {
  const bulbFill = isLight ? '#d8ccb9' : '#ffe4a3';
  const pineStroke = isLight ? '#1f4428' : '#254d2f';
  const pineHighlight = isLight ? '#31633d' : '#356b42';

  return (
    <>
      <style>{`
        @keyframes shelfFestiveSnowDrift {
          0% {
            transform: translate3d(0, -24px, 0);
          }
          50% {
            transform: translate3d(var(--snow-drift, 12px), 50vh, 0);
          }
          100% {
            transform: translate3d(0, 104vh, 0);
          }
        }
        @keyframes shelfFestiveBulbTwinkle {
          0%, 100% {
            opacity: 0.72;
          }
          50% {
            opacity: 1;
          }
        }
      `}</style>

      {/* Whisper-soft drifting background snowflakes (100% pointer-events: none) */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          overflow: 'hidden',
          pointerEvents: 'none',
          zIndex: 1
        }}
      >
        {AMBIENT_SNOWFLAKES.map((f, idx) => (
          <div
            key={idx}
            style={
              {
                position: 'absolute',
                top: -12,
                left: f.left,
                width: f.size,
                height: f.size,
                borderRadius: '50%',
                background: isLight
                  ? 'radial-gradient(circle, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.2) 75%, transparent 100%)'
                  : 'radial-gradient(circle, rgba(255,248,236,0.92) 0%, rgba(255,248,236,0.18) 75%, transparent 100%)',
                boxShadow: isLight ? '0 1px 4px rgba(110, 90, 65, 0.14)' : 'none',
                opacity: isLight ? Math.min(0.62, f.opacity * 1.55) : f.opacity,
                '--snow-drift': `${f.drift}px`,
                animation: `shelfFestiveSnowDrift ${f.dur}s linear ${f.delay}s infinite`
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      {/* Delicate Top Evergreen & Twinkling Fairy-Light Valance tucked softly along the top ceiling */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: 36,
          pointerEvents: 'none',
          zIndex: 36,
          opacity: isLight ? 0.88 : 0.94
        }}
      >
        <svg
          width="100%"
          height="36"
          viewBox="0 0 1200 36"
          preserveAspectRatio="none"
          style={{ display: 'block', overflow: 'visible' }}
        >
          {/* 4 Graceful Evergreen Garland Swags */}
          <path
            d="M -10,2 Q 150,24 300,3 Q 450,24 600,3 Q 750,24 900,3 Q 1050,24 1210,2"
            fill="none"
            stroke={pineStroke}
            strokeWidth="8.5"
            strokeLinecap="round"
          />
          <path
            d="M -10,2 Q 150,24 300,3 Q 450,24 600,3 Q 750,24 900,3 Q 1050,24 1210,2"
            fill="none"
            stroke={pineHighlight}
            strokeWidth="4.2"
            strokeDasharray="10 8"
            strokeLinecap="round"
          />
        </svg>

        {/* Crisp non-stretched Holly Berries & Twinkling Fairy Bulbs positioned proportionally */}
        <div style={{ position: 'absolute', inset: 0 }}>
          {[12.5, 37.5, 62.5, 87.5].map((pct, i) => (
            <div
              key={`swag-bulb-${i}`}
              style={{
                position: 'absolute',
                left: `${pct}%`,
                top: 13,
                width: 7,
                height: 8.5,
                marginLeft: -3.5,
                borderRadius: '50%',
                background: bulbFill,
                boxShadow: isLight
                  ? '0 1px 2px rgba(0,0,0,0.22)'
                  : '0 0 10px 3px rgba(255, 206, 115, 0.65)',
                animation: isLight
                  ? 'none'
                  : `shelfFestiveBulbTwinkle ${2.4 + (i % 2) * 0.6}s ease-in-out ${i * 0.4}s infinite`
              }}
            />
          ))}
          {[25, 50, 75].map((pct, i) => (
            <div
              key={`swag-berry-${i}`}
              style={{
                position: 'absolute',
                left: `${pct}%`,
                top: 4,
                marginLeft: -6,
                display: 'flex',
                gap: 1.5
              }}
            >
              <span
                style={{
                  width: 5.5,
                  height: 5.5,
                  borderRadius: '50%',
                  background: '#cc1f28',
                  boxShadow: 'inset -1px -1px 2px rgba(0,0,0,0.35)'
                }}
              />
              <span
                style={{
                  width: 5.5,
                  height: 5.5,
                  borderRadius: '50%',
                  background: '#dc2832',
                  marginTop: 2,
                  boxShadow: 'inset -1px -1px 2px rgba(0,0,0,0.35)'
                }}
              />
            </div>
          ))}
        </div>
      </div>
    </>
  );
});

/**
 * Miniature Sculpted Cast-Bronze Christmas Tree Bookend SVG
 * Placed beside the rightmost spine in ShelvesView & Spine Spectrum to mirror the 3D shelf!
 */
export const MiniBronzeTreeBookend = React.memo(function MiniBronzeTreeBookend({
  height = 54
}: {
  height?: number;
}) {
  const width = Math.round(height * 0.62);
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 38 62"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block', filter: 'drop-shadow(0 3px 5px rgba(0,0,0,0.35))' }}
    >
      <defs>
        <linearGradient id="bronzeTreeGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#dfb673" />
          <stop offset="48%" stopColor="#a67240" />
          <stop offset="100%" stopColor="#694321" />
        </linearGradient>
      </defs>
      {/* Vertical bronze book-stop fin */}
      <rect x="1" y="18" width="3" height="41" rx="1" fill="#8b5c30" />
      {/* Dark slate plinth + snow dust */}
      <rect x="1" y="57" width="35" height="5" rx="1.5" fill="#1e1915" />
      <path d="M12 57.2 Q23 55 34 57.2 Z" fill="#f3f4f6" opacity="0.9" />
      {/* Trunk */}
      <rect x="18" y="50" width="5" height="7" fill="#7c5028" />
      {/* 4 Layered Bronze Fir Tiers */}
      <polygon points="20.5,33 8,51 33,51" fill="url(#bronzeTreeGrad)" />
      <polygon points="20.5,23 10,39 31,39" fill="url(#bronzeTreeGrad)" />
      <polygon points="20.5,14 12.5,28 28.5,28" fill="url(#bronzeTreeGrad)" />
      <polygon points="20.5,7 15,18 26,18" fill="url(#bronzeTreeGrad)" />
      {/* Star Finial */}
      <polygon
        points="20.5,1 22,4.5 25.8,4.8 22.9,7.2 23.8,10.8 20.5,8.8 17.2,10.8 18.1,7.2 15.2,4.8 19,4.5"
        fill="#f0ca82"
      />
      {/* Tiny Champagne Bronze Beads */}
      <circle cx="15" cy="46" r="1.4" fill="#f3d292" />
      <circle cx="26" cy="45" r="1.4" fill="#f3d292" />
      <circle cx="17" cy="34" r="1.3" fill="#f3d292" />
      <circle cx="24" cy="24" r="1.2" fill="#f3d292" />
    </svg>
  );
});

/**
 * Reusable Top Evergreen Garland & Fairy-Light Strip for 2D Mini Wooden Shelf Bays
 * (Used inside ShelvesView cards and ReadingRoomView Spine Spectrum!)
 */
export const MiniShelfGarlandTrim = React.memo(function MiniShelfGarlandTrim({
  isLight
}: {
  isLight: boolean;
}) {
  const bulbFill = isLight ? '#d8ccb9' : '#ffe4a3';
  const bulbGlow = isLight ? 'none' : '0 0 8px 2px rgba(255, 204, 112, 0.62)';

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'relative',
        height: 16,
        margin: '-10px -8px 4px',
        pointerEvents: 'none'
      }}
    >
      <svg
        width="100%"
        height="16"
        viewBox="0 0 300 16"
        preserveAspectRatio="none"
        style={{ display: 'block', overflow: 'visible' }}
      >
        <path
          d="M 0,2 Q 50,14 100,2 Q 150,14 200,2 Q 250,14 300,2"
          fill="none"
          stroke="#21462a"
          strokeWidth="5.5"
          strokeLinecap="round"
        />
        <path
          d="M 0,2 Q 50,14 100,2 Q 150,14 200,2 Q 250,14 300,2"
          fill="none"
          stroke="#336940"
          strokeWidth="2.5"
          strokeDasharray="6 5"
          strokeLinecap="round"
        />
      </svg>

      {[16.5, 50, 83.5].map((pct, idx) => (
        <span
          key={`mb-${idx}`}
          style={{
            position: 'absolute',
            left: `${pct}%`,
            top: 7,
            width: 5.5,
            height: 6.5,
            marginLeft: -2.75,
            borderRadius: '50%',
            background: bulbFill,
            boxShadow: bulbGlow
          }}
        />
      ))}
      {[33.3, 66.6].map((pct, idx) => (
        <span
          key={`mr-${idx}`}
          style={{
            position: 'absolute',
            left: `${pct}%`,
            top: 1,
            width: 5,
            height: 5,
            marginLeft: -2.5,
            borderRadius: '50%',
            background: '#cc1f28'
          }}
        />
      ))}
    </div>
  );
});
