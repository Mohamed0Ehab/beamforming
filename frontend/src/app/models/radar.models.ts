export interface Body {
  id: number;
  x: number;
  y: number;
  size: number;
}

export interface Detection {
  angle: number;
  peakVal: number;
  measuredWidth: number;
  beamWidth: number;
  bodyWidth: number;
  estSize: number;
  estDist: number;
  confidence: number;
  resolved: boolean;
}

export interface TruthEntry {
  bodyId: number;
  color: string;
  trueSize: number;
  trueDist: number;
  trueAngle: number;
  matchedIdx: number | null;
  angleDiff: number | null;
  estSize: number | null;
  sizeError: number | null;
}

export interface RadarState {
  scanAngle: number;
  beamWidth: number;
  M: number;
  scanSpeed: number;
  beamWidthOverride: number;
  noise: number;
  detectionThreshold: number;
  scanMode: string;
  modeLabel: string;
  modeDesc: string;
  bodies: Body[];
  sigBuf: number[];
  peakBuf: number[];
  written: number[];
  bufN: number;
  bufStep: number;
  stableMaxV: number;
  detections: Detection[];
  fullSweepDone: boolean;
  sweepPct: number;
  truth: TruthEntry[];
}
