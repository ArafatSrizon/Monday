import type {
  BriefingReport,
  ChatMessage,
  FolderPermission,
  MemoryItem,
  MondayConfig,
  PermissionSettings,
} from '../shared/types.js';

export const DEFAULT_CONFIG: MondayConfig = {
  ownerName: 'Srizon',
  voice: 'Kore',
  ttsEnabled: true,
  autoSpeak: true,
  personalityNote:
    'Calm, direct, articulate, lightly dry-witted when appropriate, and willing to challenge flawed assumptions while respecting the owner.',
  voiceSettings: {
    speed: 1.0,
    volume: 0.92,
    languagePreference: 'auto',
    gender: 'female',
    wakeWordEnabled: false,
    allowInterrupt: true,
    listeningMode: 'push-to-talk',
    preferredMicId: '',
    preferredSpeakerId: '',
  },
};

export const DEFAULT_FOLDERS: FolderPermission[] = [
  {
    id: 'folder_notes',
    label: 'Working Notes',
    relativePath: 'notes',
    access: 'read-write',
    protected: false,
  },
  {
    id: 'folder_reports',
    label: 'Saved Reports',
    relativePath: 'reports',
    access: 'read-write',
    protected: false,
  },
  {
    id: 'folder_personal',
    label: 'Personal Documents',
    relativePath: 'documents',
    access: 'read',
    protected: true,
  },
  {
    id: 'folder_credentials',
    label: 'Browser & Auth Stores',
    relativePath: 'credentials',
    access: 'none',
    protected: true,
  },
];

export const DEFAULT_PERMISSIONS: PermissionSettings = {
  computerControlEnabled: true,
  internetAccessEnabled: true,
  microphoneEnabled: true,
  allowRoutineFileWrites: true,
  requireUiForLevel2: true,
  folders: DEFAULT_FOLDERS,
};

export const INITIAL_MEMORIES: MemoryItem[] = [
  {
    id: 'mem_owner',
    key: 'Owner Identity',
    value: 'Primary owner is Srizon (alias Arafat configurable in Config). All high-impact operations require explicit owner confirmation.',
    category: 'rule',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mem_style',
    key: 'Communication Style',
    value: 'Prefers concise, direct, well-structured briefings with grounded sources and clean visual data panels.',
    category: 'preference',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mem_devices',
    key: 'Companion Ecosystem',
    value: 'Uses a Windows host as the primary Monday engine paired with an Android companion client sharing history and memory.',
    category: 'project',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mem_safety',
    key: 'Boundary Policy',
    value: 'Four-tier computer control active: Level 0 observe, Level 1 routine, Level 2 explicit UI confirmation, Level 3 permanently blocked.',
    category: 'rule',
    updatedAt: new Date().toISOString(),
  },
];

export const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'msg_welcome',
    role: 'assistant',
    content:
      "Evening, Srizon. Core is online, permissions are locked to four-tier boundaries, and your reference VR briefing is staged on standby. Say the word or tap Report to put it on screen, or ask me to run a fresh grounded research brief.",
    source: 'desktop',
    timestamp: new Date().toISOString(),
    permissionLevel: 0,
    reportId: 'rep_state_of_vr',
  },
];

export const REFERENCE_VR_REPORT: BriefingReport = {
  id: 'rep_state_of_vr',
  topic: 'State of VR & Spatial Computing',
  headline: 'STATE OF VR',
  summary:
    'Spatial computing hardware has shifted toward lighter pancake optics, mixed-reality passthrough, and lower standalone entry prices. Adoption remains strongest in fitness, simulation, and focused media rather than full-day desktop replacement.',
  createdAt: new Date().toISOString(),
  durationSec: 4,
  isReferenceSample: true,
  sources: [
    { title: 'IDC Worldwide AR/VR Headset Tracker', url: 'https://www.idc.com/tracker/showproductinfo.jsp?containerId=IDC_P35904' },
    { title: 'Steam Hardware & Software Survey', url: 'https://store.steampowered.com/hwsurvey' },
    { title: 'Meta Reality Labs Investor Overview', url: 'https://investor.atmeta.com' },
    { title: 'OpenXR Industry Standard Spec', url: 'https://www.khronos.org/openxr/' },
    { title: 'IEEE Spectrum Optical Displays Brief', url: 'https://spectrum.ieee.org' },
  ],
  blocks: [
    {
      id: 'b_optics',
      type: 'narrative',
      kicker: 'Hardware Shift',
      title: 'PANCAKE OPTICS STANDARDIZE',
      body: 'Folded optical stacks cut visor thickness by over 35% versus Fresnel generations. Edge-to-edge sharpness now makes reading multi-window prose comfortable for 45-to-60 minute sessions.',
      sourceIndex: 4,
      span: 'sm',
    },
    {
      id: 'b_market',
      type: 'narrative',
      kicker: 'Market Reality',
      title: 'MIXED REALITY LEADS DEMAND',
      body: 'Low-latency color passthrough reframed headsets as room-aware canvases. Standalone units priced under $500 continue to generate the bulk of consumer volume while pro headsets anchor enterprise training.',
      sourceIndex: 0,
      span: 'sm',
    },
    {
      id: 'b_hero_media',
      type: 'media',
      kicker: 'Hardware Plate',
      title: 'SPATIAL HEADSET ARCHITECTURE',
      imageUrl: '/src/assets/images/hud_vr_headset_studio_1797702592626.jpg',
      imageCaption: 'Reference optical enclosure showing curved visor sensors and balanced rear battery strap.',
      span: 'hero',
    },
    {
      id: 'b_thumb_rack',
      type: 'media',
      kicker: 'Compute Layer',
      title: 'CLOUD & LOCAL STREAMING',
      imageUrl: '/src/assets/images/hud_neural_compute_rack_1797702593862.jpg',
      imageCaption: 'Dedicated host compute enables wireless PC-VR rendering over Wi-Fi 6E/7 links.',
      span: 'sm',
    },
    {
      id: 'b_chart_adoption',
      type: 'chart',
      kicker: 'Adoption Index',
      title: 'STANDALONE SHARE BY SEGMENT',
      chartNote: 'Relative share across active headset categories (illustrative reference snapshot).',
      chartData: [
        { label: 'Gaming', value: 44, unit: '%' },
        { label: 'Fitness', value: 21, unit: '%' },
        { label: 'Media', value: 18, unit: '%' },
        { label: 'Training', value: 11, unit: '%' },
        { label: 'Design', value: 6, unit: '%' },
      ],
      span: 'sm',
    },
    {
      id: 'b_chart_latency',
      type: 'chart',
      kicker: 'Display Metrics',
      title: 'PASSTHROUGH LATENCY (MS)',
      chartNote: 'Lower photon-to-photon delay reduces visual fatigue during seated desk work.',
      chartData: [
        { label: 'Gen 1', value: 38, unit: 'ms' },
        { label: 'Gen 2', value: 24, unit: 'ms' },
        { label: 'Gen 3', value: 16, unit: 'ms' },
        { label: 'Flagship', value: 12, unit: 'ms' },
      ],
      span: 'sm',
    },
    {
      id: 'b_software',
      type: 'list',
      kicker: 'Ecosystem',
      title: 'OPENXR & RUNTIME CONSOLIDATION',
      bullets: [
        'Cross-vendor runtime support reduces engine porting overhead.',
        'Hand + eye tracking now pair as primary low-effort inputs.',
        'Local AI agents begin anchoring spatial task panels beside work.',
      ],
      sourceIndex: 3,
      span: 'sm',
    },
    {
      id: 'b_chart_price',
      type: 'chart',
      kicker: 'Price Tiers',
      title: 'WEIGHT REDUCTION BY GEN (G)',
      chartNote: 'Front-visor mass trend excluding rear counterweight.',
      chartData: [
        { label: '2019', value: 570, unit: 'g' },
        { label: '2021', value: 503, unit: 'g' },
        { label: '2023', value: 430, unit: 'g' },
        { label: '2026', value: 340, unit: 'g' },
      ],
      span: 'sm',
    },
    {
      id: 'b_chart_retention',
      type: 'chart',
      kicker: 'Session Profile',
      title: 'AVG SESSION MINUTES',
      chartNote: 'Typical uninterrupted session length by workload type.',
      chartData: [
        { label: 'Quick', value: 14, unit: 'm' },
        { label: 'Fit', value: 28, unit: 'm' },
        { label: 'Play', value: 46, unit: 'm' },
        { label: 'Film', value: 78, unit: 'm' },
      ],
      span: 'sm',
    },
    {
      id: 'b_metric',
      type: 'metric',
      kicker: 'Reference Scale',
      title: 'ESTIMATED ACTIVE BASE',
      metricValue: '≈20m',
      metricCaption: 'Reference baseline of recurring consumer VR/MR headsets worldwide. Run a live Research query to fetch fresh web-grounded numbers.',
      span: 'sm',
    },
    {
      id: 'b_mobile_thumb',
      type: 'media',
      kicker: 'Companion Link',
      title: 'HOST-TO-PHONE HANDOFF',
      imageUrl: '/src/assets/images/hud_mobile_sync_desk_1797702593940.jpg',
      imageCaption: 'Pair your Android device to review briefing cards and approve sensitive actions remotely.',
      span: 'sm',
    },
    {
      id: 'b_outlook',
      type: 'narrative',
      kicker: 'Assessment',
      title: 'KEY BOTTLENECK: BATTERY & HEAT',
      body: 'Optical clarity crossed the usability bar. Next breakthroughs hinge on silicon efficiency, micro-OLED yield pricing, and tethered pocket compute pucks that lift mass off the brow.',
      span: 'sm',
    },
  ],
};
