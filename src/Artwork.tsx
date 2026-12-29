// A single diagram for the handoff. The same orbit appears on both devices.
export function Artwork() {
  const orbit = (
    <g fill="none" stroke="currentColor" strokeWidth="1.55">
      <circle r="28" />
      <path d="M-38 0H37m-37 35v-72" opacity=".45" strokeDasharray="2 2" />
      <path d="M0 0l21-18.52M5 0q0-2-1.3-3.3M21-18.52l16 18m-1-7.5 1 7.5-7-2" />
      <circle cx="21" cy="-18.5" r="3" fill="currentColor" />
    </g>
  )
  return (
    <svg viewBox="0 0 380 216" className="art" fill="none" aria-hidden="true">
      <defs>
        <pattern id="note-grid" width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="5" cy="5" r=".8" fill="#a9a89d" />
        </pattern>
        <pattern
          id="hatch"
          width="3"
          height="3"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(32)"
        >
          <path d="M0 0V3" stroke="currentColor" strokeWidth="1.3" />
        </pattern>
      </defs>
      <g transform="translate(143 36) rotate(7 105 77)">
        <rect x="6" y="8" width="207" height="154" rx="15" fill="url(#hatch)" />
        <rect width="207" height="154" rx="15" fill="#1b1c19" stroke="currentColor" strokeWidth="1.4" />
        <rect x="8" y="8" width="191" height="138" rx="8" fill="#fffcf2" />
        <rect x="8" y="8" width="191" height="138" rx="8" fill="url(#note-grid)" opacity=".6" />
        <path
          d="M23 26h58m-58 7h37M117 56h61m-61 10h53m-53 10h62m-62 10h38"
          stroke="#262723"
          strokeWidth="2.2"
        />
        <path d="M117 76h40" stroke="#ff582d" opacity=".58" strokeWidth="8" />
        <rect x="22" y="46" width="83" height="83" rx="2" fill="#ff582d" />
        <g transform="translate(63 87)" color="#1b1c19">
          {orbit}
        </g>
        <path d="M118 116q11 16 28-8t33 1m-47 18 46-5" stroke="#1c1c17" strokeWidth="1.6" />
        <path d="M102 4h3" stroke="#8c8c84" strokeLinecap="round" />
      </g>
      <g transform="translate(24 21) rotate(-10 48 84)">
        <rect x="6" y="8" width="94" height="168" rx="17" fill="url(#hatch)" />
        <rect width="94" height="168" rx="17" fill="#1b1c19" stroke="currentColor" strokeWidth="1.4" />
        <rect x="6" y="25" width="82" height="101" rx="3" fill="#ff582d" />
        <g transform="translate(47 76) scale(.84)" color="#1b1c19">
          {orbit}
        </g>
        <path stroke="#fff" strokeWidth="2" d="M13 43V33h10m48 0h10v10m0 65v10H71m-48 0H13v-10" />
        <path d="M38 13h18" stroke="#a6a69e" strokeWidth="2" strokeLinecap="round" />
        <circle cx="47" cy="146" r="10" fill="white" />
        <circle cx="47" cy="146" r="13" stroke="white" strokeWidth="1.4" />
      </g>
      <path d="M103 37Q134 2 181 26" stroke="#ff582d" strokeWidth="2.3" strokeDasharray="5 4" />
      <path d="m175 14 6 12-13 2" stroke="#ff582d" strokeWidth="2.5" />
    </svg>
  )
}
