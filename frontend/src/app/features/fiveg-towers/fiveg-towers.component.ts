import {
  Component, OnDestroy, ElementRef, ViewChild,
  AfterViewInit, HostListener, NgZone, inject, ChangeDetectorRef
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// ── Physical constants ────────────────────────────────────────────
const SPEED_OF_LIGHT = 3e8;
const TOWER_RADIUS_FRACTION = 0.30;

/**
 * 5G NR bandwidth per frequency band (3GPP-aligned).
 * Sub-6 GHz bands: up to 100 MHz channel BW.
 * mmWave bands (>24 GHz): up to 400 MHz channel BW.
 */
function bandwidthForFreq(hz: number): number {
  if (hz < 6e9) return 100e6;   // FR1: 100 MHz
  if (hz < 24e9) return 200e6;   // upper sub-6 / mid-band: 200 MHz
  return 400e6;                    // FR2 mmWave: 400 MHz
}

/**
 * Realistic frequency-dependent SNR at the receiver.
 *
 * Models four 5G-accurate effects:
 *  1. Free-space path loss: FSPL = (4πd/λ)²  → FSPL_dB = 20log(4πdf/c)
 *  2. mmWave atmospheric / oxygen absorption above ~24 GHz.
 *  3. DIRECTIONAL beam gain G(t,k) from ULA array factor + steering vector,
 *     replacing the old static 10·log10(N) isotropic term.
 *     On-axis users get full main-lobe gain; off-axis users get only side-lobe
 *     gain → angle-dependent SINR and throughput.
 *  4. Rayleigh small-scale fading injected separately via injectBeamGainIntoChannel().
 *
 * @param txPower_dBm       Mapped from tower.snr slider (0-60 → 10-46 dBm)
 * @param freq_hz           Carrier frequency in Hz
 * @param directionalGain_dB G(t,k) in dB from computeDirectionalGain()
 * @param dist_m            Distance user↔tower in metres (canvas-scaled)
 */
function effectiveSNR(
  txPower_dBm: number,
  freq_hz: number,
  directionalGain_dB: number,   // ← replaces static 10·log10(N)
  dist_m: number
): number {
  const dist = Math.max(dist_m, 1);
  const lambda = SPEED_OF_LIGHT / freq_hz;

  // 1. Free-space path loss (dB)
  const fspl_dB = 20 * Math.log10((4 * Math.PI * dist) / lambda);

  // 2. Atmospheric absorption (dB/km × km)
  const f_GHz = freq_hz / 1e9;
  let atm_dB_per_km = 0;
  if (f_GHz > 22) atm_dB_per_km += 0.05 * (f_GHz - 22);
  if (f_GHz > 57) atm_dB_per_km += 8.0 * Math.exp(-((f_GHz - 60) ** 2) / 20);
  const atm_dB = atm_dB_per_km * (dist / 1000);

  // 3. Directional beam gain — angle-dependent, derived from ULA array factor
  const arrayGain_dB = directionalGain_dB;

  // 4. Noise floor: kTBF, T=290K
  const noiseFigure_dB = f_GHz > 24 ? 8 : 5;
  const bw = bandwidthForFreq(freq_hz);
  const noiseFloor_dBm = -174 + 10 * Math.log10(bw) + noiseFigure_dB;

  const rxPower_dBm = txPower_dBm - fspl_dB - atm_dB + arrayGain_dB;
  return rxPower_dBm - noiseFloor_dBm;
}

// ── Steps 1–5: Directional Beam Gain G(t,k) from ULA ─────────────
//
// GEOMETRY (Step 1)
//   For each tower t and user k the azimuth angle θ(t,k) is computed
//   in the 2D canvas plane — matches the existing DOA convention:
//     θ = atan2(Δx, −Δy)   (0° = north/up, +90° = right)
//
// STEERING WEIGHTS (Step 3)
//   w_n = window[n] · exp(−j · n · k₀ · d · sin(θ_steer))
//   k₀ = 2π/λ, window[n] = apodization taper (Rect / Hanning / Hamming / Blackman)
//
// ARRAY FACTOR POWER (Step 4)
//   AF(θ) = Σ_n  w_n · exp(j · n · k₀ · d · sin(θ_eval))
//   G(t,k) = |AF(θ_user)|²
//
// CHANNEL INJECTION (Step 5)
//   H_eff[k][m] = sqrt(G_linear_norm(t,k)) · H[k][m]
//   Scales the Rayleigh fading coefficient by sqrt of directional gain
//   so |H_eff|² ∝ G_linear · |h_fading|²

/** Compute apodization window weights for N elements (same formula as computeBeamProfile). */
function computeWindowWeights(N: number, windowType: string): number[] {
  const w = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    const x = i / Math.max(N - 1, 1);
    switch (windowType) {
      case 'hanning': w[i] = 0.5 * (1 - Math.cos(2 * Math.PI * x)); break;
      case 'hamming': w[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * x); break;
      case 'blackman': w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * x)
        + 0.08 * Math.cos(4 * Math.PI * x); break;
      default: w[i] = 1.0; break;
    }
  }
  return w;
}

/**
 * Build complex beam-steering weights:
 *   w_n = window[n] · exp(−j · n · k₀ · d · sin(θ_steer))
 */
function buildSteeringWeights(
  N: number, d: number, k0: number,
  theta_steer_rad: number, windowWeights: number[]
): { re: number; im: number }[] {
  return Array.from({ length: N }, (_, n) => {
    const phase = -n * k0 * d * Math.sin(theta_steer_rad);
    return { re: windowWeights[n] * Math.cos(phase), im: windowWeights[n] * Math.sin(phase) };
  });
}

/**
 * Evaluate array factor power |AF(θ_eval)|² for a steering weight vector.
 *   AF = Σ_n  w_n · exp(j · n · k₀ · d · sin(θ_eval))
 */
function arrayFactorPower(
  weights: { re: number; im: number }[],
  N: number, d: number, k0: number, theta_eval_rad: number
): number {
  let re = 0, im = 0;
  for (let n = 0; n < N; n++) {
    const phase = n * k0 * d * Math.sin(theta_eval_rad);
    const cosP = Math.cos(phase), sinP = Math.sin(phase);
    re += weights[n].re * cosP - weights[n].im * sinP;
    im += weights[n].re * sinP + weights[n].im * cosP;
  }
  return re * re + im * im;
}

/**
 * Steps 1–4: Compute directional beam gain G(t,k) in dB.
 *
 * The beam is steered toward theta_steer (the DOA of the target user).
 * The gain is evaluated at theta_user (the actual direction to the user).
 * When perfectly aligned: theta_steer === theta_user → full main-lobe gain.
 * Off-axis users receive sidelobe gain → reduced SINR.
 *
 * @param N            Antenna elements
 * @param d            Element spacing (metres, physical)
 * @param freq_hz      Carrier frequency (Hz)
 * @param windowType   Apodization: 'rectangular'|'hanning'|'hamming'|'blackman'
 * @param theta_steer  Beam steering direction (radians)
 * @param theta_user   Direction to evaluate gain at (radians)
 * @returns            G_dB = 10·log10(|AF(θ_user)|² / |AF(θ_steer)|²) + 10·log10(N)
 */
function computeDirectionalGain(
  N: number, d: number, freq_hz: number,
  windowType: string,
  theta_steer: number,
  theta_user: number
): number {
  const lambda = SPEED_OF_LIGHT / freq_hz;
  const k0 = (2 * Math.PI) / lambda;
  const win = computeWindowWeights(N, windowType);
  const steerW = buildSteeringWeights(N, d, k0, theta_steer, win);

  // Gain at user direction
  const G_at_user = arrayFactorPower(steerW, N, d, k0, theta_user);

  // Peak gain (at exact steering angle) — normalisation reference
  const G_peak = arrayFactorPower(steerW, N, d, k0, theta_steer);

  // Normalised directional gain (0…1 linear, 0…-∞ dB for off-axis)
  const G_norm = G_at_user / Math.max(G_peak, 1e-30);

  // Element-count beamforming gain: N antennas → 10·log10(N) dB at peak
  const elementGain_dB = 10 * Math.log10(Math.max(N, 1));

  // Total: main-lobe users get ≈ 10·log10(N), off-axis users get less
  return elementGain_dB + 10 * Math.log10(Math.max(G_norm, 1e-12));
}

/**
 * Step 5: Inject directional beam gain into channel matrix H.
 *   H_eff[k][m] = sqrt(G_linear_norm[k]) · H[k][m]
 * Scales each user's channel row by the square-root of the normalised
 * linear gain so that |H_eff|² ∝ G_linear · |h_fading|².
 *
 * @param H           Channel matrix [K × N]
 * @param gainFactors Per-user sqrt(G_linear_norm) factors [K]
 */
function injectBeamGainIntoChannel(H: CMatrix, gainFactors: number[]): CMatrix {
  return H.map((row, k) => row.map(h => cScale(h, gainFactors[k])));
}

// ── Complex number helpers ────────────────────────────────────────
interface Complex { re: number; im: number; }
function cAdd(a: Complex, b: Complex): Complex { return { re: a.re + b.re, im: a.im + b.im }; }
function cMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}
function cScale(a: Complex, s: number): Complex { return { re: a.re * s, im: a.im * s }; }
function cConj(a: Complex): Complex { return { re: a.re, im: -a.im }; }
function cAbs(a: Complex): number { return Math.sqrt(a.re * a.re + a.im * a.im); }
function cExp(phase: number): Complex { return { re: Math.cos(phase), im: Math.sin(phase) }; }

// ── Matrix helpers (row-major, complex) ──────────────────────────
type CMatrix = Complex[][];

function matMul(A: CMatrix, B: CMatrix): CMatrix {
  const rows = A.length, cols = B[0].length, inner = B.length;
  const C: CMatrix = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ re: 0, im: 0 })));
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      for (let k = 0; k < inner; k++)
        C[r][c] = cAdd(C[r][c], cMul(A[r][k], B[k][c]));
  return C;
}

function hermitian(A: CMatrix): CMatrix {
  const rows = A.length, cols = A[0].length;
  return Array.from({ length: cols }, (_, c) =>
    Array.from({ length: rows }, (_, r) => cConj(A[r][c])));
}

/** Gaussian elimination inverse of a small complex square matrix */
function matInv(M: CMatrix): CMatrix {
  const n = M.length;
  const aug: CMatrix = M.map((row, r) => [
    ...row.map(v => ({ ...v })),
    ...Array.from({ length: n }, (_, c) => c === r ? { re: 1, im: 0 } : { re: 0, im: 0 })
  ]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotMag = cAbs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const m = cAbs(aug[r][col]);
      if (m > pivotMag) { pivotMag = m; pivotRow = r; }
    }
    [aug[col], aug[pivotRow]] = [aug[pivotRow], aug[col]];

    const pivot = aug[col][col];
    const pivotAbsSq = pivot.re * pivot.re + pivot.im * pivot.im;
    if (pivotAbsSq < 1e-30) continue;
    const pivotInv: Complex = { re: pivot.re / pivotAbsSq, im: -pivot.im / pivotAbsSq };

    for (let c2 = 0; c2 < 2 * n; c2++)
      aug[col][c2] = cMul(aug[col][c2], pivotInv);

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let c2 = 0; c2 < 2 * n; c2++)
        aug[r][c2] = {
          re: aug[r][c2].re - factor.re * aug[col][c2].re + factor.im * aug[col][c2].im,
          im: aug[r][c2].im - factor.re * aug[col][c2].im - factor.im * aug[col][c2].re
        };
    }
  }
  return aug.map(row => row.slice(n));
}

// ── Channel & Beamforming math ────────────────────────────────────

/**
 * Channel vector h for one user from one tower (ULA steering vector).
 * h[m] = exp(j * k * m * d * sin(theta))
 */
function channelVector(numAntennas: number, spacing: number,
  freq: number, doa_deg: number): Complex[] {
  const lambda = SPEED_OF_LIGHT / freq;
  const k = (2 * Math.PI) / lambda;
  const theta = (doa_deg * Math.PI) / 180;
  return Array.from({ length: numAntennas }, (_, m) =>
    cExp(k * m * spacing * Math.sin(theta)));
}

/**
 * Build H matrix [numUsers × numAntennas].
 * Each row = channel vector of one user.
 */
function buildChannelMatrix(users: { doa: number }[],
  numAntennas: number, spacing: number, freq: number): CMatrix {
  return users.map(u => channelVector(numAntennas, spacing, freq, u.doa));
}

/**
 * Zero-Forcing precoder: W = H^H (H H^H)^{-1}
 * Shape: [numAntennas × numUsers]
 */
function computeZFPrecoder(H: CMatrix): CMatrix {
  const Hh = hermitian(H);          // [numAntennas × numUsers]
  const HHh = matMul(H, Hh);        // [numUsers × numUsers]
  const HHhInv = matInv(HHh);       // [numUsers × numUsers]
  return matMul(Hh, HHhInv);        // [numAntennas × numUsers]
}

/** Frobenius norm */
function frobeniusNorm(W: CMatrix): number {
  let sum = 0;
  for (const row of W) for (const c of row) sum += c.re * c.re + c.im * c.im;
  return Math.sqrt(sum);
}

/**
 * Normalize each column of W to unit L2 norm.
 * This preserves the ZF property: |H[k,:] · w_k| = array_gain for all k.
 * Frobenius normalization would shrink (HW)_{kk} and collapse signal power.
 */
function normalizePrecoder(W: CMatrix): CMatrix {
  const N = W.length;
  const K = W[0]?.length ?? 0;
  return W.map(row =>
    row.map((c, k) => {
      let colNormSq = 0;
      for (let n = 0; n < N; n++) colNormSq += W[n][k].re ** 2 + W[n][k].im ** 2;
      const colNorm = Math.sqrt(colNormSq);
      return colNorm < 1e-12 ? c : cScale(c, 1 / colNorm);
    })
  );
}

/** Generate K unit-power data streams x */
function generateDataStreams(numUsers: number): Complex[] {
  return Array.from({ length: numUsers }, () => {
    const phase = Math.random() * 2 * Math.PI;
    return { re: Math.cos(phase), im: Math.sin(phase) };
  });
}

/**
 * Compute per-user SINR (dB) and Shannon capacity (b/s/Hz).
 *
 * Received signal model: y = H s = H W x
 * y_k = sum_n H[k][n] * s[n]        — H rows used directly, NO conjugation
 *      = sum_n H[k][n] * W[n][k] * x[k]  +  interference  +  noise
 *
 * Signal power:      |sum_n H[k][n] W[n][k] x[k]|^2  = |(HW)_{kk}|^2 |x_k|^2
 * For ZF:            (HW)_{kk} = 1  → signal power = |x_k|^2 = 1
 * Interference:      sum_{j≠k} |sum_n H[k][n] W[n][j] x[j]|^2  ≈ 0 (ZF suppresses)
 * Noise variance:    σ² = 10^{-SNR/10}
 */
function computeSINR(H: CMatrix, W: CMatrix, x: Complex[],
  snr_db_per_user: number | number[]): { sinr_db: number; rate_bpHz: number }[] {
  const numUsers = H.length;
  const snrArr = Array.isArray(snr_db_per_user)
    ? snr_db_per_user
    : Array(numUsers).fill(snr_db_per_user);
  return Array.from({ length: numUsers }, (_, k) => {
    const noiseVar = Math.pow(10, -snrArr[k] / 10);
    const h_k = H[k];
    const desired = h_k.reduce((acc, h, n) =>
      cAdd(acc, cMul(h, cMul(W[n][k], x[k]))), { re: 0, im: 0 } as Complex);
    const signalPow = cAbs(desired) ** 2;
    let interfPow = 0;
    for (let j = 0; j < numUsers; j++) {
      if (j === k) continue;
      const interf = h_k.reduce((acc, h, n) =>
        cAdd(acc, cMul(h, cMul(W[n][j], x[j]))), { re: 0, im: 0 } as Complex);
      interfPow += cAbs(interf) ** 2;
    }
    const sinr_linear = signalPow / (interfPow + noiseVar);
    return {
      sinr_db: 10 * Math.log10(Math.max(sinr_linear, 1e-30)),
      rate_bpHz: Math.log2(1 + sinr_linear)
    };
  });
}

// ── MCS table (28 entries, index 0 = lowest, 27 = highest) ────────
const MCS_TABLE = [
  0.2344, 0.3770, 0.6016, 0.8770, 1.1758, 1.4766, 1.6953, 1.9141,
  2.1602, 2.4063, 2.5703, 2.7305, 3.0293, 3.3223, 3.6094, 3.9023,
  4.2129, 4.5234, 4.8164, 5.1152, 5.3320, 5.5547, 5.8906, 6.2266,
  6.5703, 6.9141, 7.1602, 7.4063
];

/**
 * Map Euclidean distance (pixels) to an MCS index from MCS_TABLE.
 *
 * The tower's coverage zone (radius R pixels) is divided into 28 equal
 * annular bands. Band 0 (innermost) → MCS_TABLE[27] (highest).
 * Band 27 (outermost) → MCS_TABLE[0] (lowest).
 * Beyond the coverage radius the user is not served, but we clamp to [0].
 *
 * @param dist_px   Euclidean distance in canvas pixels between user and tower
 * @param radius_px Tower coverage radius in canvas pixels (this.towerRadius)
 */
function distanceToMCS(dist_px: number, radius_px: number): number {
  const N = MCS_TABLE.length;                          // 28
  const clamped = Math.max(0, Math.min(dist_px, radius_px));
  // frac ∈ [0,1]: 0 = at tower, 1 = edge of coverage
  const frac = clamped / Math.max(radius_px, 1);
  // band 0 = nearest → highest MCS; band 27 = farthest → lowest MCS
  const band = Math.min(N - 1, Math.floor(frac * N));
  return MCS_TABLE[(N - 1) - band];
}

/**
 * Compute NumPRBs from bandwidth and subcarrier spacing.
 * NumPRBs = floor((BW_MHz * 1000 / SCS_kHz / 12) - 4)
 */
function computeNumPRBs(channelBandwidth_MHz: number, subcarrierSpacing_kHz: number): number {
  return Math.max(1, Math.floor((channelBandwidth_MHz * 1000 / subcarrierSpacing_kHz / 12) - 4));
}

/**
 * Full throughput formula incorporating MCS, NumPRBs, and SINR:
 * Throughput (Mbps) = 132 * 7.406 * MCS * NumPRBs * int(DL_slots) * int(MIMO_layers)
 *                     * log2(1 + 10^(SINR_dB/10)) / 1_000_000
 */
function computeThroughput_Mbps(dlSlots: number, mimoLayers: number, mcs: number = 1, numPRBs: number = 1, sinr_db: number = 0): number {
  const sinrFactor = Math.log2(1 + Math.pow(10, sinr_db / 10));
  return 132 * 7.406 * mcs * numPRBs * Math.trunc(dlSlots) * Math.trunc(mimoLayers) * sinrFactor / 1_000_000;
}



// ── Apodization window SINR gain-loss factors ─────────────────────
//
// Applying a taper window to the array weights trades main-lobe gain
// for sidelobe suppression.  The gain loss relative to a rectangular
// (uniform) aperture is well-established in array-processing literature:
//
//   Rectangular : 0    dB loss → factor 1.000  (reference, full gain)
//   Hamming     : −1.75 dB loss → factor ≈ 0.668  (moderate suppression)
//   Hanning     : −3.0  dB loss → factor ≈ 0.501  (strong suppression)
//   Blackman    : −5.0  dB loss → factor ≈ 0.316  (maximum suppression)
//
// The factor multiplies the computed linear SINR before dB conversion,
// so every metric downstream (throughput, beam labels, per-user cards)
// reflects the window choice.
const WINDOW_SINR_FACTOR: Record<string, number> = {
  rectangular: 1.000,
  hamming: Math.pow(10, -1.75 / 10),  // ≈ 0.668
  hanning: Math.pow(10, -3.0 / 10),  // ≈ 0.501
  blackman: Math.pow(10, -5.0 / 10),  // ≈ 0.316
};

function apodizationWeights(n: number, type: string): number[] {
  const w: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    switch (type) {
      case 'hanning': w[i] = 0.5 * (1 - Math.cos(2 * Math.PI * x)); break;
      case 'hamming': w[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * x); break;
      case 'blackman': w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x); break;
      default: w[i] = 1; break;
    }
  }
  return w;
}

function computeBeamWidth(n: number, spacing: number, freq: number, window: string): number {
  const lambda = SPEED_OF_LIGHT / freq;
  const k = (2 * Math.PI) / lambda;
  const weights = apodizationWeights(n, window);

  // Analytically estimate the HPBW in u-space (u = sin θ) first.
  // The first null of a ULA occurs at Δu = λ/(N·d), so HPBW_u ≈ 0.886·λ/(N·d)
  // for rectangular; windowed arrays are wider by a known factor.
  // Use this estimate to set a fine angular grid centred on broadside.
  const hpbw_u_est = lambda / (n * spacing); // conservative upper bound on HPBW in u
  // Convert to degrees (at broadside sin θ ≈ θ for small angles, but be generous)
  const hpbw_deg_est = Math.min(90, (Math.asin(Math.min(1, hpbw_u_est)) * 180) / Math.PI);

  // Sweep ±3× the estimated HPBW with high resolution (at least 10 000 points)
  const sweepHalf = Math.max(hpbw_deg_est * 3, 5); // degrees each side of broadside
  const numPoints = Math.max(10000, Math.round(sweepHalf * 2 / 0.001)); // ≤0.001° step
  const step = (sweepHalf * 2) / numPoints;

  const afEval = (deg: number): number => {
    const theta = (deg * Math.PI) / 180;
    let re = 0, im = 0;
    for (let idx = 0; idx < n; idx++) {
      const nc = idx - (n - 1) / 2;
      const ph = k * nc * spacing * Math.sin(theta);
      re += weights[idx] * Math.cos(ph);
      im += weights[idx] * Math.sin(ph);
    }
    return re * re + im * im;
  };

  // Build array factor over the sweep
  const angles = Array.from({ length: numPoints + 1 }, (_, i) => -sweepHalf + i * step);
  const af = angles.map(afEval);

  const peak = Math.max(...af);
  const half = peak / 2;
  let left = -sweepHalf, right = sweepHalf;
  let foundLeft = false, foundRight = false;

  for (let i = 1; i < af.length; i++) {
    if (!foundLeft && af[i - 1] < half && af[i] >= half) {
      // Linear interpolation for sub-step accuracy
      const t = (half - af[i - 1]) / (af[i] - af[i - 1]);
      left = angles[i - 1] + t * step;
      foundLeft = true;
    }
    if (foundLeft && !foundRight && af[i - 1] >= half && af[i] < half) {
      const t = (af[i - 1] - half) / (af[i - 1] - af[i]);
      right = angles[i - 1] + t * step;
      foundRight = true;
      break;
    }
  }

  if (!foundLeft || !foundRight) {
    // Fallback: analytical approximation (monotonically decreasing with freq)
    const windowFactor = window === 'rectangular' ? 0.886 :
      window === 'hanning' ? 1.44 :
        window === 'hamming' ? 1.30 :
          window === 'blackman' ? 1.68 : 0.886;
    const hpbw_u = windowFactor * lambda / (n * spacing);
    return (Math.asin(Math.min(1, hpbw_u)) * 180) / Math.PI * 2;
  }

  return Math.abs(right - left);
}

function computeDOA(tower: TowerParams, userX: number, userY: number,
  canvasW: number, canvasH: number): number {
  const tx = tower.x * canvasW;
  const ty = tower.y * canvasH;
  const dx = userX - tx;
  const dy = -(userY - ty);
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

function wrapAngleDeg(a: number): number {
  let x = a;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}

function angleDiffDeg(a: number, b: number): number {
  return Math.abs(wrapAngleDeg(a - b));
}

/**
 * ── Beam Profile: Physically correct ULA pattern ─────────────────
 *
 * ANGLE CONVENTION (matches the whole codebase):
 *   φ = 0°   → "up" / north on canvas  (DOA = atan2(dx, -dy))
 *   φ = +90° → right,  φ = -90° → left
 *
 * ULA PHYSICS:
 *   Array lies along the horizontal (x) axis → broadside at φ = 0°.
 *   Inter-element phase for geographic direction φ:
 *       ψ_n(φ) = k · n · d · sin(φ)
 *
 *   Steered apodized array factor (standby mode):
 *       AF(φ) = |Σ_n  w_n · e^{j·k·n·d·(sin φ − sin φ_s)}|²
 *
 *   ZF mode — precoder column already encodes beam direction:
 *       AF_k(φ) = |Σ_n  (winW_n · W[n][k]) · e^{j·k·n·d·sin φ}|²
 *
 * SHAPING FACTORS (realistic 5G panel antenna):
 *
 *   1. Element pattern  GE(φ) = cos²(φ)
 *      Individual radiating patch element has maximum gain at broadside
 *      and rolls off to zero at endfire (±90°). This is the dominant
 *      factor shaping the outer envelope (3GPP TR 38.901 §7.3).
 *
 *   2. Ground-plane / reflector  GM(φ)
 *      Metal reflector backing eliminates rear radiation (|φ| > 90°).
 *      10° raised-cosine taper at 80°→90° avoids SVG path artefacts.
 *
 *   Combined: totalGain(φ) = AF(φ) · GE(φ) · GM(φ)
 *
 * Output: normalised linear amplitude magnitudes (0…1), peak = 1.
 */
function computeBeamProfile(
  tower: {
    frequency: number; numElements: number; spacing: number;
    window: string; activeSteeringAngle: number
  },
  zfW?: CMatrix,
  userLabels?: string[],
  userSteerAnglesDeg?: number[]
): { angles_deg: number[]; traces: { magnitudes: number[]; label: string; isZF: boolean }[] } {

  const N = tower.numElements;
  const lam = SPEED_OF_LIGHT / tower.frequency;
  const k = (2 * Math.PI) / lam;
  const d = tower.spacing;
  const winW = apodizationWeights(N, tower.window);

  // 720 points → 0.5° resolution, smooth curves
  const NUM_PTS = 720;
  const angles_deg = Array.from({ length: NUM_PTS }, (_, i) => -180 + i * (360 / NUM_PTS));

  // Array factor (power) for complex weight vector pw at geographic angle phi_deg
  // NOTE: the "shape" (element pattern / ground plane / mirror notch) must be applied
  // relative to the beam's own boresight. In ZF mode each user has a different beam,
  // so the mask needs to be per-trace to avoid cross-coupling between users.
  const arrayFactorPower = (phi_deg: number, pw: Complex[], steerDegForMask: number): number => {
    const sinPhi = Math.sin((phi_deg * Math.PI) / 180);
    let re = 0, im = 0;
    for (let n = 0; n < N; n++) {
      const phase = k * n * d * sinPhi;
      const cosP = Math.cos(phase), sinP = Math.sin(phase);
      re += pw[n].re * cosP - pw[n].im * sinP;
      im += pw[n].re * sinP + pw[n].im * cosP;
    }
    // Element gain: cos²(φ_rel) around the beam's own boresight
    const phi_rel = phi_deg - steerDegForMask;
    const r = (phi_rel * Math.PI) / 180;
    const c = Math.cos(r);
    const elementGain = c * c;

    // Ground-plane mask: suppress rear hemisphere relative to boresight, smooth 80°→90° taper
    const wrapped = ((phi_rel + 180) % 360 + 360) % 360 - 180; // (-180, 180]
    const a = Math.abs(wrapped);
    let groundMask = 1;
    if (a >= 90) groundMask = 0;
    else if (a > 80) groundMask = 0.5 * (1 + Math.cos(Math.PI * (a - 80) / 10));

    // Mirror-lobe notch: suppress sin-ambiguity ghost beam around mirror(boresight)
    let mirrorMask = 1;
    if (steerDegForMask !== 0) {
      const mirrorAngle = (steerDegForMask < 0 ? -1 : 1) * 180 - steerDegForMask;
      const separation = Math.abs(steerDegForMask - mirrorAngle);
      const halfWidth = separation * 0.5;
      const dist = Math.abs(phi_deg - mirrorAngle);
      if (dist < halfWidth) mirrorMask = 0.5 * (1 - Math.cos(Math.PI * dist / halfWidth));
    }

    return (re * re + im * im) * elementGain * groundMask * mirrorMask;
  };

  // Normalise power array → linear amplitude 0…1
  const toAmplitude = (raw: number[]): number[] => {
    const peak = Math.max(...raw, 1e-30);
    return raw.map(v => Math.sqrt(v / peak));
  };

  // ── ZF mode: one trace per user (per precoder column) ──────
  if (zfW && zfW.length === N && (zfW[0]?.length ?? 0) > 0) {
    const K = zfW[0].length;
    const traces = Array.from({ length: K }, (_, ui) => {
      // Window taper × ZF precoder weight — window reduces sidelobes,
      // ZF weight encodes both amplitude and beam direction.
      const pw: Complex[] = Array.from({ length: N }, (_, n) => ({
        re: winW[n] * zfW[n][ui].re,
        im: winW[n] * zfW[n][ui].im,
      }));
      const steerDegForMask = userSteerAnglesDeg?.[ui] ?? tower.activeSteeringAngle;
      return {
        magnitudes: toAmplitude(angles_deg.map(phi => arrayFactorPower(phi, pw, steerDegForMask))),
        label: userLabels?.[ui] ?? `U${ui + 1}`,
        isZF: true,
      };
    });
    return { angles_deg, traces };
  }

  // ── Standby mode: steered apodized ULA ─────────────────────
  // w_n = winW[n] · e^{−j·k·n·d·sin(φ_s)}
  const phi_s = (tower.activeSteeringAngle * Math.PI) / 180;
  const steerW: Complex[] = Array.from({ length: N }, (_, n) => {
    const p = -k * n * d * Math.sin(phi_s);
    return { re: winW[n] * Math.cos(p), im: winW[n] * Math.sin(p) };
  });

  return {
    angles_deg,
    traces: [{
      magnitudes: toAmplitude(angles_deg.map(phi => arrayFactorPower(phi, steerW, tower.activeSteeringAngle))),
      label: 'Beam',
      isZF: false,
    }],
  };
}

// ── Interfaces ────────────────────────────────────────────────────

interface TowerParams {
  id: number;
  label: string;
  color: string;
  x: number;
  y: number;
  frequency: number;
  numElements: number;
  spacing: number;
  snr: number;           // slider: represents Tx power intent (0–60 → maps to dBm)
  steeringAngle: number;
  autoSteerEnabled: boolean;
  power: number;
  window: 'rectangular' | 'hanning' | 'hamming' | 'blackman';
  beamWidth: number;
  activeSteeringAngle: number;
  bandwidth: number;     // Hz — derived from frequency, updated by recompute()
  // ── New 5G NR parameters ──────────────────────────────────
  channelBandwidth_MHz: number;   // 5G channel bandwidth in MHz
  subcarrierSpacing_kHz: number;  // Subcarrier spacing in kHz (e.g. 15, 30, 60, 120)
  mimoLayers: number;             // Number of MIMO spatial layers
  dlSlots: number;                // DL slots per frame (0–2000)
  numPRBs: number;                // Derived: floor((BW_MHz*1000/SCS_kHz/12)-4)
}

interface UserIcon {
  id: number;
  x: number;
  y: number;
  label: string;
  servingTower: number | null;
  doa: number | null;
}

interface MimoMetrics {
  users: { label: string; sinr_db: number; rate_bpHz: number; dataRate_Mbps: number; effSnr_db: number; mcs: number; numPRBs: number; beamGain_dB: number }[];
  totalRate: number;
  totalDataRate_Mbps: number;
  spectralEff: number;
  preconderNorm: number;
  channelCondition: number;
  isActive: boolean;
  bandwidth_MHz: number;
}

// ─────────────────────────────────────────────────────────────────
@Component({
  selector: 'app-fiveg-towers',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="fiveg-root">

      <!-- ── LEFT: Canvas area ───────────────────────────────── -->
      <div class="canvas-area glass-panel">
        <div class="panel-header">
          <div class="panel-title">
            <span class="icon">📡</span>
            <span>5G MU-MIMO Coverage Map</span>
          </div>
          <div class="header-badges">
            <span class="badge-info">Drag towers · Click user to select · ↑↓←→ selected · WASD other</span>
            <div class="user-switcher">
              @for (u of users; track u.id) {
                <div class="user-switcher-item" [class.active-user]="activeUser===u.id"
                  [class.user-hidden]="hiddenUsers.has(u.id)"
                  (click)="activeUser=u.id">
                  <span>👤 {{ u.label }}</span>
                  <div class="user-actions">
                    <button class="leg-btn leg-btn-vis"
                      [class.leg-hidden]="hiddenUsers.has(u.id)"
                      (click)="toggleUserVisibility(u.id, $event)"
                      [title]="hiddenUsers.has(u.id) ? 'Show' : 'Hide'">
                      {{ hiddenUsers.has(u.id) ? '👁' : '🙈' }}
                    </button>
                    <button class="leg-btn leg-btn-del"
                      (click)="deleteUser(u.id, $event)"
                      title="Delete">✕</button>
                  </div>
                </div>
              }
            </div>
          </div>
        </div>

        <div class="canvas-wrapper" #canvasWrapper>
          <canvas #coverageCanvas
            (mousedown)="onMouseDown($event)"
            (mousemove)="onMouseMove($event)"
            (mouseup)="onMouseUp()"
            (mouseleave)="onMouseUp()">
          </canvas>
          <!-- Legend -->
          <div class="legend">
            @for (t of towers; track t.id) {
              <div class="legend-item" (click)="selectTower(t.id)"
                [class.legend-active]="selectedTower===t.id"
                [class.legend-hidden]="hiddenTowers.has(t.id)">
                <span class="legend-dot" [style.background]="hiddenTowers.has(t.id) ? '#444' : t.color"></span>
                <span class="legend-label">{{ t.label }}</span>
                <div class="legend-actions">
                  <button class="leg-btn leg-btn-vis"
                    [class.leg-hidden]="hiddenTowers.has(t.id)"
                    (click)="toggleTowerVisibility(t.id, $event)"
                    [title]="hiddenTowers.has(t.id) ? 'Show' : 'Hide'">
                    {{ hiddenTowers.has(t.id) ? '👁' : '🙈' }}
                  </button>
                  <button class="leg-btn leg-btn-del"
                    (click)="deleteTower(t.id, $event)"
                    title="Delete">✕</button>
                </div>
              </div>
            }
          </div>
          <!-- DOA readout overlay -->
          <div class="doa-overlay">
            @for (u of users; track u.id) {
              @if (u.servingTower !== null && u.doa !== null) {
                <div class="doa-chip" [style.border-color]="towers[u.servingTower].color + '88'">
                  <span class="doa-icon">📡</span>
                  <span class="doa-label">{{ u.label }} → {{ towers[u.servingTower].label }}</span>
                  <span class="doa-val" [style.color]="towers[u.servingTower].color">
                    DOA {{ u.doa | number:'1.1-1' }}°
                  </span>
                </div>
              }
            }
          </div>
        </div>

        <!-- ── MU-MIMO Engine Panel ── -->
        <div class="mimo-panel">
          <div class="mimo-header">
            <div class="mimo-title">
              <span class="mimo-icon">⚡</span>
              MU-MIMO Multichannel Engine
              <span class="mimo-badge">ZF Precoding</span>
            </div>
            <div class="mimo-status" [class.mimo-active]="mimoMetrics.isActive">
              {{ mimoMetrics.isActive ? '● ACTIVE' : '○ STANDBY' }}
            </div>
          </div>

          @if (mimoMetrics.isActive) {
            <div class="mimo-body">

              <!-- Pipeline equation (hidden) -->
              <!-- <div class="mimo-equation">
                <span class="eq-label">Pipeline</span>
                <div class="eq-steps">
                  <span class="eq-step eq-h">H<sub>[K×N]</sub></span>
                  <span class="eq-arrow">→</span>
                  <span class="eq-step eq-w">W=H<sup>H</sup>(HH<sup>H</sup>)<sup>-1</sup></span>
                  <span class="eq-arrow">→</span>
                  <span class="eq-step eq-s">s=Wx</span>
                  <span class="eq-arrow">→</span>
                  <span class="eq-step eq-y">y=Hs</span>
                  <span class="eq-arrow">→</span>
                  <span class="eq-step eq-r">SINR/R</span>
                </div>
              </div> -->

              <!-- Matrix shapes + stats (hidden) -->
              <!-- <div class="mimo-matrix-row">
                <div class="matrix-chip">
                  <span class="mc-label">H</span>
                  <span class="mc-dim">{{ mimoMetrics.users.length }}×{{ activeTower?.numElements }}</span>
                  <span class="mc-desc">Channel</span>
                </div>
                <div class="matrix-chip">
                  <span class="mc-label">W</span>
                  <span class="mc-dim">{{ activeTower?.numElements }}×{{ mimoMetrics.users.length }}</span>
                  <span class="mc-desc">Precoder</span>
                </div>
                <div class="matrix-chip">
                  <span class="mc-label">‖W‖<sub>F</sub></span>
                  <span class="mc-dim">{{ mimoMetrics.preconderNorm | number:'1.3-3' }}</span>
                  <span class="mc-desc">Norm</span>
                </div>
                <div class="matrix-chip">
                  <span class="mc-label">κ(H)</span>
                  <span class="mc-dim" [class.cond-warn]="mimoMetrics.channelCondition > 20">
                    {{ mimoMetrics.channelCondition | number:'1.1-1' }}
                  </span>
                  <span class="mc-desc">Condition</span>
                </div>
              </div> -->

              <!-- Per-user SINR / Rate cards -->
              <div class="user-metrics-row">
                @for (um of mimoMetrics.users; track um.label) {
                  <div class="user-metric-card">
                    <div class="umc-header">
                      <span class="umc-label">👤 {{ um.label }}</span>
                      <span class="umc-sig"
                        [class.sig-good]="um.sinr_db > 15"
                        [class.sig-med]="um.sinr_db >= 5 && um.sinr_db <= 15"
                        [class.sig-bad]="um.sinr_db < 5">
                        {{ um.sinr_db > 15 ? '●●●' : um.sinr_db > 5 ? '●●○' : '●○○' }}
                      </span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">SINR</span>
                      <span class="umc-val"
                        [class.text-green]="um.sinr_db > 15"
                        [class.text-orange]="um.sinr_db >= 5 && um.sinr_db <= 15"
                        [class.text-red]="um.sinr_db < 5">
                        {{ um.sinr_db | number:'1.1-1' }} dB
                      </span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">Beam G</span>
                      <span class="umc-val mono"
                        style="font-size:9px"
                        [style.color]="um.beamGain_dB > 10 ? 'var(--green)' : um.beamGain_dB > 0 ? 'var(--cyan)' : 'var(--orange)'">
                        {{ um.beamGain_dB | number:'1.1-1' }} dB
                      </span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">eff.SNR</span>
                      <span class="umc-val mono" style="font-size:9px;color:var(--text-muted)">
                        {{ um.effSnr_db | number:'1.1-1' }} dB
                      </span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">SE</span>
                      <span class="umc-val text-cyan">{{ um.rate_bpHz | number:'1.2-2' }} b/s/Hz</span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">MCS</span>
                      <span class="umc-val text-cyan mono" style="font-size:9px">{{ um.mcs | number:'1.4-4' }}</span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">NumPRBs</span>
                      <span class="umc-val mono" style="font-size:9px;color:var(--text-muted)">{{ um.numPRBs }}</span>
                    </div>
                    <div class="umc-row">
                      <span class="umc-key">Throughput</span>
                      <span class="umc-val"
                        [class.text-green]="um.dataRate_Mbps >= 1000"
                        [class.text-cyan]="um.dataRate_Mbps >= 100 && um.dataRate_Mbps < 1000"
                        [class.text-orange]="um.dataRate_Mbps < 100">
                        {{ formatDataRate(um.dataRate_Mbps) }}
                      </span>
                    </div>
                    <div class="umc-bar-track">
                      <div class="umc-bar"
                        [style.width.%]="dataRateBarWidth(um.dataRate_Mbps)"
                        [style.background]="um.dataRate_Mbps >= 1000 ? 'var(--green)' : um.dataRate_Mbps >= 100 ? 'var(--cyan)' : 'var(--orange)'">
                      </div>
                    </div>
                  </div>
                }
              </div>

              <!-- Aggregate -->
              <div class="mimo-aggregate">
                <div class="agg-cell">
                  <span class="agg-label">Bandwidth</span>
                  <span class="agg-val text-cyan" style="font-size:11px">
                    {{ mimoMetrics.bandwidth_MHz | number:'1.0-0' }}
                    <span class="agg-unit">MHz</span>
                  </span>
                </div>
                <div class="agg-divider"></div>
                <div class="agg-cell">
                  <span class="agg-label">Total Throughput</span>
                  <span class="agg-val text-green" style="font-size:11px">
                    {{ formatDataRate(mimoMetrics.totalDataRate_Mbps) }}
                  </span>
                </div>
                <div class="agg-divider"></div>
                <div class="agg-cell">
                  <span class="agg-label">Spec.Eff.</span>
                  <span class="agg-val text-cyan" style="font-size:11px">
                    {{ mimoMetrics.spectralEff | number:'1.2-2' }}
                    <span class="agg-unit">b/s/Hz</span>
                  </span>
                </div>
                <div class="agg-divider"></div>
                <div class="agg-cell">
                  <span class="agg-label">Users (K)</span>
                  <span class="agg-val text-orange">{{ mimoMetrics.users.length }}</span>
                </div>
              </div>

            </div>
          } @else {
            <div class="mimo-idle">
              <span class="idle-icon">🔌</span>
              <span class="idle-text">
                Move users into tower coverage zones to activate ZF multichannel precoding
              </span>
            </div>
          }
        </div>
      </div>

      <!-- ── RIGHT: Tower parameter panel ───────────────────── -->
      <div class="tower-panel glass-panel">

        <div class="tower-tabs">
          @for (t of towers; track t.id) {
            <button class="tower-tab"
              [class.active]="selectedTower === t.id"
              [style.--tab-color]="t.color"
              (click)="selectTower(t.id)">
              <span class="tab-dot" [style.background]="t.color"></span>
              {{ t.label }}
            </button>
          }
        </div>

        @if (activeTower) {
          <div class="tower-params">

            <div class="tower-status-strip" [style.border-color]="activeTower.color + '55'">
              <div class="status-cell">
                <span class="sc-label">Active Steering</span>
                <span class="sc-val mono" [style.color]="activeTower.color">
                  {{ activeTower.activeSteeringAngle | number:'1.1-1' }}°
                </span>
              </div>
              <div class="status-divider"></div>
              <div class="status-cell">
                <span class="sc-label">Beam Width (3dB)</span>
                <span class="sc-val mono" [style.color]="activeTower.color">
                  {{ activeTower.beamWidth | number:'1.1-1' }}°
                </span>
              </div>
              <div class="status-divider"></div>
              <div class="status-cell">
                <span class="sc-label">Serving</span>
                <span class="sc-val mono text-green">
                  {{ servingCount(activeTower.id) }} user(s)
                </span>
              </div>
            </div>

            <!-- Auto-steer info -->
            <div class="autosteer-info" [style.border-color]="activeTower.color + '33'">
              <span class="autosteer-icon">🎯</span>
              <div class="autosteer-text">
                @if (activeTower.autoSteerEnabled && servingCount(activeTower.id) > 0) {
                  <span class="autosteer-active">Auto-steering beam via DOA</span>
                  <span class="autosteer-sub">Beam locked to nearest coupled user</span>
                } @else if (servingCount(activeTower.id) > 0) {
                  <span class="autosteer-idle">Manual steering override</span>
                  <span class="autosteer-sub">Auto steering disabled while users are served</span>
                } @else {
                  <span class="autosteer-idle">No users in coverage zone</span>
                  <span class="autosteer-sub">Manual steering angle active</span>
                }
              </div>
            </div>

            <!-- Channel vector visualisation (hidden) -->
            <!-- @if (activeChannelInfo) {
              <div class="channel-info-strip" [style.border-color]="activeTower.color + '44'">
                <div class="ch-title">
                  <span>🧮</span>
                  <span>Channel Vectors — h<sub>k</sub>[m] = e<sup>jkmd·sinθ</sup></span>
                </div>
                @for (hv of activeChannelInfo.vectors; track hv.userLabel) {
                  <div class="ch-vector-row">
                    <span class="ch-user" [style.color]="activeTower.color">{{ hv.userLabel }}</span>
                    <span class="ch-eq">θ={{ hv.doa | number:'1.1-1' }}°</span>
                    <div class="ch-bars">
                      @for (mag of hv.phaseSamples; track $index) {
                        <div class="ch-bar-seg"
                          [style.height.px]="8 + mag * 8"
                          [style.background]="activeTower.color + 'bb'">
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            } -->

            <div class="params-scroll">

              <!-- 5G Channel Bandwidth -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">5G Channel Bandwidth</span>
                  <span class="value-badge">{{ activeTower.channelBandwidth_MHz }} MHz</span>
                </div>
                <input type="range" min="5" max="400" step="5"
                  [(ngModel)]="activeTower.channelBandwidth_MHz"
                  (ngModelChange)="onTowerParamChange()" />
                <div class="param-meta">
                  FR1 max 100 MHz · FR2 mmWave up to 400 MHz
                  &nbsp;·&nbsp; NumPRBs = <span class="mono text-cyan">{{ activeTower.numPRBs }}</span>
                </div>
              </div>

              <!-- Subcarrier Spacing -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">Subcarrier Spacing</span>
                  <span class="value-badge">{{ activeTower.subcarrierSpacing_kHz }} kHz</span>
                </div>
                <div class="scs-grid">
                  @for (scs of scsOptions; track scs) {
                    <button class="window-btn"
                      [class.active]="activeTower.subcarrierSpacing_kHz === scs"
                      (click)="setSCS(scs)">
                      {{ scs }} kHz
                    </button>
                  }
                </div>
                <div class="param-meta">
                  NumPRBs = floor(BW×1000/SCS/12 − 4) = <span class="mono text-cyan">{{ activeTower.numPRBs }}</span>
                </div>
              </div>

              <!-- MIMO Layers -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">MIMO Layers</span>
                  <span class="value-badge">{{ activeTower.mimoLayers }}</span>
                </div>
                <input type="range" min="1" max="16" step="1"
                  [(ngModel)]="activeTower.mimoLayers"
                  (ngModelChange)="onTowerParamChange()" />
                <div class="param-meta">
                  Spatial multiplexing layers · max 16 for FR2 massive MIMO
                </div>
              </div>

              <!-- Array Elements -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">Array Elements (N)</span>
                  <span class="value-badge">{{ activeTower.numElements }}</span>
                </div>
                <input type="range" min="2" max="128" step="1"
                  [(ngModel)]="activeTower.numElements"
                  (ngModelChange)="onTowerParamChange()" />
                <div class="param-meta">
                  Need N ≥ K={{ servingCount(activeTower.id) }} for ZF feasibility
                  @if (activeTower.numElements < servingCount(activeTower.id)) {
                    <span class="warn-badge">⚠ Under-determined</span>
                  }
                </div>
              </div>

              <!-- Tx Power -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">Tx Power</span>
                  <span class="value-badge" [class.text-orange]="activeTower.snr < 20">
                    {{ txPower_dBm(activeTower) }} dBm
                  </span>
                </div>
                <input type="range" min="0" max="60" step="1"
                  [(ngModel)]="activeTower.snr"
                  (ngModelChange)="onTowerParamChange()" />
                <div class="param-meta">
                  Higher Tx power offsets frequency-dependent path loss.
                  Peak array gain: <span class="mono text-cyan">+{{ (10 * Math.log10(activeTower.numElements)) | number:'1.1-1' }} dB</span>
                  · Actual G(t,k) is angle-dependent via ULA array factor.
                </div>
              </div>

              <!-- Apodization Window -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">Apodization Window</span>
                  <span class="value-badge" [style.color]="windowSinrColor(activeTower.window)">
                    {{ windowGainLabel(activeTower.window) }}
                  </span>
                </div>
                <div class="window-grid">
                  @for (w of windows; track w.id) {
                    <button class="window-btn"
                      [class.active]="activeTower.window === w.id"
                      (click)="setWindow(w.id)">
                      {{ w.label }}
                    </button>
                  }
                </div>
                <div class="param-meta">
                  Taper directly shapes |AF(θ)|² — wider main lobe, lower sidelobes.
                  Peak gain loss vs. Rect:
                  <span class="mono" [style.color]="windowSinrColor(activeTower.window)">
                    {{ windowGainLabel(activeTower.window) }}
                  </span>
                  · Now embedded in G(t,k) via array factor (not post-multiplied).
                </div>
              </div>

              <!-- DL Slots -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">DL Slots</span>
                  <span class="value-badge">{{ activeTower.dlSlots }}</span>
                </div>
                <input type="range" min="0" max="2000" step="10"
                  [(ngModel)]="activeTower.dlSlots"
                  (ngModelChange)="onTowerParamChange()" />
                <div class="param-meta">
                  132 × 7.406 × MCS × NumPRBs(<span class="mono text-cyan">{{ activeTower.numPRBs }}</span>)
                  × <span class="mono text-cyan">{{ activeTower.dlSlots }}</span> slots
                  × <span class="mono text-cyan">{{ activeTower.mimoLayers }}</span> layers
                  × log₂(1+10<sup>SINR/10</sup>)
                  · Max: <span class="mono text-green">{{ formatDataRate(computeThroughput(activeTower)) }}</span>
                </div>
              </div>

              <!-- Steering Angle -->
              <div class="param-group">
                <div class="param-header">
                  <span class="param-label">
                    Steering Angle
                    @if (activeTower.autoSteerEnabled && servingCount(activeTower.id) > 0) {
                      <span class="auto-badge">AUTO</span>
                    }
                  </span>
                  <span class="value-badge" [style.color]="servingCount(activeTower.id) > 0 ? activeTower.color : ''">
                    {{ activeTower.steeringAngle | number:'1.1-1' }}°
                  </span>
                </div>
                <label class="toggle-row">
                  <span class="toggle-label">Auto steering</span>
                  <input type="checkbox"
                    [checked]="activeTower.autoSteerEnabled"
                    (change)="onAutoSteerToggle($event)" />
                </label>
                <div class="param-meta" style="margin-bottom:4px">
                  @if (activeTower.autoSteerEnabled && servingCount(activeTower.id) > 0) {
                    <span style="color:var(--green)">⟳ Tracking coupled user via DOA</span>
                  } @else if (servingCount(activeTower.id) > 0) {
                    Manual override — auto steering disabled
                  } @else {
                    Manual — no user in coverage zone
                  }
                </div>
                <input type="range" min="-180" max="180" step="0.5"
                  [value]="activeTower.steeringAngle"
                  [disabled]="activeTower.autoSteerEnabled && servingCount(activeTower.id) > 0"
                  (input)="onManualSteerInput($event)"
                  [class.slider-auto]="activeTower.autoSteerEnabled && servingCount(activeTower.id) > 0" />
                <div class="angle-ticks">
                  <span>-180°</span><span>-90°</span><span>0°</span><span>90°</span><span>180°</span>
                </div>
              </div>

              <!-- ── Beam Profile (Polar) ────────────────────── -->
              @if (activeBeamProfile) {
                <div class="beam-profile-panel">
                  <div class="bp-header">
                    <span class="bp-title">🎯 Beam Profile · G(t,k)</span>
                    <span class="bp-subtitle" [style.color]="activeTower!.color">
                      @if (mimoMetrics.isActive) {
                        ZF per-user · G={{ mimoMetrics.users[0]?.beamGain_dB | number:'1.1-1' }} dB
                      } @else {
                        {{ activeTower!.activeSteeringAngle | number:'1.1-1' }}° steered · ULA AF
                      }
                    </span>
                  </div>

                  <svg class="bp-svg" viewBox="0 0 220 235" xmlns="http://www.w3.org/2000/svg">
                    <defs>
                      <radialGradient id="bpGradSingle" cx="50%" cy="50%" r="50%">
                        <stop offset="0%"   [attr.stop-color]="activeBeamProfile.color" stop-opacity="0.38"/>
                        <stop offset="100%" [attr.stop-color]="activeBeamProfile.color" stop-opacity="0"/>
                      </radialGradient>
                    </defs>

                    <!-- Grid rings -->
                    @for (ring of bpRings; track ring.r) {
                      <circle cx="110" cy="120" [attr.r]="ring.r"
                        fill="none" stroke="rgba(0,212,255,0.07)" stroke-width="1"/>
                      <text [attr.x]="114" [attr.y]="120 - ring.r + 9"
                        fill="rgba(0,212,255,0.28)" font-size="6"
                        font-family="JetBrains Mono,monospace">{{ ring.label }}</text>
                    }

                    <!-- Axis spokes every 30° -->
                    @for (ax of bpAxes; track ax.angle) {
                      <line x1="110" y1="120"
                        [attr.x2]="110 + 100 * Math.sin(ax.rad)"
                        [attr.y2]="120 - 100 * Math.cos(ax.rad)"
                        stroke="rgba(0,212,255,0.06)" stroke-width="1"/>
                      <text
                        [attr.x]="110 + 113 * Math.sin(ax.rad)"
                        [attr.y]="120 - 113 * Math.cos(ax.rad) + 3"
                        fill="rgba(0,212,255,0.32)" font-size="6.5"
                        font-family="JetBrains Mono,monospace" text-anchor="middle">{{ ax.label }}</text>
                    }

                    <!-- Beam traces -->
                    @for (trace of activeBeamProfile.traces; track $index) {
                      <path
                        [attr.d]="buildBpPath(activeBeamProfile.angles_deg, trace.magnitudes)"
                        [attr.fill]="mimoMetrics.isActive ? bpTraceColor($index, 0.15) : 'url(#bpGradSingle)'"
                        [attr.stroke]="mimoMetrics.isActive ? bpTraceColor($index, 1) : activeBeamProfile.color"
                        stroke-width="1.5" stroke-linejoin="round"/>
                      @if (mimoMetrics.isActive) {
                        <text
                          [attr.x]="bpPeakX(activeBeamProfile.angles_deg, trace.magnitudes)"
                          [attr.y]="bpPeakY(activeBeamProfile.angles_deg, trace.magnitudes)"
                          [attr.fill]="bpTraceColor($index, 1)"
                          font-size="7.5" font-weight="700"
                          font-family="JetBrains Mono,monospace" text-anchor="middle">{{ trace.label }}</text>
                      }
                    }

                    <!-- Centre dot -->
                    <circle cx="110" cy="120" r="2.5" [attr.fill]="activeBeamProfile.color" opacity="0.9"/>

                    <!-- Cardinal labels -->
                    <text x="110" y="11" fill="rgba(0,212,255,0.65)"
                      font-size="7.5" font-family="JetBrains Mono,monospace" text-anchor="middle" font-weight="600">0° BROADSIDE</text>
                    <text x="110" y="232" fill="rgba(255,255,255,0.2)"
                      font-size="6.5" font-family="JetBrains Mono,monospace" text-anchor="middle">±180° rear · suppressed</text>
                    <text x="214" y="123" fill="rgba(0,212,255,0.3)"
                      font-size="6.5" font-family="JetBrains Mono,monospace" text-anchor="end">+90°</text>
                    <text x="6" y="123" fill="rgba(0,212,255,0.3)"
                      font-size="6.5" font-family="JetBrains Mono,monospace">−90°</text>
                  </svg>

                  <div class="bp-legend">
                    @if (mimoMetrics.isActive) {
                      @for (trace of activeBeamProfile.traces; track $index) {
                        <span class="bp-leg-item">
                          <span class="bp-leg-dot" [style.background]="bpTraceColor($index, 1)"></span>
                          {{ trace.label }}
                        </span>
                      }
                    } @else {
                      <span class="bp-leg-item">
                        <span class="bp-leg-dot" [style.background]="activeBeamProfile.color"></span>
                        Main lobe
                      </span>
                      <span class="bp-leg-item">
                        <span class="bp-leg-dot" style="background:rgba(0,212,255,0.25);border:1px solid rgba(0,212,255,0.35)"></span>
                        Side lobes
                      </span>
                    }
                  </div>
                </div>
              }

            </div><!-- /params-scroll -->
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    .fiveg-root {
      display: flex;
      gap: 10px;
      min-height: 100%;
      padding: 10px;
      min-height: 0;
      align-items: flex-start;
    }

    /* ── Canvas area ───────────────────────────────────────── */
    .canvas-area {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .canvas-wrapper {
      /* Fixed height — never shrinks regardless of MIMO panel size */
      height: 420px;
      min-height: 420px;
      flex-shrink: 0;
      position: relative;
    }

    canvas {
      width: 100%;
      height: 100%;
      display: block;
      cursor: crosshair;
    }

    .legend {
      position: absolute;
      top: 10px;
      left: 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      background: rgba(8,12,24,0.85);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 10px;
    }

    .legend-item {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--text-secondary);
      cursor: pointer;
      border-radius: 4px;
      padding: 2px 4px;
      transition: all var(--transition-fast);
      &:hover { color: var(--text-primary); background: var(--bg-hover); }
      &.legend-active { color: var(--text-primary); background: var(--bg-active); }
    }

    .legend-dot {
      width: 8px; height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .legend-label { flex: 1; }

    .legend-hidden { opacity: 0.45; }

    .legend-actions {
      display: none;
      align-items: center;
      gap: 3px;
      margin-left: 4px;
    }

    .legend-item:hover .legend-actions { display: flex; }

    .leg-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 18px; height: 18px;
      border-radius: 3px;
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 10px;
      line-height: 1;
      transition: background var(--transition-fast);
      &:hover { background: rgba(255,255,255,0.1); }
    }

    .leg-btn-vis { color: var(--text-muted); font-size: 11px; }
    .leg-btn-vis.leg-hidden { color: var(--cyan); }
    .leg-btn-del { color: #ff4444aa; font-size: 9px; font-weight: 700; &:hover { color: #ff4444; background: rgba(255,68,68,0.15); } }

    .user-switcher-item {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 3px 6px 3px 9px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text-secondary);
      font-size: 10px;
      cursor: pointer;
      font-family: var(--font-ui);
      transition: all var(--transition-fast);
      &:hover { border-color: var(--border-hover); color: var(--text-primary); }
      &.active-user { border-color: var(--cyan); color: var(--cyan); background: var(--bg-active); }
      &.user-hidden { opacity: 0.45; }
    }

    .user-actions {
      display: none;
      align-items: center;
      gap: 2px;
    }

    .user-switcher-item:hover .user-actions { display: flex; }

    .doa-overlay {
      position: absolute;
      bottom: 10px;
      left: 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .doa-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(8,12,24,0.88);
      border: 1px solid;
      border-radius: var(--radius-sm);
      padding: 5px 9px;
      font-size: 10px;
    }

    .doa-icon { font-size: 11px; }
    .doa-label { color: var(--text-secondary); font-family: var(--font-mono); }
    .doa-val { font-family: var(--font-mono); font-weight: 700; font-size: 11px; }

    .panel-header {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px 8px;
      border-bottom: 1px solid var(--border);
    }

    .panel-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      .icon { font-size: 16px; }
    }

    .header-badges { display: flex; align-items: center; gap: 10px; }
    .badge-info { font-size: 10px; color: var(--text-muted); font-style: italic; }

    .user-switcher {
      display: flex;
      gap: 4px;
      button {
        padding: 3px 9px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border);
        background: transparent;
        color: var(--text-secondary);
        font-size: 10px;
        cursor: pointer;
        font-family: var(--font-ui);
        transition: all var(--transition-fast);
        &:hover { border-color: var(--border-hover); color: var(--text-primary); }
        &.active-user { border-color: var(--cyan); color: var(--cyan); background: var(--bg-active); }
      }
    }

    /* ── MU-MIMO Panel ─────────────────────────────────────── */
    .mimo-panel {
      flex-shrink: 0;
      border-top: 1px solid var(--border);
      background: rgba(0,0,0,0.3);
    }

    .mimo-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 14px;
      border-bottom: 1px solid rgba(0,212,255,0.07);
    }

    .mimo-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary);
    }

    .mimo-icon { font-size: 12px; }

    .mimo-badge {
      font-size: 8px;
      font-weight: 700;
      letter-spacing: 0.06em;
      padding: 1px 5px;
      border-radius: 3px;
      color: var(--cyan);
      background: rgba(0,212,255,0.1);
      border: 1px solid rgba(0,212,255,0.25);
    }

    .mimo-status {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      padding: 2px 8px;
      border-radius: 3px;
      border: 1px solid var(--border);
      color: var(--text-muted);
    }

    .mimo-status.mimo-active {
      color: var(--green);
      border-color: rgba(0,255,157,0.4);
      background: rgba(0,255,157,0.07);
      animation: pulse-badge 1.4s ease-in-out infinite;
    }

    .mimo-body {
      padding: 8px 14px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .mimo-equation {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      background: rgba(0,0,0,0.35);
      border: 1px solid rgba(0,212,255,0.1);
      border-radius: var(--radius-sm);
    }

    .eq-label {
      font-size: 8px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.08em;
      flex-shrink: 0;
    }

    .eq-steps {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      font-family: var(--font-mono);
      font-size: 9px;
    }

    .eq-step {
      padding: 1px 5px;
      border-radius: 3px;
      font-weight: 600;
      sub, sup { font-size: 6px; }
    }

    .eq-h { color: #00d4ff; background: rgba(0,212,255,0.1); }
    .eq-w { color: #a855f7; background: rgba(168,85,247,0.1); }
    .eq-s { color: #fbbf24; background: rgba(251,191,36,0.1); }
    .eq-y { color: #ff6b35; background: rgba(255,107,53,0.1); }
    .eq-r { color: #00ff9d; background: rgba(0,255,157,0.1); }

    .eq-arrow { color: var(--text-muted); font-size: 9px; }

    .mimo-matrix-row {
      display: flex;
      gap: 5px;
    }

    .matrix-chip {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 5px 3px;
      background: rgba(0,212,255,0.04);
      border: 1px solid rgba(0,212,255,0.14);
      border-radius: var(--radius-sm);
    }

    .mc-label {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      color: var(--cyan);
      sub { font-size: 6px; }
    }

    .mc-dim {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 700;
      color: var(--text-primary);
      &.cond-warn { color: var(--orange); }
    }

    .mc-desc {
      font-size: 7px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }

    .user-metrics-row {
      display: flex;
      gap: 6px;
    }

    .user-metric-card {
      flex: 1;
      background: rgba(0,0,0,0.38);
      border: 1px solid rgba(0,212,255,0.1);
      border-radius: var(--radius-sm);
      padding: 7px 8px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .umc-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 1px;
    }

    .umc-label { font-size: 10px; font-weight: 600; color: var(--text-secondary); }

    .umc-sig {
      font-size: 8px;
      letter-spacing: 1px;
      color: var(--text-muted);
      &.sig-good { color: var(--green); }
      &.sig-med  { color: var(--cyan); }
      &.sig-bad  { color: var(--orange); }
    }

    .umc-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .umc-key {
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .umc-val {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
    }

    .text-red { color: #ff4444; }

    .umc-bar-track {
      height: 3px;
      background: rgba(255,255,255,0.06);
      border-radius: 2px;
      overflow: hidden;
      margin-top: 3px;
    }

    .umc-bar {
      height: 100%;
      border-radius: 2px;
      transition: width 0.4s ease;
    }

    .mimo-aggregate {
      display: flex;
      align-items: stretch;
      background: rgba(0,0,0,0.3);
      border: 1px solid rgba(0,212,255,0.14);
      border-radius: var(--radius-sm);
      overflow: hidden;
    }

    .agg-cell {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 6px 4px;
      gap: 2px;
    }

    .agg-divider { width: 1px; background: var(--border); }

    .agg-label {
      font-size: 8px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      text-align: center;
    }

    .agg-val {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 700;
    }

    .agg-unit { font-size: 7px; font-weight: 400; color: var(--text-muted); }

    .mimo-idle {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 9px 14px;
      color: var(--text-muted);
      font-size: 10px;
      font-style: italic;
    }

    .idle-icon { font-size: 14px; }

    /* ── Tower panel ───────────────────────────────────────── */
    .tower-panel {
      width: 290px;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      align-self: flex-start;
      position: sticky;
      top: 10px;
      max-height: calc(100vh - 72px);
    }

    .tower-tabs {
      flex-shrink: 0;
      display: flex;
      border-bottom: 1px solid var(--border);
    }

    .tower-tab {
      flex: 1;
      padding: 10px 6px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 500;
      font-family: var(--font-ui);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border-bottom: 2px solid transparent;
      transition: all var(--transition-fast);
      &:hover { color: var(--text-secondary); background: var(--bg-hover); }
      &.active { color: var(--tab-color, var(--cyan)); border-bottom-color: var(--tab-color, var(--cyan)); background: rgba(0,212,255,0.04); }
    }

    .tab-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }

    .tower-params {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
    }

    .tower-status-strip {
      flex-shrink: 0;
      display: flex;
      align-items: stretch;
      border: 1px solid rgba(0,212,255,0.2);
      border-radius: var(--radius-sm);
      margin: 10px 12px 4px;
      background: rgba(0,0,0,0.3);
      overflow: hidden;
    }

    .status-cell {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 8px 4px;
      gap: 2px;
    }

    .status-divider { width: 1px; background: var(--border); }

    .sc-label {
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.08em;
      text-align: center;
    }

    .sc-val { font-size: 14px; font-weight: 700; }

    .autosteer-info {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 4px 12px 0;
      padding: 7px 10px;
      border: 1px solid;
      border-radius: var(--radius-sm);
      background: rgba(0,0,0,0.2);
    }

    .autosteer-icon { font-size: 14px; }
    .autosteer-text { display: flex; flex-direction: column; gap: 1px; }
    .autosteer-active { font-size: 10px; font-weight: 600; color: var(--green); }
    .autosteer-idle { font-size: 10px; font-weight: 600; color: var(--text-muted); }
    .autosteer-sub { font-size: 9px; color: var(--text-muted); }

    /* ── Channel vector strip ──────────────────────────────── */
    .channel-info-strip {
      flex-shrink: 0;
      margin: 4px 12px 0;
      padding: 7px 10px;
      border: 1px solid;
      border-radius: var(--radius-sm);
      background: rgba(0,0,0,0.2);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .ch-title {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      sub, sup { font-size: 7px; }
    }

    .ch-vector-row {
      display: flex;
      align-items: flex-end;
      gap: 6px;
    }

    .ch-user {
      font-family: var(--font-mono);
      font-size: 9px;
      font-weight: 600;
      width: 18px;
      flex-shrink: 0;
    }

    .ch-eq {
      font-family: var(--font-mono);
      font-size: 8px;
      color: var(--text-muted);
      width: 58px;
      flex-shrink: 0;
    }

    .ch-bars {
      display: flex;
      align-items: flex-end;
      gap: 1px;
      flex: 1;
      height: 16px;
    }

    .ch-bar-seg {
      flex: 1;
      border-radius: 1px;
      min-height: 2px;
      max-height: 16px;
    }

    /* ── Params scroll ─────────────────────────────────────── */
    .params-scroll {
      flex: 1;
      overflow-y: auto;
      padding: 4px 12px 12px;
    }

    .param-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 8px 0;
      border-bottom: 1px solid rgba(0,212,255,0.06);
    }

    .param-header { display: flex; align-items: center; justify-content: space-between; }

    .param-label { font-size: 11px; font-weight: 500; color: var(--text-secondary); }

    .param-meta {
      font-size: 10px;
      color: var(--text-muted);
      sup, sub { font-size: 7px; }
    }

    .angle-ticks {
      display: flex;
      justify-content: space-between;
      font-size: 9px;
      color: var(--text-muted);
      font-family: var(--font-mono);
      margin-top: -2px;
    }

    .auto-badge {
      display: inline-block;
      font-size: 8px;
      font-weight: 700;
      letter-spacing: 0.06em;
      color: var(--green);
      background: rgba(34,197,94,0.12);
      border: 1px solid rgba(34,197,94,0.35);
      border-radius: 3px;
      padding: 1px 5px;
      margin-left: 5px;
      vertical-align: middle;
      animation: pulse-badge 1.4s ease-in-out infinite;
    }

    @keyframes pulse-badge {
      0%, 100% { opacity: 1; }
      50%       { opacity: 0.55; }
    }

    .slider-auto {
      opacity: 0.55;
      pointer-events: none;
      accent-color: var(--green) !important;
    }

    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 6px 0 4px;
      font-size: 10px;
      color: var(--text-secondary);
      user-select: none;
    }

    .toggle-label { color: var(--text-muted); }

    .warn-badge {
      font-size: 9px;
      color: var(--orange);
      background: rgba(255,107,53,0.1);
      border: 1px solid rgba(255,107,53,0.3);
      border-radius: 3px;
      padding: 1px 5px;
      margin-left: 4px;
    }

    .window-grid { display: flex; gap: 4px; flex-wrap: wrap; }

    .window-btn {
      flex: 1;
      min-width: 60px;
      padding: 5px 8px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-card);
      color: var(--text-secondary);
      font-size: 10px;
      font-weight: 500;
      cursor: pointer;
      font-family: var(--font-ui);
      transition: all var(--transition-fast);
      text-align: center;
      &:hover { border-color: var(--border-hover); color: var(--text-primary); }
      &.active { border-color: var(--cyan); color: var(--cyan); background: var(--bg-active); }
    }

    .value-badge {
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      color: var(--cyan);
      background: rgba(0,212,255,0.1);
      border: 1px solid rgba(0,212,255,0.2);
      border-radius: 4px;
      padding: 1px 6px;
      &.text-orange { color: var(--orange); }
    }

    /* ── Beam Profile Panel ─────────────────────────────────── */
    .beam-profile-panel {
      padding: 8px 0 4px;
      border-bottom: 1px solid rgba(0,212,255,0.06);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .bp-header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
    }

    .bp-title {
      font-size: 9px;
      font-weight: 600;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.07em;
    }

    .bp-subtitle {
      font-size: 9px;
      font-family: var(--font-mono);
    }

    .bp-svg {
      width: 100%;
      height: auto;
      display: block;
    }

    .bp-legend {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      padding: 0 2px 4px;
    }

    .bp-leg-item {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 9px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .bp-leg-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    /* ── ZF Preview ─────────────────────────────────────────── */
    .zf-preview-group {
      padding: 8px 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .zf-title {
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      sub { font-size: 7px; }
    }

    .zf-cols { display: flex; gap: 4px; }

    .zf-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .zf-col-label {
      font-family: var(--font-mono);
      font-size: 8px;
      color: var(--cyan);
      text-align: center;
      sub { font-size: 6px; }
    }

    .zf-cell {
      font-family: var(--font-mono);
      font-size: 8px;
      color: var(--text-primary);
      text-align: center;
      padding: 2px 1px;
      border-radius: 2px;
      border: 1px solid rgba(0,212,255,0.07);
    }

    .mono { font-family: var(--font-mono); }
    .text-cyan { color: var(--cyan); }
    .text-orange { color: var(--orange); }
    .text-green { color: var(--green); }
  `]
})
export class FivegTowersComponent implements AfterViewInit, OnDestroy {
  @ViewChild('coverageCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('canvasWrapper') wrapperRef!: ElementRef<HTMLDivElement>;

  private zone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);

  selectedTower = 0;
  activeUser = 0;
  readonly Math = Math; // expose to template
  readonly MCS_TABLE = MCS_TABLE; // expose for computeThroughput preview
  private animFrame: number | null = null;
  private resizeObserver!: ResizeObserver;

  towers: TowerParams[] = [
    {
      id: 0, label: 'Tower A', color: '#00d4ff', x: 0.25, y: 0.3,
      frequency: 3.5e9, numElements: 32, spacing: 0.043, snr: 40, steeringAngle: 0, power: 0.85,
      autoSteerEnabled: true,
      window: 'hanning', beamWidth: 0, activeSteeringAngle: 0, bandwidth: 100e6,
      channelBandwidth_MHz: 100, subcarrierSpacing_kHz: 30, mimoLayers: 4, dlSlots: 1000,
      numPRBs: computeNumPRBs(100, 30)
    },
    {
      id: 1, label: 'Tower B', color: '#ff6b35', x: 0.65, y: 0.25,
      frequency: 28e9, numElements: 64, spacing: 0.005, snr: 35, steeringAngle: -20, power: 0.75,
      autoSteerEnabled: true,
      window: 'hamming', beamWidth: 0, activeSteeringAngle: -20, bandwidth: 400e6,
      channelBandwidth_MHz: 400, subcarrierSpacing_kHz: 120, mimoLayers: 8, dlSlots: 1500,
      numPRBs: computeNumPRBs(400, 120)
    },
    {
      id: 2, label: 'Tower C', color: '#a855f7', x: 0.45, y: 0.7,
      frequency: 3.5e9, numElements: 16, spacing: 0.043, snr: 30, steeringAngle: 30, power: 0.65,
      autoSteerEnabled: true,
      window: 'rectangular', beamWidth: 0, activeSteeringAngle: 30, bandwidth: 100e6,
      channelBandwidth_MHz: 50, subcarrierSpacing_kHz: 15, mimoLayers: 2, dlSlots: 500,
      numPRBs: computeNumPRBs(50, 15)
    },
  ];

  users: UserIcon[] = [
    { id: 0, x: 0.4, y: 0.5, label: 'U1', servingTower: null, doa: null },
    { id: 1, x: 0.6, y: 0.6, label: 'U2', servingTower: null, doa: null },
  ];

  windows = [
    { id: 'rectangular' as const, label: 'Rect' },
    { id: 'hanning' as const, label: 'Hanning' },
    { id: 'hamming' as const, label: 'Hamming' },
    { id: 'blackman' as const, label: 'Blackman' },
  ];

  // 5G NR standard subcarrier spacings (kHz)
  scsOptions = [15, 30, 60, 120];

  mimoMetrics: MimoMetrics = {
    users: [], totalRate: 0, totalDataRate_Mbps: 0, spectralEff: 0,
    preconderNorm: 0, channelCondition: 0, isActive: false, bandwidth_MHz: 0
  };

  private dragging: { type: 'tower' | 'user'; id: number } | null = null;
  private canvasW = 0;
  private canvasH = 0;
  private towerRadius = 150;

  /** Per-tower ZF cache: { W, H } */
  private zfCache = new Map<number, { W: CMatrix; H: CMatrix }>();

  /**
   * Tracks the "first served" (primary) user per tower, based on coupling events.
   * When a tower that was serving 1 user becomes a 2-user serving tower, the primary
   * user experiences a throughput drop equivalent to a -4 dB TX power reduction.
   */
  private primaryServedUserByTower = new Map<number, number>();
  private readonly primaryUserCouplingPenalty_dB = 4;

  get activeTower(): TowerParams | undefined {
    return this.towers.find(t => t.id === this.selectedTower);
  }

  /** Replaces @if(towerChannelInfo(id) as ch) — Angular 17 @if doesn't support 'as' aliases */
  get activeChannelInfo(): { vectors: { userLabel: string; doa: number; phaseSamples: number[] }[] } | null {
    return this.activeTower ? this.towerChannelInfo(this.activeTower.id) : null;
  }

  /** Replaces @if(towerZFPreview(id) as zf) — Angular 17 @if doesn't support 'as' aliases */
  get activeZFPreview(): { columns: number[][] } | null {
    return this.activeTower ? this.towerZFPreview(this.activeTower.id) : null;
  }

  get activeBeamProfile(): { angles_deg: number[]; traces: { magnitudes: number[]; label: string; isZF: boolean }[]; color: string } | null {
    const t = this.activeTower;
    if (!t) return null;
    const cached = this.zfCache.get(t.id);
    const served = this.users.filter(u => u.servingTower === t.id && u.doa !== null);
    const profile = computeBeamProfile(
      t,
      cached && served.length > 0 ? cached.W : undefined,
      served.map(u => u.label),
      served.map(u => u.doa!)
    );
    return { ...profile, color: t.color };
  }

  // ── Beam profile SVG helpers ──────────────────────────────────

  readonly bpCX = 110;
  readonly bpCY = 120;
  readonly bpMaxR = 100;

  readonly bpRings = [
    { r: 25, label: '−18dB' },
    { r: 50, label: '−12dB' },
    { r: 75, label: '−6dB' },
    { r: 100, label: '0dB' },
  ];

  readonly bpAxes = Array.from({ length: 12 }, (_, i) => {
    const deg = i * 30 - 180;
    const rad = (deg * Math.PI) / 180;
    return { angle: deg, rad, label: `${deg}°` };
  });

  // Per-user ZF trace colours: offset hues so each user is distinct
  private readonly ZF_HUE_OFFSETS = [180, 30, 280, 120, 60, 320];

  bpTraceColor(traceIndex: number, alpha: number): string {
    const hue = this.ZF_HUE_OFFSETS[traceIndex % this.ZF_HUE_OFFSETS.length];
    return `hsla(${hue},100%,65%,${alpha})`;
  }

  buildBpPath(angles_deg: number[], magnitudes: number[]): string {
    const cx = this.bpCX, cy = this.bpCY, maxR = this.bpMaxR;
    const pts = angles_deg.map((deg, i) => {
      const rad = (deg * Math.PI) / 180;
      const r = magnitudes[i] * maxR;
      return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
    });
    return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ') + ' Z';
  }

  private bpPeakIndex(angles_deg: number[], magnitudes: number[]): number {
    let maxMag = -1, idx = 0;
    magnitudes.forEach((m, i) => { if (m > maxMag) { maxMag = m; idx = i; } });
    return idx;
  }

  bpPeakX(angles_deg: number[], magnitudes: number[]): number {
    const i = this.bpPeakIndex(angles_deg, magnitudes);
    const rad = (angles_deg[i] * Math.PI) / 180;
    const r = Math.min(magnitudes[i] * this.bpMaxR + 14, this.bpMaxR + 14);
    return this.bpCX + r * Math.sin(rad);
  }

  bpPeakY(angles_deg: number[], magnitudes: number[]): number {
    const i = this.bpPeakIndex(angles_deg, magnitudes);
    const rad = (angles_deg[i] * Math.PI) / 180;
    const r = Math.min(magnitudes[i] * this.bpMaxR + 14, this.bpMaxR + 14);
    return this.bpCY - r * Math.cos(rad);
  }

  ngAfterViewInit(): void {
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.wrapperRef.nativeElement);
    this.onResize();
    this.towers.forEach(t => this.recompute(t));
    this.updateServingTowers();
    this.scheduleRender();
  }

  ngOnDestroy(): void {
    if (this.animFrame) cancelAnimationFrame(this.animFrame);
    this.resizeObserver?.disconnect();
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(e: KeyboardEvent): void {
    const STEP = 0.01;
    // Selected user → Arrow keys.  The other user → WASD.
    const selected = this.users.find(u => u.id === this.activeUser);
    const other    = this.users.find(u => u.id !== this.activeUser);
    const key = e.key;

    let moved = false;

    // Selected user: Arrow keys
    if (selected) {
      switch (key) {
        case 'ArrowLeft':  selected.x = Math.max(0.02, selected.x - STEP); moved = true; break;
        case 'ArrowRight': selected.x = Math.min(0.98, selected.x + STEP); moved = true; break;
        case 'ArrowUp':    selected.y = Math.max(0.02, selected.y - STEP); moved = true; break;
        case 'ArrowDown':  selected.y = Math.min(0.98, selected.y + STEP); moved = true; break;
      }
    }

    // Other user: WASD
    if (other) {
      switch (key.toLowerCase()) {
        case 'a': other.x = Math.max(0.02, other.x - STEP); moved = true; break;
        case 'd': other.x = Math.min(0.98, other.x + STEP); moved = true; break;
        case 'w': other.y = Math.max(0.02, other.y - STEP); moved = true; break;
        case 's': other.y = Math.min(0.98, other.y + STEP); moved = true; break;
      }
    }

    if (!moved) return;

    // Prevent page scroll / browser shortcuts for these movement keys.
    e.preventDefault();
    this.updateServingTowers();
    this.scheduleRender();
  }

  onMouseDown(e: MouseEvent): void {
    const { ox, oy } = this.canvasOffset(e);
    const HIT = 24;
    for (const t of this.towers) {
      if (Math.abs(ox - t.x * this.canvasW) < HIT && Math.abs(oy - t.y * this.canvasH) < HIT) {
        this.dragging = { type: 'tower', id: t.id };
        this.selectedTower = t.id;
        return;
      }
    }
    for (const u of this.users) {
      if (Math.abs(ox - u.x * this.canvasW) < HIT && Math.abs(oy - u.y * this.canvasH) < HIT) {
        this.dragging = { type: 'user', id: u.id };
        this.activeUser = u.id;   // clicking a user selects it (arrows follow it)
        return;
      }
    }

    // Click-to-couple: clicking anywhere on the canvas moves the active user there.
    // Coupling is then re-evaluated (coverage + DOA), so "touching the beam" causes coupling.
    if (this.canvasW > 0 && this.canvasH > 0) {
      const cx = Math.max(0.02, Math.min(0.98, ox / this.canvasW));
      const cy = Math.max(0.02, Math.min(0.98, oy / this.canvasH));
      const u = this.users[this.activeUser];
      u.x = cx; u.y = cy;
      this.updateServingTowers();
      this.scheduleRender();
    }
  }

  onMouseMove(e: MouseEvent): void {
    if (!this.dragging) return;
    const { ox, oy } = this.canvasOffset(e);
    const cx = Math.max(0.02, Math.min(0.98, ox / this.canvasW));
    const cy = Math.max(0.02, Math.min(0.98, oy / this.canvasH));
    if (this.dragging.type === 'tower') {
      const t = this.towers.find(t => t.id === this.dragging!.id)!;
      t.x = cx; t.y = cy;
    } else {
      const u = this.users.find(u => u.id === this.dragging!.id)!;
      u.x = cx; u.y = cy;
    }
    this.updateServingTowers();
    this.scheduleRender();
  }

  onMouseUp(): void { this.dragging = null; }

  hiddenTowers = new Set<number>();
  hiddenUsers  = new Set<number>();

  toggleTowerVisibility(id: number, e: Event): void {
    e.stopPropagation();
    if (this.hiddenTowers.has(id)) this.hiddenTowers.delete(id);
    else this.hiddenTowers.add(id);
    this.updateServingTowers();
    this.scheduleRender();
  }

  deleteTower(id: number, e: Event): void {
    e.stopPropagation();
    this.towers = this.towers.filter(t => t.id !== id);
    this.hiddenTowers.delete(id);
    this.users.forEach(u => { if (u.servingTower === id) { u.servingTower = null; u.doa = null; } });
    if (this.selectedTower === id && this.towers.length > 0) this.selectedTower = this.towers[0].id;
    this.updateServingTowers();
    this.scheduleRender();
  }

  toggleUserVisibility(id: number, e: Event): void {
    e.stopPropagation();
    if (this.hiddenUsers.has(id)) this.hiddenUsers.delete(id);
    else this.hiddenUsers.add(id);
    this.updateServingTowers();
    this.scheduleRender();
  }

  deleteUser(id: number, e: Event): void {
    e.stopPropagation();
    this.users = this.users.filter(u => u.id !== id);
    this.hiddenUsers.delete(id);
    if (this.activeUser === id && this.users.length > 0) this.activeUser = this.users[0].id;
    this.updateServingTowers();
    this.scheduleRender();
  }

  selectTower(id: number): void {
    this.selectedTower = id;
    this.recomputeMIMOMetrics();
    this.cdr.detectChanges();
  }

  onTowerParamChange(): void {
    const t = this.activeTower;
    if (t) {
      this.recompute(t);
      this.updateServingTowers();   // updates coupling + calls recomputeMIMOMetrics()
      this.recomputeMIMOMetrics();  // explicit call guarantees SINR/throughput refresh
      this.cdr.detectChanges();
    }
    this.scheduleRender();
  }

  setWindow(w: TowerParams['window']): void {
    const t = this.activeTower;
    if (!t) return;
    t.window = w;
    // Recompute beamWidth (window-dependent) and PRB-derived fields
    this.recompute(t);
    // Re-evaluate coupling (beamWidth change may change which users are served)
    // then re-run the full SINR/throughput pipeline so the metrics panel updates
    this.updateServingTowers();   // ← calls recomputeMIMOMetrics() internally
    // Explicit call ensures metrics refresh even if updateServingTowers short-circuits
    this.recomputeMIMOMetrics();
    this.cdr.detectChanges();
    this.scheduleRender();
  }

  setSCS(scs: number): void {
    const t = this.activeTower;
    if (!t) return;
    t.subcarrierSpacing_kHz = scs;
    this.recompute(t);
    this.updateServingTowers();
    this.recomputeMIMOMetrics();
    this.cdr.detectChanges();
    this.scheduleRender();
  }

  // ── Window gain-loss helpers (used by template) ───────────────
  windowSinrFactor(window: string): number {
    return WINDOW_SINR_FACTOR[window] ?? 1.0;
  }

  windowGainLabel(window: string): string {
    const losses: Record<string, string> = {
      rectangular: '0 dB',
      hamming: '−1.75 dB',
      hanning: '−3.0 dB',
      blackman: '−5.0 dB',
    };
    return losses[window] ?? '0 dB';
  }

  windowSinrColor(window: string): string {
    const colors: Record<string, string> = {
      rectangular: 'var(--green)',
      hamming: 'var(--cyan)',
      hanning: 'var(--orange)',
      blackman: '#ff4444',
    };
    return colors[window] ?? 'var(--cyan)';
  }

  computeThroughput(t: TowerParams): number {
    // Preview uses max MCS (user at tower centre) + nominal 20 dB SINR to show the ceiling value
    const maxMcs = MCS_TABLE[MCS_TABLE.length - 1];
    return computeThroughput_Mbps(t.dlSlots, t.mimoLayers, maxMcs, t.numPRBs, 20);
  }

  onManualSteerInput(e: Event): void {
    const val = parseFloat((e.target as HTMLInputElement).value);
    const t = this.activeTower;
    if (t) {
      t.steeringAngle = val;
      if (!t.autoSteerEnabled || this.servingCount(t.id) === 0) {
        t.activeSteeringAngle = val;
      }
      // Manual steering can change coupling state (beam no longer touches users).
      if (!t.autoSteerEnabled) this.updateServingTowers();
      this.scheduleRender();
      this.cdr.detectChanges();
    }
  }

  onAutoSteerToggle(e: Event): void {
    const t = this.activeTower;
    if (!t) return;
    const enabled = (e.target as HTMLInputElement).checked;
    t.autoSteerEnabled = enabled;
    if (!enabled) {
      // Manual override takes effect immediately.
      t.activeSteeringAngle = t.steeringAngle;
    }
    this.updateServingTowers();
    this.scheduleRender();
  }

  servingCount(towerId: number): number {
    return this.users.filter(u => u.servingTower === towerId).length;
  }

  formatFreq(hz: number): string {
    if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
    if (hz >= 1e6) return `${(hz / 1e6).toFixed(1)} MHz`;
    return `${hz.toFixed(0)} Hz`;
  }

  wavelengthMm(hz: number): number { return (SPEED_OF_LIGHT / hz) * 1000; }
  spacingInLambda(t: TowerParams): number { return t.spacing / (SPEED_OF_LIGHT / t.frequency); }
  noiseVar(snr_db: number): number { return Math.pow(10, -snr_db / 10); }
  rateBarWidth(rate: number): number { return Math.min(100, (rate / 15) * 100); }

  formatDataRate(mbps: number): string {
    if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbps`;
    return `${mbps.toFixed(1)} Mbps`;
  }

  dataRateBarWidth(mbps: number): number {
    // scale bar: 0–2000 Mbps fills to 100 %
    return Math.min(100, (mbps / 2000) * 100);
  }

  formatBandwidth(t: TowerParams): string {
    const bw = t.bandwidth;
    if (bw >= 1e9) return `${(bw / 1e9).toFixed(1)} GHz`;
    return `${(bw / 1e6).toFixed(0)} MHz`;
  }

  txPower_dBm(t: TowerParams): number {
    return Math.round(10 + t.snr * (36 / 60));
  }

  /** Channel vector mini-bar-chart for sidebar */
  towerChannelInfo(towerId: number): { vectors: { userLabel: string; doa: number; phaseSamples: number[] }[] } | null {
    const tower = this.towers.find(t => t.id === towerId)!;
    const served = this.users.filter(u => u.servingTower === towerId && u.doa !== null);
    if (served.length === 0) return null;
    const BARS = 20;
    const lambda = SPEED_OF_LIGHT / tower.frequency;
    const k_wave = (2 * Math.PI) / lambda;
    return {
      vectors: served.map(u => {
        const theta = (u.doa! * Math.PI) / 180;
        const phaseSamples = Array.from({ length: BARS }, (_, m) => {
          const phase = k_wave * m * tower.spacing * Math.sin(theta);
          return (Math.cos(phase) + 1) / 2; // normalise to [0,1]
        });
        return { userLabel: u.label, doa: u.doa!, phaseSamples };
      })
    };
  }

  /** Compact ZF W preview for sidebar (first 8 antennas) */
  towerZFPreview(towerId: number): { columns: number[][] } | null {
    const cached = this.zfCache.get(towerId);
    if (!cached) return null;
    const { W } = cached;
    const ROWS = Math.min(W.length, 8);
    const numCols = W[0]?.length ?? 0;
    if (numCols === 0) return null;
    const maxVal = Math.max(...W.slice(0, ROWS).flatMap(row => row.map(c => cAbs(c))), 1e-12);
    return {
      columns: Array.from({ length: numCols }, (_, col) =>
        Array.from({ length: ROWS }, (_, row) => cAbs(W[row][col]) / maxVal))
    };
  }

  // ── MU-MIMO pipeline ──────────────────────────────────────────

  private runMIMOPipeline(
    tower: TowerParams,
    servedUsers: UserIcon[],
    distances_m: number[]
  ): { sinr_db: number; rate_bpHz: number; effSnr_db: number; beamGain_dB: number }[] {
    const K = servedUsers.length;
    const N = tower.numElements;
    if (K === 0 || N < K) return servedUsers.map(() => ({ sinr_db: -40, rate_bpHz: 0, effSnr_db: -40, beamGain_dB: 0 }));

    // ── Step 1: Geometry — azimuth angles θ(t,k) for each user ──────
    // Convert DOA degrees to radians (DOA already computed by computeDOA
    // using atan2(dx, -dy) convention — matches ULA broadside at 0°).
    const theta_users_rad = servedUsers.map(u => (u.doa! * Math.PI) / 180);

    // ── Step 2: Build ULA channel matrix H [K × N] ──────────────────
    // h[k][m] = exp(j · k₀ · m · d · sin(θ_k)) — pure phase steering vectors
    const H_raw = buildChannelMatrix(
      servedUsers.map(u => ({ doa: u.doa! })), N, tower.spacing, tower.frequency
    );

    // ── Steps 3 & 4: Compute directional beam gain G(t,k) ────────────
    // For each user k:
    // - Auto-steer ON: steer toward that user's DOA (per-user steering notion).
    // - Auto-steer OFF: steer toward the manual steering angle (single steered beam).
    // G_dB(t,k) = 10·log10(|AF(θ_k)|² / |AF(θ_steer)|²) + 10·log10(N)
    // This is the key replacement: angle-dependent gain instead of constant 10·log10(N).
    const theta_manual = (tower.activeSteeringAngle * Math.PI) / 180;
    const beamGains_dB = theta_users_rad.map(theta_k => {
      const theta_steer = tower.autoSteerEnabled ? theta_k : theta_manual;
      return computeDirectionalGain(
        N, tower.spacing, tower.frequency,
        tower.window,
        theta_steer,
        theta_k
      );
    });

    // Linear gain factors for channel injection: sqrt(G_linear_norm)
    // G_linear_norm = 10^((G_dB - 10·log10(N)) / 10) = normalised pattern [0…1]
    const elementGain_dB = 10 * Math.log10(Math.max(N, 1));
    const gainFactors = beamGains_dB.map(g_dB => {
      const G_norm = Math.pow(10, (g_dB - elementGain_dB) / 10);
      return Math.sqrt(Math.max(G_norm, 0));
    });

    // ── Step 5: Inject beam gain into channel matrix ─────────────────
    // H_eff[k][m] = sqrt(G_linear_norm[k]) · H_raw[k][m]
    // Scales each user's channel row by directional gain amplitude.
    const H = injectBeamGainIntoChannel(H_raw, gainFactors);

    // ── Step 6 (ZF): Build precoder W = H^H (H H^H)^{-1} ────────────
    let W = computeZFPrecoder(H);
    W = normalizePrecoder(W);

    // Cache for UI display (store gain-injected H and ZF precoder)
    this.zfCache.set(tower.id, { W, H });

    // Step 4: Data streams x [K]
    const x = generateDataStreams(K);

    // ── Step 7: Effective SNR with directional gain ──────────────────
    // effectiveSNR now receives G_dB(t,k) instead of constant 10·log10(N).
    // Users on the main lobe get full array gain; off-axis users get sidelobe gain.
    const txPower_dBm = 10 + tower.snr * (36 / 60);
    const effSnrs = distances_m.map((d, k) =>
      effectiveSNR(txPower_dBm, tower.frequency, beamGains_dB[k], d)
    );

    // ── Step 7: SINR & Shannon rate ──────────────────────────────────
    // Window factor is now embedded in the directional gain via computeWindowWeights(),
    // so we no longer apply a separate multiplicative WINDOW_SINR_FACTOR correction.
    // The apodization taper already reduces |AF|² naturally through the array factor.
    const results = computeSINR(H, W, x, effSnrs);

    return results.map((r, i) => ({
      sinr_db: r.sinr_db,
      rate_bpHz: r.rate_bpHz,
      effSnr_db: effSnrs[i],
      beamGain_dB: beamGains_dB[i]
    }));
  }

  private recomputeMIMOMetrics(): void {
    const refTower = this.activeTower;
    const blank = {
      users: [], totalRate: 0, totalDataRate_Mbps: 0, spectralEff: 0,
      preconderNorm: 0, channelCondition: 0, isActive: false, bandwidth_MHz: 0
    };
    if (!refTower) { this.mimoMetrics = blank; return; }

    const served = this.users.filter(u => u.servingTower === refTower.id && u.doa !== null);
    if (served.length === 0) { this.mimoMetrics = blank; return; }

    const primaryId = this.primaryServedUserByTower.get(refTower.id);

    const cw = this.canvasW || 600;
    const ch = this.canvasH || 400;
    // Scale canvas pixels → metres: treat the canvas as a 500 m × 500 m area
    const CANVAS_SCALE = 500 / Math.min(cw, ch);
    // Pixel distances — used for MCS band mapping against the tower's pixel radius
    const distances_px = served.map(u =>
      Math.hypot((u.x - refTower.x) * cw, (u.y - refTower.y) * ch)
    );
    // Metre distances — used for the RF physics pipeline (path loss etc.)
    const distances_m = distances_px.map(d => d * CANVAS_SCALE);

    const numPRBs = refTower.numPRBs;

    const couplingPenalty_dB = served.length >= 2 ? this.primaryUserCouplingPenalty_dB : 0;

    // Manual-steer mode: do NOT run ZF. Use a single steered beam at activeSteeringAngle.
    if (!refTower.autoSteerEnabled) {
      const theta_manual = (refTower.activeSteeringAngle * Math.PI) / 180;
      const N = refTower.numElements;
      const txPower_dBm = 10 + refTower.snr * (36 / 60);
      // Window gain-loss in dB: rect=0, hamming=−1.75, hanning=−3.0, blackman=−5.0
      const windowLoss_dB = 10 * Math.log10(WINDOW_SINR_FACTOR[refTower.window] ?? 1.0);

      const userMetrics = served.map((u, i) => {
        const theta_user = (u.doa! * Math.PI) / 180;
        const beamGain_dB = computeDirectionalGain(
          N, refTower.spacing, refTower.frequency,
          refTower.window,
          theta_manual,
          theta_user
        );
        const effSnr_db = effectiveSNR(txPower_dBm, refTower.frequency, beamGain_dB, distances_m[i]) - couplingPenalty_dB;
        // Apply window apodization loss directly to SINR (dB subtraction):
        // SINR_window = SINR_rect + windowLoss_dB  (windowLoss_dB ≤ 0)
        const sinr_db = effSnr_db + windowLoss_dB;
        const rate_bpHz = Math.log2(1 + Math.pow(10, sinr_db / 10));
        const mcs = distanceToMCS(distances_px[i], this.towerRadius);
        const dataRate_Mbps = computeThroughput_Mbps(refTower.dlSlots, refTower.mimoLayers, mcs, numPRBs, sinr_db);
        return { label: u.label, sinr_db, rate_bpHz, effSnr_db, beamGain_dB, mcs, numPRBs, dataRate_Mbps };
      });

      const totalRate = userMetrics.reduce((s, u) => s + u.rate_bpHz, 0);
      const totalDataRate_Mbps = userMetrics.reduce((s, u) => s + u.dataRate_Mbps, 0);
      this.mimoMetrics = {
        users: userMetrics,
        totalRate,
        totalDataRate_Mbps,
        spectralEff: totalRate / Math.max(1, userMetrics.length),
        preconderNorm: 0,
        channelCondition: 0,
        isActive: true,
        bandwidth_MHz: refTower.channelBandwidth_MHz
      };
      return;
    }

    // Auto-steer/ZF mode
    const results = this.runMIMOPipeline(refTower, served, distances_m);
    const cached = this.zfCache.get(refTower.id);

    const preconderNorm = cached ? frobeniusNorm(cached.W) : 0;
    const channelCondition = cached ? this.estimateConditionNumber(cached.H) : 0;

    // Window gain-loss in dB: rect=0, hamming=−1.75, hanning=−3.0, blackman=−5.0
    const windowLoss_dB = 10 * Math.log10(WINDOW_SINR_FACTOR[refTower.window] ?? 1.0);

    const userMetrics = results.map((r, i) => {
      // Apply window apodization loss directly to SINR (dB subtraction):
      // SINR_window = SINR_rect + windowLoss_dB  (windowLoss_dB ≤ 0)
      const sinr_db = r.sinr_db - couplingPenalty_dB + windowLoss_dB;
      const rate_bpHz = Math.log2(1 + Math.pow(10, sinr_db / 10));
      const mcs = distanceToMCS(distances_px[i], this.towerRadius);
      const dataRate_Mbps = computeThroughput_Mbps(refTower.dlSlots, refTower.mimoLayers, mcs, numPRBs, sinr_db);
      return {
        label: served[i].label,
        sinr_db,
        rate_bpHz,
        effSnr_db: r.effSnr_db - couplingPenalty_dB,
        beamGain_dB: r.beamGain_dB,
        mcs,
        numPRBs,
        dataRate_Mbps
      };
    });
    const totalRate = userMetrics.reduce((s, u) => s + u.rate_bpHz, 0);
    const totalDataRate_Mbps = userMetrics.reduce((s, u) => s + u.dataRate_Mbps, 0);

    this.mimoMetrics = {
      users: userMetrics,
      totalRate,
      totalDataRate_Mbps,
      spectralEff: totalRate / Math.max(1, userMetrics.length),
      preconderNorm,
      channelCondition,
      isActive: true,
      bandwidth_MHz: refTower.channelBandwidth_MHz
    };
  }

  private estimateConditionNumber(H: CMatrix): number {
    const HHh = matMul(H, hermitian(H));
    const diag = HHh.map((row, i) => Math.abs(row[i].re));
    const mx = Math.max(...diag), mn = Math.min(...diag);
    return mn > 1e-12 ? Math.sqrt(mx / mn) : 999;
  }

  private recompute(t: TowerParams): void {
    t.beamWidth = computeBeamWidth(t.numElements, t.spacing, t.frequency, t.window);
    t.bandwidth = bandwidthForFreq(t.frequency);
    t.numPRBs = computeNumPRBs(t.channelBandwidth_MHz, t.subcarrierSpacing_kHz);
    if (!t.autoSteerEnabled || this.servingCount(t.id) === 0) t.activeSteeringAngle = t.steeringAngle;
  }

  private updateServingTowers(): void {
    const cw = this.canvasW || 600;
    const ch = this.canvasH || 400;
    const R = this.towerRadius;

    for (const t of this.towers) {
      if (!t.autoSteerEnabled) t.activeSteeringAngle = t.steeringAngle;
      else if (this.servingCount(t.id) === 0) t.activeSteeringAngle = t.steeringAngle;
    }

    // Snapshot counts before we mutate assignments (for primary-user tracking).
    const prevCountByTower = new Map<number, number>();
    for (const u of this.users) {
      if (u.servingTower === null) continue;
      prevCountByTower.set(u.servingTower, (prevCountByTower.get(u.servingTower) ?? 0) + 1);
    }

    // Canvas-pixel → metre scale factor (same as used in the MIMO pipeline).
    const CANVAS_SCALE_COUPLING = 500 / Math.min(cw, ch);

    /**
     * Lightweight single-user throughput proxy for a given tower–user pair.
     * Uses the same RF-physics functions as the full MIMO pipeline so that the
     * estimate is physically consistent, but avoids the full ZF matrix inversion.
     *
     * When two towers are the same distance away from the user this score is
     * used as the tiebreaker: the user couples to whichever tower can deliver
     * higher throughput.
     */
    const throughputProxy = (t: TowerParams, dist_px: number): number => {
      const dist_m = dist_px * CANVAS_SCALE_COUPLING;
      const txPower_dBm = 10 + t.snr * (36 / 60);
      // Beam steered directly toward this user → full main-lobe gain.
      const beamGain_dB = 10 * Math.log10(Math.max(t.numElements, 1));
      const snr_db = effectiveSNR(txPower_dBm, t.frequency, beamGain_dB, dist_m);
      const windowLoss_dB = 10 * Math.log10(WINDOW_SINR_FACTOR[t.window] ?? 1.0);
      const sinr_db = snr_db + windowLoss_dB;
      const mcs = distanceToMCS(dist_px, R);
      return computeThroughput_Mbps(t.dlSlots, t.mimoLayers, mcs, t.numPRBs, sinr_db);
    };

    for (const u of this.users) {
      if (this.hiddenUsers.has(u.id)) { u.servingTower = null; u.doa = null; continue; }
      const prevTower = u.servingTower;
      const ux = u.x * cw, uy = u.y * ch;
      let best: TowerParams | null = null, bestDist = Infinity, bestThroughput = -Infinity;
      for (const t of this.towers) {
        if (this.hiddenTowers.has(t.id)) continue;
        const d = Math.hypot(ux - t.x * cw, uy - t.y * ch);
        if (d > R) continue;

        // Manual steering rule: if auto-steer is disabled, only couple when the
        // steered beam wedge "touches" the user (within beamwidth around steering angle).
        if (!t.autoSteerEnabled) {
          const doaDeg = computeDOA(t, ux, uy, cw, ch);
          const halfBw = (t.beamWidth || 0) / 2;
          if (halfBw > 0 && angleDiffDeg(doaDeg, t.activeSteeringAngle) > halfBw) continue;
        }

        // Primary criterion: distance (closer = better signal).
        // Tiebreaker (equidistant towers, within 1 px): prefer the tower that
        // offers higher throughput to this user based on its RF parameters.
        const DIST_EPSILON_PX = 1.0;
        if (d < bestDist - DIST_EPSILON_PX) {
          // Strictly closer — adopt without computing throughput.
          bestDist = d; best = t;
          bestThroughput = throughputProxy(t, d);
        } else if (d <= bestDist + DIST_EPSILON_PX && best !== null) {
          // Equidistant — use throughput as the tiebreaker.
          const tp = throughputProxy(t, d);
          if (tp > bestThroughput) { bestDist = d; best = t; bestThroughput = tp; }
        }
      }
      if (best) {
        u.servingTower = best.id;
        u.doa = computeDOA(best, ux, uy, cw, ch);
        if (prevTower !== best.id) {
          const prevCount = prevCountByTower.get(best.id) ?? 0;
          if (prevCount === 0 && !this.primaryServedUserByTower.has(best.id)) {
            this.primaryServedUserByTower.set(best.id, u.id);
          }
        }
        // Do NOT overwrite best.steeringAngle (user-controlled) or
        // best.activeSteeringAngle here — they are computed below from all served users.
      } else {
        u.servingTower = null;
        u.doa = null;
      }
    }

    // Clean up primary-user tracking when a tower serves nobody.
    const currCountByTower = new Map<number, number>();
    for (const u of this.users) {
      if (u.servingTower === null) continue;
      currCountByTower.set(u.servingTower, (currCountByTower.get(u.servingTower) ?? 0) + 1);
    }
    for (const t of this.towers) {
      if ((currCountByTower.get(t.id) ?? 0) === 0) this.primaryServedUserByTower.delete(t.id);
    }

    // Run MIMO pipeline for all towers that have users
    const CANVAS_SCALE = 500 / Math.min(cw, ch);
    this.zfCache.clear();
    for (const tower of this.towers) {
      const served = this.users.filter(u => u.servingTower === tower.id && u.doa !== null);
      if (served.length > 0) {
        if (tower.autoSteerEnabled) {
          const dists = served.map(u =>
            Math.hypot((u.x - tower.x) * cw, (u.y - tower.y) * ch) * CANVAS_SCALE
          );
          this.runMIMOPipeline(tower, served, dists);
          // Set activeSteeringAngle to the mean of all served users' DOAs so the
          // label/badge stays meaningful and is not just "last user wins".
          tower.activeSteeringAngle =
            served.reduce((sum, u) => sum + u.doa!, 0) / served.length;
        } else {
          // Manual-steer mode: keep single-beam steering; do not compute ZF/W.
          tower.activeSteeringAngle = tower.steeringAngle;
        }
      }
    }

    this.recomputeMIMOMetrics();
    this.cdr.detectChanges();
  }

  private resizePending = false;

  private onResize(): void {
    // Debounce: only run once per animation frame to avoid feedback loops
    // caused by the MIMO panel changing height which re-fires the observer.
    if (this.resizePending) return;
    this.resizePending = true;
    requestAnimationFrame(() => {
      this.resizePending = false;
      const el = this.wrapperRef?.nativeElement;
      const canvas = this.canvasRef?.nativeElement;
      if (!el || !canvas) return;

      // Read size from the wrapper's bounding rect (post-layout, stable value)
      // rather than clientWidth/clientHeight which can be mid-reflow.
      const rect = el.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w < 10 || h < 10) return; // skip degenerate states during collapse

      this.canvasW = w;
      this.canvasH = h;
      canvas.width = w;
      canvas.height = h;
      this.towerRadius = Math.min(w, h) * TOWER_RADIUS_FRACTION;

      // Re-evaluate serving with corrected geometry
      this.updateServingTowers();
      this.scheduleRender();
    });
  }

  private canvasOffset(e: MouseEvent): { ox: number; oy: number } {
    const rect = this.canvasRef.nativeElement.getBoundingClientRect();
    return { ox: e.clientX - rect.left, oy: e.clientY - rect.top };
  }

  private scheduleRender(): void {
    if (this.animFrame) return;
    this.animFrame = requestAnimationFrame(() => {
      this.animFrame = null;
      this.zone.runOutsideAngular(() => this.render());
    });
  }

  private render(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const W = this.canvasW, H = this.canvasH;
    if (!W || !H) return;
    const R = this.towerRadius;

    // Precompute per-tower steering weights for canvas visualization (one set per tower).
    // This makes the heatmap and wedges respond to manual steering immediately.
    const towerViz = this.towers.map(t => {
      const N = t.numElements;
      const lambda = SPEED_OF_LIGHT / t.frequency;
      const k0 = (2 * Math.PI) / lambda;
      const win = computeWindowWeights(N, t.window);
      const thetaSteer = (t.activeSteeringAngle * Math.PI) / 180;
      const wSteer = buildSteeringWeights(N, t.spacing, k0, thetaSteer, win);
      const peak = arrayFactorPower(wSteer, N, t.spacing, k0, thetaSteer);
      return { t, N, k0, wSteer, peak: Math.max(peak, 1e-30) };
    });

    // ── Background + grid ────────────────────────────────────
    ctx.fillStyle = '#080c18';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(0,212,255,0.04)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // ── Coverage heatmap ─────────────────────────────────────
    // Disabled by design: keep the canvas clean so only the steerable beam is visible.

    // ── Coverage zone borders ────────────────────────────────
    for (const t of this.towers) {
      if (this.hiddenTowers.has(t.id)) continue;
      const tx = t.x * W, ty = t.y * H;
      const sel = t.id === this.selectedTower;
      ctx.save();
      ctx.beginPath(); ctx.arc(tx, ty, R, 0, Math.PI * 2);
      ctx.strokeStyle = t.color + (sel ? 'aa' : '44');
      ctx.lineWidth = sel ? 1.5 : 1;
      ctx.setLineDash([6, 5]); ctx.stroke(); ctx.setLineDash([]);
      ctx.restore();
    }

    // ── Beam patterns (one wedge per served user, or standby if idle) ─
    for (const t of this.towers) {
      if (this.hiddenTowers.has(t.id)) continue;
      const tx = t.x * W, ty = t.y * H;
      const sel = t.id === this.selectedTower;
      const bRad = Math.max(W, H) * 0.45;
      const hBW = ((t.beamWidth / 2) * Math.PI) / 180;
      const servedUsers = this.users.filter(u => u.servingTower === t.id && u.doa !== null);
      const busy = servedUsers.length > 0;

      if (busy && t.autoSteerEnabled) {
        // Draw one independent wedge per served user using their individual DOA
        for (const u of servedUsers) {
          const bAng = (u.doa! * Math.PI) / 180;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.arc(tx, ty, bRad, -Math.PI / 2 + bAng - hBW, -Math.PI / 2 + bAng + hBW);
          ctx.closePath();
          const bg = ctx.createRadialGradient(tx, ty, 0, tx, ty, bRad);
          bg.addColorStop(0, t.color + 'cc');
          bg.addColorStop(0.3, t.color + (sel ? '55' : '22'));
          bg.addColorStop(1, t.color + '00');
          ctx.fillStyle = bg; ctx.fill();
          if (sel) { ctx.strokeStyle = t.color + '88'; ctx.lineWidth = 1; ctx.stroke(); }
          ctx.restore();

          // Boresight ray for this user's beam
          ctx.save();
          ctx.strokeStyle = t.color + 'cc';
          ctx.lineWidth = sel ? 1.5 : 0.8;
          ctx.beginPath(); ctx.moveTo(tx, ty);
          ctx.lineTo(tx + bRad * Math.sin(bAng), ty - bRad * Math.cos(bAng));
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // Standby or manual override: single beam at configured steering angle
        const bAng = (t.activeSteeringAngle * Math.PI) / 180;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.arc(tx, ty, bRad, -Math.PI / 2 + bAng - hBW, -Math.PI / 2 + bAng + hBW);
        ctx.closePath();
        const bg = ctx.createRadialGradient(tx, ty, 0, tx, ty, bRad);
        bg.addColorStop(0, t.color + 'cc');
        bg.addColorStop(0.3, t.color + '22');
        bg.addColorStop(1, t.color + '00');
        ctx.fillStyle = bg; ctx.fill();
        if (sel) { ctx.strokeStyle = t.color + '88'; ctx.lineWidth = 1; ctx.stroke(); }
        ctx.restore();

        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = t.color + '88';
        ctx.lineWidth = sel ? 1.5 : 0.8;
        ctx.beginPath(); ctx.moveTo(tx, ty);
        ctx.lineTo(tx + bRad * Math.sin(bAng), ty - bRad * Math.cos(bAng));
        ctx.stroke(); ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // ── ZF per-user narrow sub-beams ─────────────────────────
    for (const tower of this.towers) {
      if (this.hiddenTowers.has(tower.id)) continue;
      const cached = this.zfCache.get(tower.id);
      if (!cached) continue;
      const served = this.users.filter(u => u.servingTower === tower.id && u.doa !== null);
      const tx = tower.x * W, ty = tower.y * H;
      const zfRad = Math.max(W, H) * 0.33;

      for (let k = 0; k < served.length; k++) {
        const u = served[k];
        const doaRad = (u.doa! * Math.PI) / 180;
        // Use the tower's actual computed beamWidth (half-width in radians)
        // divided by 2 for the ZF sub-beam to make it visually narrower than the
        // wide-beam envelope, matching realistic ZF null-steering behaviour.
        const zfHBW = ((tower.beamWidth / 2) * Math.PI) / 180 * 0.5;

        ctx.save();
        ctx.beginPath(); ctx.moveTo(tx, ty);
        ctx.arc(tx, ty, zfRad, -Math.PI / 2 + doaRad - zfHBW, -Math.PI / 2 + doaRad + zfHBW);
        ctx.closePath();
        const fg = ctx.createRadialGradient(tx, ty, 0, tx, ty, zfRad);
        fg.addColorStop(0, tower.color + 'ff');
        fg.addColorStop(0.6, tower.color + '55');
        fg.addColorStop(1, tower.color + '00');
        ctx.fillStyle = fg;
        ctx.globalAlpha = 0.6;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.restore();

        // SINR / rate label along beam
        const midAng = -Math.PI / 2 + doaRad;
        const lx = tx + zfRad * 0.55 * Math.cos(midAng);
        const ly = ty + zfRad * 0.55 * Math.sin(midAng);
        const um = this.mimoMetrics.users.find(m => m.label === u.label);
        if (um) {
          ctx.save();
          ctx.font = 'bold 8px JetBrains Mono, monospace';
          ctx.fillStyle = tower.color;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(`${u.label}: ${um.sinr_db.toFixed(1)}dB`, lx, ly);
          ctx.font = '7px JetBrains Mono, monospace';
          ctx.fillStyle = 'rgba(240,244,255,0.75)';
          ctx.fillText(`${um.rate_bpHz.toFixed(1)} b/s/Hz`, lx, ly + 10);
          ctx.restore();
        }
      }
    }

    // ── Beam connectivity: all tower↔user pairs, styled by distance ─
    {
      // Pre-compute all pairwise distances (in pixels)
      const allDists: { t: TowerParams; u: UserIcon; dist: number }[] = [];
      for (const t of this.towers) {
        if (this.hiddenTowers.has(t.id)) continue;
        for (const u of this.users) {
          if (this.hiddenUsers.has(u.id)) continue;
          const dist = Math.hypot(u.x * W - t.x * W, u.y * H - t.y * H);
          allDists.push({ t, u, dist });
        }
      }
      // Draw non-serving (potential) beams first (behind serving beams)
      for (const { t, u, dist } of allDists) {
        if (u.servingTower === t.id) continue;   // skip serving — drawn later
        const tx = t.x * W, ty = t.y * H, ux = u.x * W, uy = u.y * H;
        const withinRange = dist <= R;
        // Normalised distance [0=tower, 1=edge]: drives line width & alpha
        const normDist = Math.min(dist / Math.max(R, 1), 1);
        const alpha = withinRange ? (0.22 - normDist * 0.18) : 0.07;
        const lw = withinRange ? Math.max(0.4, 1.5 * (1 - normDist)) : 0.3;

        ctx.save();
        ctx.setLineDash([3, 7]);
        ctx.strokeStyle = t.color + Math.round(alpha * 255).toString(16).padStart(2, '0');
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(ux, uy); ctx.stroke();
        ctx.setLineDash([]);

        // Distance label — only for in-range pairs so canvas stays readable
        if (withinRange) {
          const mx = (tx + ux) / 2, my = (ty + uy) / 2;
          const distM = (dist / R * 500).toFixed(0); // scale to ~500m max radius
          ctx.font = '7px JetBrains Mono, monospace';
          ctx.fillStyle = t.color + Math.round((alpha + 0.2) * 255).toString(16).padStart(2, '0');
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(`${distM}m`, mx, my - 5);
        }
        ctx.restore();
      }

      // Draw serving beams on top (solid, colour-coded, labelled)
      for (const u of this.users) {
        if (this.hiddenUsers.has(u.id)) continue;
        if (u.servingTower === null) continue;
        const t = this.towers.find(t => t.id === u.servingTower)!;
        const tx = t.x * W, ty = t.y * H, ux = u.x * W, uy = u.y * H;
        const dist = Math.hypot(ux - tx, uy - ty);
        const normDist = Math.min(dist / Math.max(R, 1), 1);

        // Colour transitions: green (close) → yellow → red (far edge)
        const r = Math.round(normDist < 0.5 ? normDist * 2 * 255 : 255);
        const g = Math.round(normDist < 0.5 ? 255 : (1 - normDist) * 2 * 255);
        const qualColor = `rgb(${r},${g},30)`;
        const lw = Math.max(1.0, 3.0 * (1 - normDist * 0.7));

        ctx.save();
        // Glow pass
        ctx.shadowColor = qualColor;
        ctx.shadowBlur = 8 + (1 - normDist) * 10;
        ctx.strokeStyle = qualColor;
        ctx.lineWidth = lw + 1;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(ux, uy); ctx.stroke();
        ctx.shadowBlur = 0;

        // Core line (tower colour tint so tower identity is preserved)
        ctx.strokeStyle = t.color + 'cc';
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(ux, uy); ctx.stroke();

        // Distance + signal-quality badge at midpoint
        const mx = (tx + ux) / 2, my = (ty + uy) / 2;
        const distM = (dist / R * 500).toFixed(0);
        const quality = normDist < 0.33 ? 'STRONG' : normDist < 0.66 ? 'MEDIUM' : 'WEAK';
        const badgeAlpha = 'cc';
        ctx.font = 'bold 8px JetBrains Mono, monospace';
        ctx.fillStyle = qualColor;
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(`${distM}m`, mx, my - 1);
        ctx.font = '7px Inter, sans-serif';
        ctx.fillStyle = qualColor + badgeAlpha;
        ctx.textBaseline = 'top';
        ctx.fillText(quality, mx, my + 1);
        ctx.restore();
      }

      // ── DOA arcs (preserved from original) ───────────────────
      for (const u of this.users) {
        if (this.hiddenUsers.has(u.id)) continue;
        if (u.servingTower === null || u.doa === null) continue;
        const t = this.towers.find(t => t.id === u.servingTower)!;
        if (this.hiddenTowers.has(t.id)) continue;
        const tx = t.x * W, ty = t.y * H;
        ctx.save();
        const arcR = 40, doaRad = (u.doa * Math.PI) / 180;
        const aStart = -Math.PI / 2, aEnd = aStart + doaRad;
        ctx.beginPath(); ctx.arc(tx, ty, arcR, aStart, aEnd, u.doa < 0);
        ctx.strokeStyle = t.color + '99'; ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]); ctx.stroke(); ctx.setLineDash([]);
        const mAng = aStart + doaRad / 2;
        ctx.font = '9px JetBrains Mono, monospace';
        ctx.fillStyle = t.color + 'dd'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(`${u.doa.toFixed(1)}°`, tx + (arcR + 14) * Math.cos(mAng), ty + (arcR + 14) * Math.sin(mAng));
        ctx.restore();
      }
    }

    // ── Tower icons ──────────────────────────────────────────
    for (const t of this.towers) {
      if (this.hiddenTowers.has(t.id)) continue;
      const tx = t.x * W, ty = t.y * H;
      const sel = t.id === this.selectedTower;
      const busy = this.servingCount(t.id) > 0;
      const cached = this.zfCache.get(t.id);

      if (sel) {
        const g = ctx.createRadialGradient(tx, ty, 14, tx, ty, 30);
        g.addColorStop(0, t.color + '44'); g.addColorStop(1, t.color + '00');
        ctx.beginPath(); ctx.arc(tx, ty, 30, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
      }

      ctx.save();
      ctx.beginPath(); ctx.arc(tx, ty, sel ? 18 : 14, 0, Math.PI * 2);
      ctx.fillStyle = sel ? t.color + '33' : '#111827';
      ctx.strokeStyle = t.color; ctx.lineWidth = sel ? 2.5 : 1.5;
      ctx.fill(); ctx.stroke(); ctx.restore();

      if (busy) {
        ctx.save(); ctx.beginPath();
        ctx.arc(tx, ty, 22 + (Date.now() % 1000) / 60, 0, Math.PI * 2);
        ctx.strokeStyle = t.color + '44'; ctx.lineWidth = 1; ctx.stroke(); ctx.restore();
      }

      ctx.font = `${sel ? 16 : 13}px serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('📡', tx, ty);

      ctx.font = `600 10px Inter, sans-serif`; ctx.fillStyle = t.color;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(t.label, tx, ty + (sel ? 22 : 18));

      ctx.font = `9px JetBrains Mono, monospace`; ctx.fillStyle = 'rgba(240,244,255,0.7)';
      ctx.fillText(`${t.snr}dB SNR`, tx, ty + (sel ? 33 : 29));

      if (busy) {
        ctx.font = `8px Inter, sans-serif`; ctx.fillStyle = '#22c55e';
        ctx.fillText(`🎯 ${t.activeSteeringAngle.toFixed(1)}°`, tx, ty + (sel ? 44 : 40));
        if (cached) {
          ctx.font = `bold 7px Inter, sans-serif`; ctx.fillStyle = '#00ffb3';
          ctx.fillText(`ZF K=${this.servingCount(t.id)}`, tx, ty + (sel ? 55 : 50));
        }
      }
    }

    // ── User icons ───────────────────────────────────────────
    for (const u of this.users) {
      if (this.hiddenUsers.has(u.id)) continue;
      const ux = u.x * W, uy = u.y * H;
      const isActive = u.id === this.activeUser;
      const coupled = u.servingTower !== null;
      const sColor = coupled ? this.towers[u.servingTower!].color : '#8899bb';
      const um = this.mimoMetrics.users.find(m => m.label === u.label);

      if (coupled) {
        ctx.save(); ctx.beginPath(); ctx.arc(ux, uy, 16, 0, Math.PI * 2);
        ctx.strokeStyle = sColor + '99'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
      }

      ctx.save(); ctx.beginPath(); ctx.arc(ux, uy, isActive ? 12 : 10, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? '#1a2640' : '#111827';
      ctx.strokeStyle = isActive ? '#ffffff' : '#8899bb';
      ctx.lineWidth = isActive ? 2 : 1.5; ctx.fill(); ctx.stroke(); ctx.restore();

      ctx.font = `${isActive ? 12 : 10}px serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('👤', ux, uy);

      ctx.font = `600 9px Inter, sans-serif`;
      ctx.fillStyle = isActive ? '#ffffff' : '#8899bb';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(u.label, ux, uy + 14);

      if (coupled && um) {
        const sinrColor = um.sinr_db > 15 ? '#00ff9d' : um.sinr_db > 5 ? '#00d4ff' : '#ff6b35';
        ctx.font = `700 8px JetBrains Mono, monospace`;
        ctx.fillStyle = sinrColor;
        ctx.fillText(`${um.sinr_db.toFixed(1)}dB`, ux, uy + 24);
        ctx.font = `7px JetBrains Mono, monospace`;
        ctx.fillStyle = 'rgba(200,210,255,0.8)';
        ctx.fillText(`${um.rate_bpHz.toFixed(1)}b/s/Hz`, ux, uy + 33);
      } else if (!coupled) {
        ctx.font = `8px Inter, sans-serif`; ctx.fillStyle = '#ff4444aa';
        ctx.fillText('no signal', ux, uy + 24);
      }
    }

    requestAnimationFrame(() => this.scheduleRender());
  }
}
