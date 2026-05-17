"""
Core radar simulation engine with true phased-array beamforming.

Key changes from the phenomenological (Gaussian) model
──────────────────────────────────────────────────────
• Beam pattern is now *synthesised* from a Uniform Circular Array (UCA).
  Each of the M elements sits on a circle at λ/2 arc-spacing, giving
  physical radius  a = M·λ / (4π).

• The array factor
      AF(θ, θ₀) = (1/M) Σ_m  exp[ j·k·( r_m·û(θ) − r_m·û(θ₀) ) ]
  is evaluated with full complex phasor math; sidelobes, grating lobes,
  and scan-dependent beamwidth all emerge naturally.

• compute_signal_at() integrates each body's angular extent against the
  *two-way* power pattern |AF|⁴  (Tx gain × Rx gain).

• fire_pulse() spreads received power into the angular buffer using the
  one-way |AF| pattern so that sidelobes are visible on the display.

• _bw() = 360/M is kept as a convenience *estimate* — accurate to within
  a few percent for a UCA at λ/2 spacing.  Detection / deconvolution
  code that references _bw() is unchanged.

Detection pipeline
──────────────────
• CA-CFAR with ordered-statistics trimming to handle multi-target masking.
• Guard band sized to cover the full main lobe.
• Sidelobe blanking with absolute-presence fallback.
• Power-weighted circular centroid for accurate angle estimation.

Performance
───────────
• Element phase vectors are cached and reused across calls.
"""

import math
import random

import numpy as np

BUF_N          = 720
ARRAY_R        = 0.12
BODY_ANG_SCALE = 0.08
MAX_BODIES     = 5
BODY_COLORS    = ['#D85A30', '#1D9E75', '#9b59b6', '#e67e22', '#2980b9']

WAVELENGTH     = 0.03
AF_FLOOR       = 1e-3


class RadarEngine:

    SIDELOBE_RATIO = 0.12

    def __init__(self):
        # ── tunables ────────────────────────────────────────────
        self.M                   = 16
        self.noise               = 0.06
        self.scan_speed          = 2.0
        self.beam_width_override = 0
        self.detection_threshold = 0.20
        self.wavelength          = WAVELENGTH

        # ── scan state ──────────────────────────────────────────
        self.scan_angle  = 0.0
        self.scan_mode   = 'broad'
        self.frame_count = 0

        # ── buffers ─────────────────────────────────────────────
        self.sig_buf      = np.zeros(BUF_N, dtype=float)
        self.peak_buf     = np.zeros(BUF_N, dtype=float)
        self.written      = np.zeros(BUF_N, dtype=np.uint8)
        self.stable_max_v = 0.0

        # ── bodies (targets) ───────────────────────────────────
        self.bodies = [
            {'x':  0.5, 'y': -0.3, 'size': 1.0, 'id': 1},
            {'x': -0.3, 'y':  0.55, 'size': 0.4, 'id': 2},
        ]
        self.next_id = 3

        # ── sweep tracking ──────────────────────────────────────
        self.full_sweep_done = False
        self.total_swept     = 0.0

        # ── detection results ───────────────────────────────────
        self.live_detections = []


        self.mode_label = 'Broad Scan Mode'
        self.mode_desc  = (
            'Wide beam, fast sweep — detects presence quickly '
            'but poor size accuracy.'
        )

        # ── AF cache ───────────────────────────────────────────
        self._af_cache_M  = None
        self._af_cache_k  = None
        self._af_cache_ex = None
        self._af_cache_ey = None

    # ────────────────────────────────────────────────────────────
    #  Scalar helpers
    # ────────────────────────────────────────────────────────────

    def _bw(self):
        return (self.beam_width_override
                if self.beam_width_override > 0
                else 360.0 / self._effective_M())

    def _effective_M(self):
        if self.beam_width_override > 0:
            return max(4, int(round(360.0 / self.beam_width_override)))
        return self.M

    @staticmethod
    def _rcs(b):
        return 0.05 + b['size'] * 2.5

    @staticmethod
    def _ang_hw(b):
        d = math.hypot(b['x'], b['y'])
        return math.degrees(math.atan2(b['size'] * BODY_ANG_SCALE,
                                       max(d, 0.06)))

    @staticmethod
    def _adiff(a, b):
        d = a - b
        return ((d % 360) + 540) % 360 - 180

    @staticmethod
    def _deg2idx(d):
        return int(round(d * (BUF_N / 360))) % BUF_N

    @staticmethod
    def _idx2deg(i):
        return (i / BUF_N) * 360.0

    @staticmethod
    def _clamp(v, lo, hi):
        return max(lo, min(hi, v))

    # ────────────────────────────────────────────────────────────
    #  Phased-array geometry
    # ────────────────────────────────────────────────────────────

    def _array_radius_physical(self, M=None):
        if M is None:
            M = self._effective_M()
        return M * self.wavelength / (4.0 * math.pi)

    def _element_positions(self, M=None):
        if M is None:
            M = self._effective_M()
        a     = self._array_radius_physical(M)
        alpha = np.linspace(0, 2.0 * np.pi, M, endpoint=False)
        return a * np.cos(alpha), a * np.sin(alpha)

    # ────────────────────────────────────────────────────────────
    #  Cached element geometry
    # ────────────────────────────────────────────────────────────

    def _ensure_af_cache(self):
        """
        Cache element positions and wavenumber so _compute_af
        doesn't recompute them every single call.
        Invalidated when M or wavelength changes.
        """
        M = self._effective_M()
        k = 2.0 * math.pi / self.wavelength

        if self._af_cache_M == M and self._af_cache_k == k:
            return

        ex, ey = self._element_positions(M)
        self._af_cache_M  = M
        self._af_cache_k  = k
        self._af_cache_ex = ex
        self._af_cache_ey = ey

    def _invalidate_af_cache(self):
        self._af_cache_M = None

    # ────────────────────────────────────────────────────────────
    #  Array-factor computation (optimised)
    # ────────────────────────────────────────────────────────────

    def _compute_af(self, theta_deg, steer_deg):
        """
        Normalised one-way array-factor magnitude |AF(θ,θ₀)|/M.
        Uses cached element positions for speed.
        """
        self._ensure_af_cache()

        M  = self._af_cache_M
        k  = self._af_cache_k
        ex = self._af_cache_ex
        ey = self._af_cache_ey

        # Steering phases
        t0 = math.radians(steer_deg)
        psi_steer = k * (ex * math.cos(t0) + ey * math.sin(t0))

        theta = np.radians(np.asarray(theta_deg, dtype=float))
        scalar_input = theta.ndim == 0
        theta = np.atleast_1d(theta)

        cos_t = np.cos(theta)[:, np.newaxis]
        sin_t = np.sin(theta)[:, np.newaxis]

        psi_obs = k * (ex[np.newaxis, :] * cos_t +
                       ey[np.newaxis, :] * sin_t)

        delta_psi  = psi_obs - psi_steer[np.newaxis, :]
        af_complex = np.sum(np.exp(1j * delta_psi), axis=1)
        af_mag     = np.abs(af_complex) / M

        if scalar_input:
            return float(af_mag[0])
        return af_mag

    def _compute_af_power_2way(self, theta_deg, steer_deg):
        af = self._compute_af(theta_deg, steer_deg)
        return af ** 4

    # ────────────────────────────────────────────────────────────
    #  Signal model
    # ────────────────────────────────────────────────────────────

    def compute_signal_at(self, scan_deg, override_bw=None):
        saved_bwo = self.beam_width_override
        if override_bw is not None:
            self.beam_width_override = override_bw
            self._invalidate_af_cache()

        sig = 0.0

        for b in self.bodies:
            dist = math.hypot(b['x'], b['y'])
            if dist < 0.03:
                continue

            ang_deg = (math.degrees(math.atan2(b['y'], b['x'])) + 360) % 360
            rng4    = self._clamp(dist, 0.05, 2) ** 4
            rcs     = self._rcs(b)
            hw      = self._ang_hw(b)

            n_s = max(3, int(math.ceil(hw * 2)))
            sample_angles = np.array([
                ang_deg + (s / max(n_s, 1)) * hw
                for s in range(-n_s, n_s + 1)
            ])

            weights = self._compute_af_power_2way(sample_angles, scan_deg)
            integ   = float(np.mean(weights))
            sig    += rcs / rng4 * integ

        if override_bw is not None:
            self.beam_width_override = saved_bwo
            self._invalidate_af_cache()

        return sig + self.noise * (0.5 + 0.5 * random.random())

    # ────────────────────────────────────────────────────────────
    #  Pulse model
    # ────────────────────────────────────────────────────────────

    def fire_pulse(self, steer_deg, override_bw=None):
        saved_bwo = self.beam_width_override
        if override_bw is not None:
            self.beam_width_override = override_bw
            self._invalidate_af_cache()

        peak_power = self.compute_signal_at(steer_deg, override_bw)

        bw         = self._bw()
        half_span  = max(2.0 * bw, 15.0)
        half_bins  = max(2, int(math.ceil(half_span * (BUF_N / 360))))
        center_bin = self._deg2idx(steer_deg)

        offsets  = np.arange(-half_bins, half_bins + 1)
        bin_idxs = (center_bin + offsets) % BUF_N
        bin_degs = self._idx2deg(bin_idxs)

        af_vals = self._compute_af(bin_degs, steer_deg)
        powers  = peak_power * af_vals
        mask    = af_vals >= AF_FLOOR

        for i in range(len(offsets)):
            if not mask[i]:
                continue
            bi  = int(bin_idxs[i])
            pwr = float(powers[i])
            if pwr > self.sig_buf[bi]:
                self.sig_buf[bi] = pwr
            if pwr > self.peak_buf[bi]:
                self.peak_buf[bi] = pwr
            self.written[bi] = 1

        if override_bw is not None:
            self.beam_width_override = saved_bwo
            self._invalidate_af_cache()

    # ────────────────────────────────────────────────────────────
    #  Buffer operations
    # ────────────────────────────────────────────────────────────

    def reset_buffer(self):
        self.sig_buf          = np.zeros(BUF_N, dtype=float)
        self.peak_buf         = np.zeros(BUF_N, dtype=float)
        self.written          = np.zeros(BUF_N, dtype=np.uint8)
        self.stable_max_v     = 0.0
        self.live_detections  = []
        self.full_sweep_done  = False
        self.total_swept      = 0.0
        self._invalidate_af_cache()

    # ────────────────────────────────────────────────────────────
    #  CA-CFAR + clustering + sidelobe blanking
    # ────────────────────────────────────────────────────────────

    def _cfar_threshold_map(self, pb, wr):
        bw = self._bw()

        guard_deg = max(5.0, 1.0 * bw)
        N_guard   = max(3, round(guard_deg * BUF_N / 360))

        train_deg = max(30.0, 3.0 * bw)
        N_train   = max(20, round(train_deg * BUF_N / 360))

        alpha           = 3.0
        abs_floor       = self.noise * 2.0
        min_train_cells = 6

        threshold = np.full(BUF_N, np.inf)
        cfar_mask = np.zeros(BUF_N, dtype=bool)

        for i in range(BUF_N):
            if not wr[i]:
                continue

            train = []
            for side in (-1, 1):
                for d in range(N_guard + 1, N_guard + N_train + 1):
                    j = (i + side * d) % BUF_N
                    if wr[j]:
                        train.append(pb[j])

            if len(train) < min_train_cells:
                thr = abs_floor
            else:
                train_sorted = sorted(train)
                trim_count   = max(1, len(train_sorted) // 4)
                trimmed      = train_sorted[:len(train_sorted) - trim_count]
                thr = max(alpha * float(np.mean(trimmed)), abs_floor)

            threshold[i] = thr
            cfar_mask[i] = pb[i] > thr

        return cfar_mask, threshold

    def _cluster_cfar_hits(self, cfar_mask, pb):
        bw           = self._bw()
        gap_deg      = max(5.0, 1.5 * bw)
        max_gap_bins = max(3, round(gap_deg * BUF_N / 360))

        hits = list(np.flatnonzero(cfar_mask))
        if not hits:
            return []

        clusters = []
        current  = [hits[0]]

        for idx in hits[1:]:
            gap = idx - current[-1]
            if min(gap, BUF_N - gap) <= max_gap_bins:
                current.append(idx)
            else:
                clusters.append(current)
                current = [idx]
        clusters.append(current)

        if len(clusters) > 1:
            wrap_gap = (BUF_N - clusters[-1][-1] + clusters[0][0]) % BUF_N
            if wrap_gap <= max_gap_bins:
                clusters[0] = clusters[-1] + clusters[0]
                clusters.pop()

        return clusters

    def run_detection(self):
        pb = self.peak_buf
        wr = self.written.astype(bool)

        if not np.any(wr):
            self.live_detections = []
            return

        written_max = float(np.max(np.where(wr, pb, 0.0)))
        if written_max < 0.001:
            self.live_detections = []
            return

        bw = self._bw()

        cfar_mask, _ = self._cfar_threshold_map(pb, wr)

        if not np.any(cfar_mask):
            self.live_detections = []
            return

        clusters = self._cluster_cfar_hits(cfar_mask, pb)

        if not clusters:
            self.live_detections = []
            return

        # Sidelobe blanking
        cluster_peaks = []
        for cl in clusters:
            cl_arr = np.array(cl)
            cluster_peaks.append(float(np.max(pb[cl_arr])))

        global_peak      = max(cluster_peaks)
        signal_presence  = max(self.noise * 4.0, written_max * 0.05)

        filtered_clusters = []
        for cl, cpk in zip(clusters, cluster_peaks):
            if (cpk >= self.SIDELOBE_RATIO * global_peak or
                    cpk >= signal_presence):
                filtered_clusters.append(cl)

        if not filtered_clusters:
            self.live_detections = []
            return

        clusters = filtered_clusters

        min_sep_deg    = max(1.5 * bw, 10.0)
        beam_fw        = bw
        RESOLVE_MARGIN = 0.20
        AVG_RCS        = 1.3

        def power_weighted_centroid(indices):
            idx_arr = np.array(indices)
            weights = pb[idx_arr]
            w_sum   = float(weights.sum())
            if w_sum < 1e-12:
                return self._idx2deg(int(idx_arr[len(idx_arr) // 2]))
            angles_rad = idx_arr / BUF_N * 2.0 * math.pi
            sin_c = float(np.dot(weights, np.sin(angles_rad))) / w_sum
            cos_c = float(np.dot(weights, np.cos(angles_rad))) / w_sum
            return (math.degrees(math.atan2(sin_c, cos_c)) + 360.0) % 360.0

        def measure_3db_width(idx):
            peak_val = float(pb[idx])
            if peak_val < 1e-12:
                return 0.0
            half_pwr = peak_val * 0.5

            def walk(direction):
                for d in range(1, BUF_N // 4):
                    bi = (idx + direction * d) % BUF_N
                    if not wr[bi] or pb[bi] < half_pwr:
                        prev = float(pb[(idx + direction * (d - 1)) % BUF_N])
                        curr = float(pb[bi]) if wr[bi] else 0.0
                        span = prev - curr
                        frac = ((prev - half_pwr) / span
                                if span > 1e-9 else 0.0)
                        return (d - 1) + frac
                return 0.0

            return (walk(-1) + walk(1)) * (360.0 / BUF_N)

        summaries = []
        for cl in clusters:
            cl_arr   = np.array(cl)
            peak_idx = int(cl_arr[np.argmax(pb[cl_arr])])
            summaries.append({
                'indices':  cl,
                'peak_idx': peak_idx,
                'peak_val': float(pb[peak_idx]),
                'centroid': power_weighted_centroid(cl),
                'span':     len(cl),
            })
        summaries.sort(key=lambda x: x['peak_val'], reverse=True)

        kept = []
        for s in summaries:
            skip = False
            for k in kept:
                diff = abs(self._adiff(s['centroid'], k['centroid']))
                if diff < min_sep_deg:
                    skip = True
                    break
            if not skip:
                kept.append(s)

        dets = []
        for kc in kept:
            pk_val = kc['peak_val']
            angle  = kc['centroid']

            meas_w    = measure_3db_width(kc['peak_idx'])
            meas_w    = max(meas_w, beam_fw * 0.5)
            excess_sq = meas_w**2 - beam_fw**2
            resolved  = excess_sq > (RESOLVE_MARGIN * beam_fw)**2

            est_dist = self._clamp(
                math.pow(self._clamp(AVG_RCS / max(pk_val, 1e-6),
                                     0.001, 16.0), 0.25),
                0.05, 2.0
            )

            if resolved:
                body_width_deg = math.sqrt(max(excess_sq, 0.01))
                body_hw_rad    = math.radians(body_width_deg / 2.0)
                est_size       = (math.tan(body_hw_rad)
                                  * self._clamp(est_dist, 0.05, 2.0)
                                  / BODY_ANG_SCALE)
                est_size       = self._clamp(est_size, 0.05, 2.5)
                confidence     = self._clamp(
                    0.5 + 0.5 * (1 - bw / 60), 0.3, 1.0
                )
            else:
                body_width_deg = 0.0
                est_rcs        = pk_val * est_dist**4
                est_size       = self._clamp(
                    (est_rcs - 0.05) / 2.5, 0.05, 2.5
                )
                confidence     = self._clamp(
                    0.2 + 0.3 * (1 - bw / 60), 0.1, 0.6
                )

            dets.append({
                'angle':         round(angle, 2),
                'peakVal':       round(pk_val, 6),
                'measuredWidth': round(meas_w, 2),
                'beamWidth':     round(beam_fw, 2),
                'bodyWidth':     round(body_width_deg, 2),
                'estSize':       round(est_size, 4),
                'estDist':       round(est_dist, 4),
                'confidence':    round(confidence, 3),
                'resolved':      resolved,
                'clusterSpan':   kc['span'],
            })

        self.live_detections = dets


    # ────────────────────────────────────────────────────────────
    #  Main tick
    # ────────────────────────────────────────────────────────────

    def tick(self):
        self.frame_count += 1

        if self.scan_speed > 0:
            self.fire_pulse(self.scan_angle)
            self.total_swept += self.scan_speed
            self.scan_angle   = (self.scan_angle + self.scan_speed) % 360

            if self.total_swept >= 360 and not self.full_sweep_done:
                self.full_sweep_done = True

        if self.frame_count % 10 == 0 and (
            self.full_sweep_done or self.total_swept > 180
        ):
            self.run_detection()

        written_mask = self.written.astype(bool)
        current_max  = (float(np.max(self.peak_buf[written_mask]))
                        if np.any(written_mask) else 0.0)
        if current_max < 0.01:
            current_max = 0.01
        alpha = 0.3 if current_max > self.stable_max_v else 0.003
        self.stable_max_v += (current_max - self.stable_max_v) * alpha
        if self.stable_max_v < 0.01:
            self.stable_max_v = 0.01

    # ────────────────────────────────────────────────────────────
    #  Mode changes
    # ────────────────────────────────────────────────────────────

    def set_mode(self, mode):
        self.scan_mode = mode
        if mode == 'broad':
            self.M          = 8
            self.scan_speed = 4
            self.beam_width_override = 0
            bw = self._bw()
            self.mode_label = 'Broad Scan Mode'
            self.mode_desc  = (
                f'Wide beam ({bw:.1f}°), fast — quick detection, '
                f'poor size accuracy.  '
                f'True AF pattern with {self.M} elements.'
            )
        elif mode == 'narrow':
            self.M          = 32
            self.scan_speed = 2
            self.beam_width_override = 0
            bw = self._bw()
            self.mode_label = 'Narrow Focus Mode'
            self.mode_desc  = (
                f'Thin beam ({bw:.1f}°), slow — accurate angular width '
                f'→ better size estimation.  '
                f'True AF pattern with {self.M} elements.'
            )

        self._invalidate_af_cache()
        self.reset_buffer()

    # ────────────────────────────────────────────────────────────
    #  Body management
    # ────────────────────────────────────────────────────────────

    def add_body(self, x=None, y=None, size=None):
        if len(self.bodies) >= MAX_BODIES:
            return
        if x is None:
            a = random.random() * math.pi * 2
            d = 0.25 + random.random() * 0.55
            x = math.cos(a) * d
            y = math.sin(a) * d
        if size is None:
            size = 0.2 + random.random() * 0.8
        self.bodies.append({
            'x': x, 'y': y, 'size': size, 'id': self.next_id
        })
        self.next_id += 1
        self.reset_buffer()

    def delete_body(self, body_id):
        self.bodies = [b for b in self.bodies if b['id'] != body_id]
        self.reset_buffer()

    def move_body(self, body_id, x, y):
        for b in self.bodies:
            if b['id'] == body_id:
                b['x'] = self._clamp(x, -0.97, 0.97)
                b['y'] = self._clamp(y, -0.97, 0.97)
                break
        self.reset_buffer()

    def resize_body(self, body_id, size):
        for b in self.bodies:
            if b['id'] == body_id:
                b['size'] = float(size)
                break
        self.reset_buffer()

    def set_param(self, key, value):
        if key == 'M':
            self.M = int(value)
            self._invalidate_af_cache()
            self.reset_buffer()
        elif key == 'noise':
            self.noise = float(value)
            self.reset_buffer()
        elif key == 'scanSpeed':
            self.scan_speed = float(value)
            self.reset_buffer()
        elif key == 'beamWidthOverride':
            self.beam_width_override = int(value)
            self._invalidate_af_cache()
            self.reset_buffer()
        elif key == 'detectionThreshold':
            self.detection_threshold = float(value)

    # ────────────────────────────────────────────────────────────
    #  State snapshot for frontend
    # ────────────────────────────────────────────────────────────

    def get_state(self):
        step       = 4
        sig_ds     = self.sig_buf[::step]
        peak_ds    = self.peak_buf[::step]
        written_ds = self.written[::step]

        sweep_pct = min(100, round(self.total_swept / 360 * 100))

        M      = self._effective_M()
        ex, ey = self._element_positions(M)
        phys_r = self._array_radius_physical(M)
        if phys_r > 1e-6:
            scale = ARRAY_R / phys_r
        else:
            scale = 1.0
        elem_x = (ex * scale).tolist()
        elem_y = (ey * scale).tolist()

        truth = []
        for i, b in enumerate(self.bodies):
            true_dist = math.hypot(b['x'], b['y'])
            true_ang  = (math.degrees(math.atan2(b['y'], b['x']))
                         + 360) % 360
            matched   = None
            best_diff = 999
            for di, det in enumerate(self.live_detections):
                diff = abs(self._adiff(det['angle'], true_ang))
                if diff < best_diff:
                    best_diff = diff
                    matched   = di
            is_matched = matched is not None and best_diff < 20
            truth.append({
                'bodyId':     b['id'],
                'color':      BODY_COLORS[i % len(BODY_COLORS)],
                'trueSize':   round(b['size'], 2),
                'trueDist':   round(true_dist, 2),
                'trueAngle':  round(true_ang, 1),
                'matchedIdx': matched if is_matched else None,
                'angleDiff':  (round(best_diff, 1)
                               if is_matched else None),
                'estSize':    (
                    round(self.live_detections[matched]['estSize'], 2)
                    if is_matched else None
                ),
                'sizeError':  (
                    round(abs(
                        self.live_detections[matched]['estSize']
                        - b['size']
                    ), 2)
                    if is_matched else None
                ),
            })

        return {
            'scanAngle':          round(self.scan_angle, 2),
            'beamWidth':          round(self._bw(), 2),
            'M':                  self.M,
            'effectiveM':         self._effective_M(),
            'scanSpeed':          self.scan_speed,
            'beamWidthOverride':  self.beam_width_override,
            'noise':              self.noise,
            'detectionThreshold': self.detection_threshold,
            'scanMode':           self.scan_mode,
            'modeLabel':          self.mode_label,
            'modeDesc':           self.mode_desc,
            'bodies':             self.bodies,
            'sigBuf':             np.round(sig_ds, 4).tolist(),
            'peakBuf':            np.round(peak_ds, 4).tolist(),
            'written':            written_ds.astype(int).tolist(),
            'bufN':               BUF_N,
            'bufStep':            step,
            'stableMaxV':         round(self.stable_max_v, 5),
            'detections':         self.live_detections,
            'fullSweepDone':      self.full_sweep_done,
            'sweepPct':           sweep_pct,
            'truth':              truth,

            'elementPositions':   {'x': elem_x, 'y': elem_y},
            'arrayRadiusPhys':    round(phys_r, 6),
            'wavelength':         self.wavelength,
        }