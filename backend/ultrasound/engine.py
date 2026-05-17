"""Ultrasound simulation module (standalone package)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Any, Dict, List, Tuple

import numpy as np


MM_PER_CM = 10.0
DEFAULT_SOUND_SPEED = 1540.0  # m/s


@dataclass(frozen=True)
class TissueRegion:
    id: str
    name: str
    cx: float
    cy: float
    rx: float
    ry: float
    angle_deg: float
    echogenicity: float
    sound_speed: float
    impedance: float
    attenuation_db_cm_mhz: float
    color: str


def _base_regions() -> List[TissueRegion]:
    """Modified Shepp-Logan phantom with ten ellipses."""
    return [
        TissueRegion(
            id="body",
            name="Outer Body",
            cx=0.0,
            cy=0.0,
            rx=0.69,
            ry=0.92,
            angle_deg=0.0,
            echogenicity=0.24,
            sound_speed=1540.0,
            impedance=1.63e6,
            attenuation_db_cm_mhz=0.55,
            color="#1d3f57",
        ),
        TissueRegion(
            id="inner_shell",
            name="Inner Shell",
            cx=0.0,
            cy=-0.0184,
            rx=0.6624,
            ry=0.874,
            angle_deg=0.0,
            echogenicity=0.12,
            sound_speed=1525.0,
            impedance=1.56e6,
            attenuation_db_cm_mhz=0.42,
            color="#2f6788",
        ),
        TissueRegion(
            id="dense_right",
            name="Dense Lobe R",
            cx=0.22,
            cy=0.0,
            rx=0.11,
            ry=0.31,
            angle_deg=-18.0,
            echogenicity=0.72,
            sound_speed=1615.0,
            impedance=1.88e6,
            attenuation_db_cm_mhz=0.95,
            color="#58a9c8",
        ),
        TissueRegion(
            id="dense_left",
            name="Dense Lobe L",
            cx=-0.22,
            cy=0.0,
            rx=0.16,
            ry=0.41,
            angle_deg=18.0,
            echogenicity=0.66,
            sound_speed=1605.0,
            impedance=1.82e6,
            attenuation_db_cm_mhz=0.82,
            color="#4a98be",
        ),
        TissueRegion(
            id="upper_cap",
            name="Upper Cap",
            cx=0.0,
            cy=0.35,
            rx=0.21,
            ry=0.25,
            angle_deg=0.0,
            echogenicity=0.36,
            sound_speed=1565.0,
            impedance=1.69e6,
            attenuation_db_cm_mhz=0.62,
            color="#17334a",
        ),
        TissueRegion(
            id="center_nodule_top",
            name="Center Nodule Top",
            cx=0.0,
            cy=0.10,
            rx=0.046,
            ry=0.046,
            angle_deg=0.0,
            echogenicity=0.88,
            sound_speed=1640.0,
            impedance=1.98e6,
            attenuation_db_cm_mhz=1.15,
            color="#2e7ea5",
        ),
        TissueRegion(
            id="center_nodule_bottom",
            name="Center Nodule Bottom",
            cx=0.0,
            cy=-0.10,
            rx=0.046,
            ry=0.046,
            angle_deg=0.0,
            echogenicity=0.78,
            sound_speed=1625.0,
            impedance=1.97e6,
            attenuation_db_cm_mhz=1.05,
            color="#7ab8cf",
        ),
        TissueRegion(
            id="lower_left_streak",
            name="Lower Left Streak",
            cx=-0.08,
            cy=-0.605,
            rx=0.046,
            ry=0.023,
            angle_deg=0.0,
            echogenicity=0.64,
            sound_speed=1600.0,
            impedance=1.80e6,
            attenuation_db_cm_mhz=0.92,
            color="#6eaec7",
        ),
        TissueRegion(
            id="lower_center_dot",
            name="Lower Center Dot",
            cx=0.0,
            cy=-0.606,
            rx=0.023,
            ry=0.023,
            angle_deg=0.0,
            echogenicity=0.82,
            sound_speed=1620.0,
            impedance=1.91e6,
            attenuation_db_cm_mhz=1.08,
            color="#8cc8dc",
        ),
        TissueRegion(
            id="lower_right_streak",
            name="Lower Right Streak",
            cx=0.06,
            cy=-0.605,
            rx=0.023,
            ry=0.046,
            angle_deg=0.0,
            echogenicity=0.70,
            sound_speed=1608.0,
            impedance=1.85e6,
            attenuation_db_cm_mhz=0.96,
            color="#79bad3",
        ),
    ]


@lru_cache(maxsize=1)
def _cached_base_regions() -> Tuple[TissueRegion, ...]:
    return tuple(_base_regions())


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _to_rad(angle_deg: float) -> float:
    return np.deg2rad(angle_deg)


def _region_geometry_arrays(regions: List[TissueRegion]) -> Dict[str, np.ndarray]:
    return {
        "cx": np.asarray([region.cx for region in regions], dtype=float)[:, None],
        "cy": np.asarray([region.cy for region in regions], dtype=float)[:, None],
        "rx": np.asarray([region.rx for region in regions], dtype=float)[:, None],
        "ry": np.asarray([region.ry for region in regions], dtype=float)[:, None],
        "cos": np.cos(np.deg2rad([region.angle_deg for region in regions])).astype(float)[:, None],
        "sin": np.sin(np.deg2rad([region.angle_deg for region in regions])).astype(float)[:, None],
    }


def _point_in_region(x: np.ndarray, y: np.ndarray, regions: List[TissueRegion]) -> np.ndarray:
    x_arr = np.atleast_1d(np.asarray(x, dtype=float))[None, :]
    y_arr = np.atleast_1d(np.asarray(y, dtype=float))[None, :]
    geometry = _region_geometry_arrays(regions)

    dx = x_arr - geometry["cx"]
    dy = y_arr - geometry["cy"]

    xr = geometry["cos"] * dx + geometry["sin"] * dy
    yr = -geometry["sin"] * dx + geometry["cos"] * dy

    valid = (geometry["rx"] > 0.0) & (geometry["ry"] > 0.0)
    inside = (xr * xr) / (geometry["rx"] * geometry["rx"]) + (yr * yr) / (geometry["ry"] * geometry["ry"]) <= 1.0
    return valid & inside


def _resolve_region(x: np.ndarray, y: np.ndarray, regions: List[TissueRegion]) -> np.ndarray:
    mask = _point_in_region(x, y, regions)
    resolved = np.full(mask.shape[1], -1, dtype=int)
    if not len(regions):
        return resolved

    matched = np.any(mask, axis=0)
    if np.any(matched):
        reversed_match = np.argmax(mask[::-1, matched], axis=0)
        resolved[matched] = len(regions) - 1 - reversed_match
    return resolved


@lru_cache(maxsize=256)
def _cached_region_indices(
    probe_angle_deg: float,
    steering_angle_deg: float,
    num_samples: int,
    max_depth_mm: float,
) -> Tuple[int, ...]:
    regions = list(_cached_base_regions())
    body = next(region for region in regions if region.id == "body")

    probe_x, probe_y = _ellipse_surface_point(probe_angle_deg, body)
    normal_x, normal_y = _inward_normal_on_ellipse((probe_x, probe_y), body)
    beam_x, beam_y = _rotate_vector(normal_x, normal_y, steering_angle_deg)

    mm_to_norm = 1.85 / max_depth_mm
    depth_mm = np.linspace(0.0, max_depth_mm, num_samples)
    x_line = probe_x + beam_x * depth_mm * mm_to_norm
    y_line = probe_y + beam_y * depth_mm * mm_to_norm
    return tuple(int(idx) for idx in _resolve_region(x_line, y_line, regions))


def _serialize_region(region: TissueRegion) -> Dict[str, Any]:
    return {
        "id": region.id,
        "name": region.name,
        "cx": region.cx,
        "cy": region.cy,
        "rx": region.rx,
        "ry": region.ry,
        "angle_deg": region.angle_deg,
        "echogenicity": region.echogenicity,
        "sound_speed": region.sound_speed,
        "impedance": region.impedance,
        "attenuation_db_cm_mhz": region.attenuation_db_cm_mhz,
        "color": region.color,
    }


def _apply_overrides(
    regions: List[TissueRegion],
    overrides: Dict[str, Dict[str, Any]],
) -> List[TissueRegion]:
    if not overrides:
        return regions

    editable_keys = {
        "echogenicity",
        "sound_speed",
        "impedance",
        "attenuation_db_cm_mhz",
    }

    output: List[TissueRegion] = []
    for region in regions:
        patch = overrides.get(region.id, {})
        if not patch:
            output.append(region)
            continue

        safe_patch: Dict[str, Any] = {}
        for key in editable_keys:
            if key in patch:
                safe_patch[key] = float(patch[key])

        if "echogenicity" in safe_patch:
            safe_patch["echogenicity"] = _clamp(safe_patch["echogenicity"], 0.01, 1.0)
        if "sound_speed" in safe_patch:
            safe_patch["sound_speed"] = _clamp(safe_patch["sound_speed"], 1300.0, 2000.0)
        if "impedance" in safe_patch:
            safe_patch["impedance"] = _clamp(safe_patch["impedance"], 1.2e6, 100.0e6)
        if "attenuation_db_cm_mhz" in safe_patch:
            safe_patch["attenuation_db_cm_mhz"] = _clamp(
                safe_patch["attenuation_db_cm_mhz"], 0.01, 2.5
            )

        output.append(replace(region, **safe_patch))

    return output


def _ellipse_surface_point(angle_deg: float, region: TissueRegion) -> Tuple[float, float]:
    t = _to_rad(angle_deg)
    ct = np.cos(t)
    st = np.sin(t)

    x_local = region.rx * ct
    y_local = region.ry * st

    theta = _to_rad(region.angle_deg)
    c = np.cos(theta)
    s = np.sin(theta)

    x_world = region.cx + c * x_local - s * y_local
    y_world = region.cy + s * x_local + c * y_local
    return (x_world, y_world)


def _inward_normal_on_ellipse(point: Tuple[float, float], region: TissueRegion) -> Tuple[float, float]:
    px, py = point
    theta = _to_rad(region.angle_deg)
    c = np.cos(theta)
    s = np.sin(theta)

    dx = px - region.cx
    dy = py - region.cy
    xr = c * dx + s * dy
    yr = -s * dx + c * dy

    nx_local = xr / (region.rx * region.rx)
    ny_local = yr / (region.ry * region.ry)

    nx_world = c * nx_local - s * ny_local
    ny_world = s * nx_local + c * ny_local

    norm = np.sqrt(nx_world * nx_world + ny_world * ny_world) + 1e-12
    return (-nx_world / norm, -ny_world / norm)


def _rotate_vector(vx: float, vy: float, angle_deg: float) -> Tuple[float, float]:
    a = _to_rad(angle_deg)
    c = np.cos(a)
    s = np.sin(a)
    rx = c * vx - s * vy
    ry = s * vx + c * vy
    n = np.sqrt(rx * rx + ry * ry) + 1e-12
    return (rx / n, ry / n)


def _window_array(name: str, n: int) -> np.ndarray:
    key = (name or "").lower()
    if key == "hanning":
        return np.hanning(n)
    if key == "hamming":
        return np.hamming(n)
    if key == "blackman":
        return np.blackman(n)
    return np.ones(n)


def _pulse_kernel(cycles: int, window_type: str) -> np.ndarray:
    length = 41
    t = np.linspace(-1.0, 1.0, length)
    carrier = np.cos(2.0 * np.pi * max(1, cycles) * t)
    envelope = np.exp(-3.2 * t * t)
    window = _window_array(window_type, length)
    pulse = carrier * envelope * window

    denom = np.max(np.abs(pulse))
    if denom > 0:
        pulse = pulse / denom
    return pulse


def _safe_region_properties(region: TissueRegion | None) -> Tuple[float, float, float, str]:
    if region is None:
        return (1.50e6, 0.15, DEFAULT_SOUND_SPEED, "outside")

    return (
        float(region.impedance),
        float(region.attenuation_db_cm_mhz),
        float(region.sound_speed),
        region.id,
    )


def _top_peaks(values: np.ndarray, depth_mm: np.ndarray, limit: int = 5) -> List[Dict[str, float]]:
    peaks: List[Tuple[float, int]] = []
    for i in range(2, len(values) - 2):
        center = values[i]
        if center <= values[i - 1] or center <= values[i + 1]:
            continue
        if center < 0.2:
            continue
        peaks.append((float(center), i))

    peaks.sort(key=lambda x: x[0], reverse=True)
    out = []
    for mag, idx in peaks[:limit]:
        out.append(
            {
                "depth_mm": float(depth_mm[idx]),
                "magnitude": float(mag),
            }
        )
    return out


def _short_region_label(region_id: str) -> str:
    if region_id == "outside":
        return "Outside"
    return region_id.replace("_", " ").title()


def _boundary_aligned_peaks(
    values: np.ndarray,
    depth_mm: np.ndarray,
    boundary_events: List[Dict[str, Any]],
    search_window_mm: float = 3.2,
) -> List[Dict[str, Any]]:
    if len(values) == 0 or len(depth_mm) == 0 or not boundary_events:
        return []

    step_mm = max(float(depth_mm[1] - depth_mm[0]), 1e-6) if len(depth_mm) > 1 else 1.0
    half_window = max(1, int(search_window_mm / step_mm))

    aligned: List[Dict[str, Any]] = []
    for event in boundary_events:
        boundary_depth = float(event["depth_mm"])
        center = int(np.searchsorted(depth_mm, boundary_depth))
        start = max(0, center - half_window)
        end = min(len(values), center + half_window + 1)
        if end <= start:
            continue

        local = values[start:end]
        peak_idx = start + int(np.argmax(local))
        peak_mag = float(values[peak_idx])
        if peak_mag < 0.08:
            continue

        aligned.append(
            {
                "depth_mm": float(depth_mm[peak_idx]),
                "magnitude": peak_mag,
                "boundary_depth_mm": boundary_depth,
                "from_region": event["from_region"],
                "to_region": event["to_region"],
                "from_label": _short_region_label(str(event["from_region"])),
                "to_label": _short_region_label(str(event["to_region"])),
                "reflection_coeff": float(event["reflection_coeff"]),
            }
        )

    aligned.sort(key=lambda item: item["reflection_coeff"], reverse=True)
    return aligned[:8]


def get_phantom_metadata() -> Dict[str, Any]:
    base = list(_cached_base_regions())
    return {
        "phantom": {
            "coordinate_system": "normalized_xy",
            "model": "modified_shepp_logan_10_ellipse",
            "x_range": [-1.0, 1.0],
            "y_range": [-1.0, 1.0],
            "surface_region_id": "body",
            "regions": [_serialize_region(region) for region in base],
        },
        "defaults": {
            "frequency_mhz": 5.0,
            "snr": 220.0,
            "window_type": "hanning",
            "steering_angle_deg": 0.0,
            "probe_angle_deg": 270.0,
            "pulse_amplitude": 1.0,
            "pulse_cycles": 2,
            "max_depth_mm": 160.0,
            "num_samples": 640,
        },
    }


class UltrasoundSimulator:
    def __init__(self, params: Dict[str, Any]):
        self.params = params
        self.base_regions = list(_cached_base_regions())
        self.base_regions_tuple = _cached_base_regions()

        raw_overrides = params.get("tissue_overrides")
        overrides: Dict[str, Dict[str, Any]] = {}
        if isinstance(raw_overrides, dict):
            for key, value in raw_overrides.items():
                if isinstance(key, str) and isinstance(value, dict):
                    overrides[key] = value

        self.regions = _apply_overrides(self.base_regions, overrides)
        self.by_id = {region.id: region for region in self.regions}
        self.body = self.by_id["body"]
        self.has_overrides = tuple(self.regions) != self.base_regions_tuple

        self.frequency_mhz = _clamp(float(params.get("frequency_mhz", 5.0)), 2.0, 15.0)
        self.snr = _clamp(float(params.get("snr", 220.0)), 0.0, 1000.0)
        self.steering_angle_deg = _clamp(float(params.get("steering_angle_deg", 0.0)), -75.0, 75.0)
        self.probe_angle_deg = float(params.get("probe_angle_deg", 270.0)) % 360.0
        self.pulse_amplitude = _clamp(float(params.get("pulse_amplitude", 1.0)), 0.1, 2.0)
        self.pulse_cycles = int(_clamp(float(params.get("pulse_cycles", 2)), 1.0, 8.0))
        self.max_depth_mm = _clamp(float(params.get("max_depth_mm", 160.0)), 40.0, 220.0)
        self.num_samples = int(_clamp(float(params.get("num_samples", 640.0)), 256.0, 2048.0))
        self.window_type = str(params.get("window_type", "hanning"))

        self.sector_width_deg = _clamp(float(params.get("sector_width_deg", 60.0)), 20.0, 120.0)
        self.num_angles = int(_clamp(float(params.get("num_angles", 32.0)), 8.0, 96.0))
        self.dynamic_range_db = _clamp(float(params.get("dynamic_range_db", 45.0)), 20.0, 80.0)

        self.gate_depth_mm = _clamp(float(params.get("gate_depth_mm", 80.0)), 5.0, self.max_depth_mm)
        self.gate_width_mm = _clamp(float(params.get("gate_width_mm", 12.0)), 2.0, 40.0)
        self.vessel_velocity_mps = _clamp(float(params.get("vessel_velocity_mps", 0.55)), -2.0, 2.0)
        self.velocity_scale_mps = _clamp(float(params.get("velocity_scale_mps", 1.5)), 0.2, 3.0)
        self.wall_motion_filter = bool(params.get("wall_motion_filter", False))

        self.probe_x, self.probe_y = _ellipse_surface_point(self.probe_angle_deg, self.body)
        self.normal_x, self.normal_y = _inward_normal_on_ellipse((self.probe_x, self.probe_y), self.body)
        self.depth_mm = np.linspace(0.0, self.max_depth_mm, self.num_samples)
        self.depth_cm = self.depth_mm / MM_PER_CM
        self.pulse = _pulse_kernel(self.pulse_cycles, self.window_type)
        self.half_pulse = len(self.pulse) // 2
        self.mm_to_norm = 1.85 / self.max_depth_mm

        contact_region_index = int(
            _resolve_region(np.array([self.probe_x]), np.array([self.probe_y]), self.regions)[0]
        )
        self.contact_name = (
            self.regions[contact_region_index].name if contact_region_index >= 0 else "Outside"
        )

        self.region_id_lookup = np.asarray([region.id for region in self.regions], dtype=object)
        self.impedance_lookup = np.asarray([region.impedance for region in self.regions], dtype=float)
        self.attenuation_lookup = np.asarray(
            [region.attenuation_db_cm_mhz for region in self.regions], dtype=float
        )
        self.speed_lookup = np.asarray([region.sound_speed for region in self.regions], dtype=float)
        self.echogenicity_lookup = np.asarray([region.echogenicity for region in self.regions], dtype=float)

    def _scanline_geometry(
        self,
        steering_angle_deg: float,
    ) -> Tuple[float, float, np.ndarray, np.ndarray]:
        beam_x, beam_y = _rotate_vector(self.normal_x, self.normal_y, steering_angle_deg)
        x_line = self.probe_x + beam_x * self.depth_mm * self.mm_to_norm
        y_line = self.probe_y + beam_y * self.depth_mm * self.mm_to_norm
        return beam_x, beam_y, x_line, y_line

    def _region_indices_for_line(
        self,
        steering_angle_deg: float,
        x_line: np.ndarray,
        y_line: np.ndarray,
    ) -> np.ndarray:
        if not self.has_overrides:
            return np.asarray(
                _cached_region_indices(
                    round(self.probe_angle_deg, 8),
                    round(steering_angle_deg, 8),
                    self.num_samples,
                    round(self.max_depth_mm, 8),
                ),
                dtype=int,
            )
        return _resolve_region(x_line, y_line, self.regions)

    def run_a_mode(self, steering_angle_deg: float = None) -> Dict[str, Any]:
        steering = self.steering_angle_deg if steering_angle_deg is None else steering_angle_deg
        beam_x, beam_y, x_line, y_line = self._scanline_geometry(steering)

        region_indices = self._region_indices_for_line(steering, x_line, y_line)
        valid_regions = region_indices >= 0
        region_lookup = np.clip(region_indices, 0, max(len(self.regions) - 1, 0))

        region_ids = np.full(self.num_samples, "outside", dtype=object)
        impedances = np.full(self.num_samples, 1.50e6, dtype=float)
        attenuation_db = np.full(self.num_samples, 0.15, dtype=float)
        speeds = np.full(self.num_samples, DEFAULT_SOUND_SPEED, dtype=float)
        echogenicity = np.full(self.num_samples, 0.03, dtype=float)

        if np.any(valid_regions):
            resolved_lookup = region_lookup[valid_regions]
            region_ids[valid_regions] = self.region_id_lookup[resolved_lookup]
            impedances[valid_regions] = self.impedance_lookup[resolved_lookup]
            attenuation_db[valid_regions] = self.attenuation_lookup[resolved_lookup]
            speeds[valid_regions] = self.speed_lookup[resolved_lookup]
            echogenicity[valid_regions] = self.echogenicity_lookup[resolved_lookup]

        rf = np.zeros(self.num_samples)
        boundary_events: List[Dict[str, Any]] = []

        boundary_indices = np.flatnonzero(region_ids[1:] != region_ids[:-1]) + 1
        for i in boundary_indices:
            z1 = impedances[i - 1]
            z2 = impedances[i]
            reflection = ((z2 - z1) / (z2 + z1 + 1e-12)) ** 2

            boundary_events.append(
                {
                    "depth_mm": float(self.depth_mm[i]),
                    "from_region": region_ids[i - 1],
                    "to_region": region_ids[i],
                    "reflection_coeff": float(reflection),
                }
            )

            alpha_avg = 0.5 * (attenuation_db[i - 1] + attenuation_db[i])
            linear_decay = np.exp(
                -(alpha_avg * self.frequency_mhz * self.depth_cm[i]) * np.log(10.0) / 20.0
            )
            amp = np.sqrt(max(reflection, 0.0)) * linear_decay * self.pulse_amplitude

            start = i - self.half_pulse
            end = start + len(self.pulse)
            clip_start = max(0, start)
            clip_end = min(self.num_samples, end)

            kernel_start = clip_start - start
            kernel_end = kernel_start + (clip_end - clip_start)
            rf[clip_start:clip_end] += amp * self.pulse[kernel_start:kernel_end]

        seed = int(
            (self.probe_angle_deg * 11.0 + steering * 17.0 + self.frequency_mhz * 23.0) * 1000
        ) & 0xFFFFFFFFFFFFFFFF
        rng = np.random.default_rng(seed)
        scatter = rng.normal(0.0, 1.0, self.num_samples)
        scatter = np.convolve(scatter, np.array([0.25, 0.5, 0.25]), mode="same")

        local_decay = np.exp(
            -(attenuation_db * self.frequency_mhz * self.depth_cm) * np.log(10.0) / 20.0
        )
        rf += (0.045 * self.pulse_amplitude) * scatter * echogenicity * local_decay

        if self.snr < 1000.0:
            signal_power = float(np.mean(rf * rf)) + 1e-12
            snr_linear = max(self.snr, 1e-3)
            noise_sigma = np.sqrt(signal_power / snr_linear)
            rf += rng.normal(0.0, noise_sigma, self.num_samples)

        envelope = np.abs(rf)
        envelope = np.convolve(envelope, np.ones(9) / 9.0, mode="same")

        env_max = float(np.max(envelope))
        if env_max > 0.0:
            envelope = envelope / env_max

        rf_abs_max = float(np.max(np.abs(rf)))
        rf_norm = rf / rf_abs_max if rf_abs_max > 0.0 else rf

        raw_peaks = _top_peaks(envelope, self.depth_mm)
        boundary_peaks = _boundary_aligned_peaks(envelope, self.depth_mm, boundary_events)
        peaks = boundary_peaks if boundary_peaks else raw_peaks

        c_ref = float(np.mean(speeds)) if len(speeds) > 0 else DEFAULT_SOUND_SPEED
        time_us = (2.0 * (self.depth_mm / 1000.0) / c_ref) * 1e6

        return {
            "mode": "A",
            "a_mode": {
                "depth_mm": self.depth_mm.tolist(),
                "time_us": time_us.tolist(),
                "amplitude": envelope.tolist(),
                "rf": rf_norm.tolist(),
                "peaks": peaks,
                "raw_peaks": raw_peaks,
                "boundary_peaks": boundary_peaks,
                "boundaries": boundary_events,
            },
            "probe": {
                "angle_deg": self.probe_angle_deg,
                "x": float(self.probe_x),
                "y": float(self.probe_y),
                "beam_dir": [float(beam_x), float(beam_y)],
                "steering_angle_deg": steering,
            },
            "phantom": {
                "surface_region_id": "body",
                "regions": [_serialize_region(region) for region in self.regions],
                "contact_region_name": self.contact_name,
            },
            "debug": {
                "frequency_mhz": self.frequency_mhz,
                "snr": self.snr,
                "window_type": self.window_type,
                "pulse_cycles": self.pulse_cycles,
                "pulse_amplitude": self.pulse_amplitude,
                "max_depth_mm": self.max_depth_mm,
                "num_samples": self.num_samples,
                "boundary_count": len(boundary_events),
                "mean_sound_speed_mps": float(np.mean(speeds)),
            },
        }

    def run_b_mode(self) -> Dict[str, Any]:
        lateral_deg = np.linspace(-0.5 * self.sector_width_deg, 0.5 * self.sector_width_deg, self.num_angles)
        steering_angles = [
            _clamp(self.steering_angle_deg + float(lateral), -75.0, 75.0) for lateral in lateral_deg
        ]

        max_workers = min(max(1, self.num_angles), 32)
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            line_results = list(executor.map(self.run_a_mode, steering_angles))

        envelopes = [
            np.asarray(line_result["a_mode"]["amplitude"], dtype=float) for line_result in line_results
        ]
        boundary_counts = [
            int(line_result["debug"]["boundary_count"]) for line_result in line_results
        ]
        center_result = line_results[self.num_angles // 2] if line_results else None

        if center_result is None:
            center_result = self.run_a_mode()

        depth_mm = np.asarray(center_result["a_mode"]["depth_mm"], dtype=float)
        intensity_linear = np.stack(envelopes, axis=1)

        intensity_db = 20.0 * np.log10(np.clip(intensity_linear, 1e-6, 1.0))
        intensity = np.clip(
            (intensity_db + self.dynamic_range_db) / self.dynamic_range_db, 0.0, 1.0
        )

        return {
            "mode": "B",
            "b_mode": {
                "depth_mm": depth_mm.tolist(),
                "lateral_deg": lateral_deg.tolist(),
                "intensity": intensity.tolist(),
                "metadata": {
                    "num_depths": int(len(depth_mm)),
                    "num_angles": self.num_angles,
                    "sector_width_deg": float(self.sector_width_deg),
                    "dynamic_range_db": float(self.dynamic_range_db),
                },
            },
            "probe": center_result["probe"],
            "phantom": center_result["phantom"],
            "debug": {
                "frequency_mhz": center_result["debug"]["frequency_mhz"],
                "snr": center_result["debug"]["snr"],
                "window_type": center_result["debug"]["window_type"],
                "pulse_cycles": center_result["debug"]["pulse_cycles"],
                "pulse_amplitude": center_result["debug"]["pulse_amplitude"],
                "max_depth_mm": center_result["debug"]["max_depth_mm"],
                "num_samples": center_result["debug"]["num_samples"],
                "mean_sound_speed_mps": center_result["debug"]["mean_sound_speed_mps"],
                "mean_boundary_count": float(np.mean(boundary_counts)) if boundary_counts else 0.0,
                "sector_width_deg": float(self.sector_width_deg),
                "num_angles": int(self.num_angles),
            },
        }

    def run_doppler(self) -> Dict[str, Any]:
        b_result = self.run_b_mode()
        b_mode = b_result["b_mode"]

        depth_mm = np.asarray(b_mode["depth_mm"], dtype=float)
        lateral_deg = np.asarray(b_mode["lateral_deg"], dtype=float)
        b_intensity = np.asarray(b_mode["intensity"], dtype=float)

        frequency_hz = self.frequency_mhz * 1e6
        mean_c = float(b_result["debug"].get("mean_sound_speed_mps", DEFAULT_SOUND_SPEED))

        depth_sigma = max(0.5 * self.gate_width_mm, 1e-3)
        gate_profile = np.exp(-0.5 * ((depth_mm - self.gate_depth_mm) / depth_sigma) ** 2)
        gate_profile = gate_profile / (np.max(gate_profile) + 1e-12)

        beam_angles_rad = np.deg2rad(self.steering_angle_deg + lateral_deg)

        cos_theta = np.sin(beam_angles_rad)
        lateral_velocity = self.vessel_velocity_mps * cos_theta
        freq_shift_hz = (2.0 * frequency_hz * lateral_velocity) / (mean_c + 1e-12)

        velocity_map = np.outer(gate_profile, lateral_velocity)
        freq_map = np.outer(gate_profile, freq_shift_hz)

        confidence = gate_profile[:, None] * np.sqrt(np.clip(b_intensity, 0.0, 1.0))
        if self.wall_motion_filter:
            confidence = np.clip(confidence - 0.15, 0.0, 1.0)

        velocity_display = np.clip(velocity_map / self.velocity_scale_mps, -1.0, 1.0)

        return {
            "mode": "D",
            "d_mode": {
                "depth_mm": depth_mm.tolist(),
                "lateral_deg": lateral_deg.tolist(),
                "b_intensity": b_intensity.tolist(),
                "color_velocity": velocity_display.tolist(),
                "velocity_mps": velocity_map.tolist(),
                "frequency_shift_hz": freq_map.tolist(),
                "confidence": np.clip(confidence, 0.0, 1.0).tolist(),
                "metadata": {
                    "gate_depth_mm": float(self.gate_depth_mm),
                    "gate_width_mm": float(self.gate_width_mm),
                    "vessel_velocity_mps": float(self.vessel_velocity_mps),
                    "velocity_scale_mps": float(self.velocity_scale_mps),
                    "wall_motion_filter": self.wall_motion_filter,
                    "max_velocity_mps": float(np.max(np.abs(velocity_map))),
                    "max_freq_shift_hz": float(np.max(np.abs(freq_map))),
                },
            },
            "probe": b_result["probe"],
            "phantom": b_result["phantom"],
            "debug": {
                "frequency_mhz": b_result["debug"]["frequency_mhz"],
                "snr": b_result["debug"]["snr"],
                "window_type": b_result["debug"]["window_type"],
                "pulse_cycles": b_result["debug"]["pulse_cycles"],
                "pulse_amplitude": b_result["debug"]["pulse_amplitude"],
                "max_depth_mm": b_result["debug"]["max_depth_mm"],
                "num_samples": b_result["debug"]["num_samples"],
                "mean_sound_speed_mps": mean_c,
                "sector_width_deg": b_result["debug"]["sector_width_deg"],
                "num_angles": b_result["debug"]["num_angles"],
                "mean_boundary_count": b_result["debug"]["mean_boundary_count"],
                "gate_depth_mm": float(self.gate_depth_mm),
                "gate_width_mm": float(self.gate_width_mm),
            },
        }


def simulate_ultrasound_a_mode(params: Dict[str, Any]) -> Dict[str, Any]:
    return UltrasoundSimulator(params).run_a_mode()


def simulate_ultrasound_b_mode(params: Dict[str, Any]) -> Dict[str, Any]:
    return UltrasoundSimulator(params).run_b_mode()


def simulate_ultrasound_doppler(params: Dict[str, Any]) -> Dict[str, Any]:
    return UltrasoundSimulator(params).run_doppler()
