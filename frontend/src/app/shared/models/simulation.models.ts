export interface SimParams {
  frequency: number;        // Hz
  spacing: number;          // meters
  num_elements: number;
  steering_angle: number;   // degrees
  focal_depth: number;      // meters (0 = plane wave / far field)
  amplitude: number;        // 0–1
  snr: number;              // 0–1000
  window_type: WindowType;
  grid_size: GridSize;
}

export type WindowType = 'normal' | 'rectangular' | 'hanning' | 'hamming' | 'blackman';
export type GridSize = 64 | 128 | 256;

export interface SimResult {
  heatmap: number[][];
  beam_profile: BeamProfile;
  debug: DebugInfo;
  params: SimParams;
}

export interface BeamProfile {
  angles: number[];
  magnitudes: number[];
  magnitudes_db: number[];
}

export interface DebugInfo {
  wavelength: number;
  wavelength_mm: number;
  k: number;
  frequency: number;
  frequency_ghz: number;
  element_positions: [number, number][];
  steering_phases_rad: number[];
  steering_phases_deg: number[];
  weights: number[];
  computation_time_ms: number;
  grid_extent: number;
  x_range: [number, number];
  y_range: [number, number];
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  icon: string;
  params: SimParams;
}

// ── MU-MIMO types (used by mimo-panel) ──────────────────────────────

export interface MimoUser {
  id: number;
  doa_deg: number;      // Direction of Arrival in degrees
}

export interface MimoParams {
  users: MimoUser[];
  num_antennas: number;  // N — must be >= K (num users)
  frequency: number;     // Hz
  spacing: number;       // metres
  snr_db: number;
  window_type: WindowType;
}

export interface MimoUserResult {
  user_id: number;
  sinr_db: number;
  rate_bpHz: number;     // Shannon capacity bits/s/Hz
}

export interface MimoResult {
  users: MimoUserResult[];
  total_rate_bpHz: number;
  spectral_eff_bpHz: number;    // per-user average
  precoder_norm: number;        // Frobenius norm of W
  channel_condition: number;    // condition number kappa(H)
  // Raw precoder columns for visualisation (real part, normalised magnitudes)
  W_real: number[][];           // shape [num_antennas][num_users]
  W_imag: number[][];
  // Per-user beam patterns for canvas rendering
  beam_patterns: { angles_deg: number[]; magnitudes: number[] }[];
  sinr_db: number[];            // shorthand array [K]
}
