import { Camera, Images } from 'lucide-react'

export function Artwork({ receive = false }: { receive?: boolean }) {
  const id = receive ? 'tab' : 'cam'
  const url = (s: string) => 'url(#' + id + s + ')'
  const accent = receive ? '#18baa8' : '#7565ff'
  const shade = receive ? '#0a9a90' : '#5431ed'
  const edge = receive ? '#c1fbf1' : '#dbd7ff'
  const sparkle = (x: number, y: number, r: number, c = accent) => (
    <path
      transform={'translate(' + x + ' ' + y + ') scale(' + r / 12 + ')'}
      d="M-12 0Q-2 -2 0 -12Q2 -2 12 0Q2 2 0 12Q-2 2 -12 0"
      fill={c}
    />
  )
  return (
    <svg aria-hidden="true" viewBox="0 0 380 246" className="art">
      <defs>
        {Object.entries({
          case: ['#a4a7c7', '#f3f4ff', '#aaaec6', '#818598', '#c5c6d7'],
          rim: ['#fdfdff', '#c9cde4', '#f1f4ff'],
          ink: ['#414762', '#16182d'],
          sky: ['#78adff', '#b6ddff', '#ffdfce'],
          hill: ['#8c96ff', '#626fe7'],
          front: ['#5d68eb', '#3530af'],
          near: ['#4943cb', '#212166'],
          badge: [edge, accent, shade],
          sheet: ['#ffffff', '#eeeefd'],
          aqua: ['#a9eefa', '#b9fbe6'],
          peach: ['#ffc0aa', '#ffe5b0'],
        }).map(([k, colors]) => (
          <linearGradient
            key={k}
            id={id + k}
            x1="0"
            y1="0"
            x2={['sky', 'front', 'hill', 'case'].includes(k) ? 0 : 1}
            y2="1"
          >
            {colors.map((c, i) => (
              <stop key={c + i} offset={i / (colors.length - 1)} stopColor={c} />
            ))}
          </linearGradient>
        ))}
        <filter id={id + 'b'} x="-70%" y="-200%" width="240%" height="500%">
          <feGaussianBlur stdDeviation="8" />
        </filter>
        <filter id={id + 'shadow'} x="-60%" y="-60%" width="230%" height="250%">
          <feDropShadow
            dx="1"
            dy="6"
            stdDeviation="5"
            floodColor={receive ? '#176563' : '#372783'}
            floodOpacity=".23"
          />
        </filter>
        <clipPath id={id + 'view'}>
          <rect width="100" height="100" rx="5" />
        </clipPath>
        <g id={id + 'landscape'} clipPath={'url(#' + id + 'view)'}>
          <path fill={url('sky')} d="M0 0h100v100H0z" />
          <circle cx="68" cy="29" r={receive ? 11 : 12} fill="#fff6cf" />
          <path
            d="M-4 30q3-8 11-6 4-10 13-5 4 1 5 6 7-1 9 5zM74 47q2-4 7-4 4-7 10-4 4 1 5 5 6-2 7 3"
            fill="#fff"
            opacity=".81"
          />
          <path d="M-5 71L22 42q5-6 11-1L56 64 75 50Q79 47 84 52L111 76V110H-4Z" fill={url('hill')} />
          <path d="M-4 55Q28 60 54 78L101 58V105H-5Z" fill={url('front')} />
          <path d="M-2 93Q36 88 61 71Q91 52 103 55V102H0Z" fill={url('near')} />
        </g>
      </defs>
      <ellipse
        cx={194}
        cy="217"
        rx={receive ? 99 : 79}
        ry="9"
        fill={shade}
        opacity=".17"
        filter={url('b')}
      />
      <circle cx={receive ? 70 : 89} cy={receive ? 72 : 93} r="4" fill={accent} opacity=".42" />
      <circle cx={receive ? 316 : 289} cy={receive ? 112 : 121} r="3" fill={accent} opacity=".47" />
      {sparkle(receive ? 91 : 94, receive ? 44 : 143, 10, accent)}
      {sparkle(receive ? 280 : 260, receive ? 39 : 61, 14, accent)}
      {sparkle(receive ? 300 : 280, receive ? 55 : 40, 6, receive ? '#7bd9c6' : '#aca5ff')}
      {!receive ? (
        <g transform="translate(125 21) rotate(-11 56 96)" filter={url('shadow')}>
          <rect x="-6" y="43" width="6" height="17" rx="3" fill="#9092b2" />
          <rect x="-6" y="64" width="6" height="28" rx="3" fill="#9092b2" />
          <rect
            x="-4"
            y="1"
            width="116"
            height="202"
            rx="23"
            fill={url('case')}
            stroke="#9195ba"
            strokeWidth=".8"
          />
          <rect width="114" height="201" rx="22" fill={url('rim')} stroke="#eef0ff" />
          <rect x="3" y="3" width="108" height="195" rx="19" fill={url('ink')} />
          <rect x="40" y="9" width="30" height="8" rx="4" fill="#12152a" />
          <circle cx="64" cy="13" r="2" fill="#475073" />
          <use href={'#' + id + 'landscape'} transform="translate(8 29) scale(.98 1.2)" />
          <g fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round">
            <path d="M21 54V46q0-4 4-4h9m46 0h9q4 0 4 4v8M21 124v8q0 4 4 4h9m46 0h9q4 0 4-4v-8" />
            <circle cx="57" cy="171" r="14" />
          </g>
          <circle cx="57" cy="171" r="10.5" fill="#fff" />
          <rect x="17" y="165" width="13" height="13" rx="3" fill="#9ea6d3" />
          <circle cx="90" cy="171" r="7.5" fill="#444968" />
          <path d="M86 171a4 4 0 0 1 7-2m1 2a4 4 0 0 1-7 2" stroke="white" fill="none" strokeWidth="1.3" />
        </g>
      ) : (
        <g transform="translate(86 50) rotate(8 105 75)" filter={url('shadow')}>
          <rect x="-2" y="3" width="211" height="154" rx="18" fill={url('case')} stroke="#878ca2" />
          <rect width="210" height="154" rx="17" fill={url('rim')} stroke="#fff" />
          <rect x="3" y="3" width="204" height="148" rx="14" fill={url('ink')} />
          <rect x="11" y="11" width="188" height="132" rx="8" fill={url('sheet')} />
          <g fill="#9ba4ba">
            <circle cx="25" cy="23" r="2.7" fill="#6559fd" />
            <rect x="32" y="21" width="39" height="4.5" rx="2" />
            <rect x="165" y="21" width="11" height="4" rx="2" />
            <circle cx="184" cy="23" r="2.5" />
          </g>
          <use href={'#' + id + 'landscape'} transform="translate(20 34) scale(1.11 1)" />
          <g transform="translate(137 34)">
            <rect width="53" height="47" fill={url('aqua')} rx="5" />
            <circle cx="15" cy="15" r="6" fill="#fff5cc" />
            <path d="M0 37Q13 21 24 29T53 22v20q0 5-5 5H5q-5 0-5-5Z" fill="#46c7b1" />
            <path d="M0 30Q16 31 33 47H5q-5 0-5-5Z" fill="#159da3" />
            <rect y="53" width="53" height="47" fill={url('peach')} rx="5" />
            <circle cx="31" cy="73" r="10" fill="#fffad6" />
            <path d="M0 81Q20 90 53 72V95Q53 100 48 100H5Q0 100 0 95" fill="#ff9384" />
          </g>
          <g transform="translate(23 35) rotate(24)" filter={url('shadow')}>
            <rect width="10" height="124" rx="5" fill={url('sheet')} stroke="#dddff3" />
            <path d="M0 119 5 135 10 119" fill="white" />
            <path d="M4 132 5 136 6 132" stroke="#8c95a4" />
          </g>
        </g>
      )}
      <g
        transform={
          'translate(' + (receive ? 242 : 216) + ' 144) rotate(' + (receive ? -10 : 10) + ' 31 31)'
        }
        filter={url('shadow')}
      >
        <rect x="0" y="3" width="64" height="64" rx="19" fill={shade} />
        <rect width="64" height="64" rx="19" fill={url('badge')} stroke={edge} strokeWidth="1.3" />
        {receive ? (
          <Images x={14} y={14} width="36" height="36" color="white" strokeWidth="2.1" />
        ) : (
          <Camera x={13} y={13} width="38" height="38" color="white" strokeWidth="2.2" />
        )}
      </g>
    </svg>
  )
}
