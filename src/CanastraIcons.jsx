// Themed icons with the same props as lucide-react: size, strokeWidth, className, color.
const Icon = ({ size = 24, strokeWidth = 2, color = 'currentColor', children, ...rest }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" {...rest}>
    {children}
  </svg>
);

// Landing logo (replaces Trophy)
export const ScorePad = (props) => (
  <Icon {...props}>
    <path d="M20 10V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4" />
    <path d="M8 2v4" />
    <path d="M12 2v4" />
    <path d="M16 2v4" />
    <path d="M10.500 9c.7 1.700 3 2.500 3 4.400a1.600 1.600 0 0 1-3 .8a1.600 1.600 0 0 1-3-.8c0-1.900 2.300-2.700 3-4.400Z" />
    <path d="M10.500 14.200V17" />
    <path d="M19.6 12.6a1.9 1.9 0 0 1 2.7 2.7L16 21.6l-3.4.8.8-3.5Z" />
  </Icon>
);

// Start New Match (replaces Play)
export const DealCards = (props) => (
  <Icon {...props}>
    <path d="M11 5.5h7a2 2 0 0 1 2 2V20a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V7.500a2 2 0 0 1 2-2Z" />
    <path d="M5.700 17.600L3.100 6.300a2 2 0 0 1 1.500-2.400l6.500-1.500a2 2 0 0 1 2 .7" />
    <path d="M14.500 10c.7 1.700 3 2.700 3 4.700a1.600 1.600 0 0 1-3 .9a1.600 1.600 0 0 1-3-.9c0-2 2.300-3 3-4.700Z" />
    <path d="M14.500 15.600V18" />
  </Icon>
);

// Dashboard & Metrics (replaces BarChart2)
export const ScoreChart = (props) => (
  <Icon {...props}>
    <path d="M6 4h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
    <path d="M8 2v4" />
    <path d="M12 2v4" />
    <path d="M16 2v4" />
    <path d="M8 18v-3" />
    <path d="M12 18v-8" />
    <path d="M16 18v-5" />
  </Icon>
);

// Game Register (replaces BookOpen)
export const GameLog = (props) => (
  <Icon {...props}>
    <path d="M6 4h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
    <path d="M8 2v4" />
    <path d="M12 2v4" />
    <path d="M16 2v4" />
    <path d="M8 10h8" />
    <path d="M8 14h8" />
    <path d="M8 18h4" />
  </Icon>
);

// Player Register (replaces Users)
export const PlayerCard = (props) => (
  <Icon {...props}>
    <path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" />
    <path d="M12 7a2.500 2.500 0 1 1 0 5a2.500 2.500 0 0 1 0-5Z" />
    <path d="M8 18a4 4 0 0 1 8 0" />
    <path d="M8 5.500h.01" />
  </Icon>
);

// Edit buttons (replaces Edit2)
export const Pen = (props) => (
  <Icon {...props}>
    <path d="M16.500 3.500a2.830 2.830 0 0 1 4 4L8 20l-5 1 1-5Z" />
    <path d="M14 6l4 4" />
    <path d="M4 16l4 4" />
  </Icon>
);

// Record Round (replaces Plus)
export const RecordRound = (props) => (
  <Icon {...props}>
    <path d="M20 10V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4" />
    <path d="M8 2v4" />
    <path d="M12 2v4" />
    <path d="M16 2v4" />
    <path d="M8 11h5" />
    <path d="M10.500 8.500v5" />
    <path d="M19.6 12.6a1.9 1.9 0 0 1 2.7 2.7L16 21.6l-3.4.8.8-3.5Z" />
  </Icon>
);

// Match Over (replaces Trophy) (drop the fill prop)
export const WinningCard = (props) => (
  <Icon {...props}>
    <path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" />
    <path d="M9 14.500l-.5-5 2 1.700L12 8.500l1.500 2.700 2-1.700-.5 5Z" />
    <path d="M10 18h4" />
  </Icon>
);
