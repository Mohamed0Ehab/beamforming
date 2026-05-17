"""
views.py  —  Simulator REST API Endpoints (OOP refactor)
All views are thin: validate → build SimulationState → delegate → respond.
Mirrors the structure of the FT mixer's views.py.

POST /api/simulate/             → Full simulation (heatmap + beam profile + debug)
GET  /api/presets/              → Available preset configurations
GET  /api/ultrasound/phantom/   → Ultrasound phantom metadata
POST /api/ultrasound/simulate/  → Ultrasound A / B / Doppler simulation
"""

import hashlib
import time

import numpy as np
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .signal_engine import (
    SimulationState,
    run_full_simulation,
)
from .noise_module import NoiseGenerator
from .ultrasound_engine import (
    get_phantom_metadata,
    simulate_ultrasound_a_mode,
    simulate_ultrasound_b_mode,
    simulate_ultrasound_doppler,
)


# ───────────────────────────────────────────────────────────
#  PRESETS  (data-only)
# ───────────────────────────────────────────────────────────

PRESETS = [
    {
        "id": "broadside",
        "name": "Broadside Beam (0°)",
        "description": "Classic broadside beam, maximum radiation perpendicular to array",
        "icon": "📡",
        "params": {
            "frequency": 3e9,
            "spacing": 0.05,
            "num_elements": 8,
            "steering_angle": 0,
            "focal_depth": 0,
            "amplitude": 1.0,
            "snr": 1000,
            "window_type": "hanning",
            "grid_size": 128,
        },
    },
    {
        "id": "steered_45",
        "name": "Steered Beam (45°)",
        "description": "Beam steered 45 degrees off broadside",
        "icon": "↗️",
        "params": {
            "frequency": 3e9,
            "spacing": 0.05,
            "num_elements": 8,
            "steering_angle": 45,
            "focal_depth": 0,
            "amplitude": 1.0,
            "snr": 1000,
            "window_type": "hanning",
            "grid_size": 128,
        },
    },
    {
        "id": "narrow_beam",
        "name": "Narrow Beam (High-N)",
        "description": "High element count creates very narrow, focused beam",
        "icon": "🎯",
        "params": {
            "frequency": 3e9,
            "spacing": 0.05,
            "num_elements": 32,
            "steering_angle": 0,
            "focal_depth": 0,
            "amplitude": 1.0,
            "snr": 1000,
            "window_type": "hanning",
            "grid_size": 128,
        },
    },
    {
        "id": "noisy_env",
        "name": "Noisy Environment",
        "description": "Low SNR simulates real-world interference and noise",
        "icon": "📶",
        "params": {
            "frequency": 3e9,
            "spacing": 0.05,
            "num_elements": 8,
            "steering_angle": 0,
            "focal_depth": 0,
            "amplitude": 1.0,
            "snr": 3,
            "window_type": "rectangular",
            "grid_size": 128,
        },
    },
]


# ───────────────────────────────────────────────────────────
#  HELPERS
# ───────────────────────────────────────────────────────────

def _parse_bool(value, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"1", "true", "yes", "on"}:
            return True
        if lowered in {"0", "false", "no", "off"}:
            return False
    return default


def _clamp_params(params: dict) -> dict:
    """Enforce safe ranges on all numeric parameters."""
    params["num_elements"]   = max(1, params["num_elements"])
    params["grid_size"]      = max(32, params["grid_size"])
    params["snr"]            = max(0.0, params["snr"])
    params["amplitude"]      = max(0.0, params["amplitude"])
    params["frequency"]      = max(1.0, params["frequency"])
    params["spacing"]        = max(0.001, params["spacing"])
    return params


def _build_noise_seed(params: dict) -> int:
    """
    Derive a deterministic noise seed from beam parameters only.
    Excluding grid_size keeps the beam profile unchanged when
    the user only changes heatmap resolution.
    """
    seed_payload = {
        "frequency":      params["frequency"],
        "spacing":        params["spacing"],
        "num_elements":   params["num_elements"],
        "steering_angle": params["steering_angle"],
        "focal_depth":    params["focal_depth"],
        "amplitude":      params["amplitude"],
        "snr":            params["snr"],
        "window_type":    params["window_type"],
    }
    digest = hashlib.sha256(repr(seed_payload).encode()).digest()
    return int.from_bytes(digest[:4], byteorder="big", signed=False)


# ───────────────────────────────────────────────────────────
#  BEAMFORMING ENDPOINTS
# ───────────────────────────────────────────────────────────

@api_view(["POST"])
def simulate(request):
    """
    Main simulation endpoint.

    Accepts all beamforming parameters and returns:
      • 2-D heatmap (interference pattern)
      • Polar beam profile (linear + dB)
      • Debug information (wavelength, phase shifts, element positions)
    """
    t_start = time.time()
    data = request.data

    # ── validate & extract ──────────────────────────────────
    try:
        params = {
            "frequency":      float(data.get("frequency",      3e9)),
            "spacing":        float(data.get("spacing",        0.05)),
            "num_elements":   int(data.get("num_elements",   8)),
            "steering_angle": float(data.get("steering_angle", 0)),
            "focal_depth":    float(data.get("focal_depth",    0)),
            "amplitude":      float(data.get("amplitude",      1.0)),
            "snr":            float(data.get("snr",            1000)),
            "window_type":    str(data.get("window_type",    "normal")),
            "grid_size":      int(data.get("grid_size",      128)),
        }
    except (ValueError, TypeError) as exc:
        return Response(
            {"error": f"Invalid parameters: {exc}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    params = _clamp_params(params)

    # ── build noise generator once ──────────────────────────
    snr = params["snr"]
    noise_gen = NoiseGenerator(snr, seed=_build_noise_seed(params)) if snr < 1000 else None

    # ── delegate to pipeline ────────────────────────────────
    elapsed_ms = (time.time() - t_start) * 1000
    result = run_full_simulation(
        params,
        noise_generator=noise_gen,
        computation_time_ms=elapsed_ms,
    )

    result["params"] = params
    return Response(result)


@api_view(["GET"])
def get_presets(request):
    """Return all available preset scenarios."""
    return Response({"presets": PRESETS})


# ───────────────────────────────────────────────────────────
#  ULTRASOUND ENDPOINTS  (unchanged logic, cleaned up style)
# ───────────────────────────────────────────────────────────

@api_view(["GET"])
def ultrasound_phantom(request):
    """Return Shepp-Logan-inspired phantom metadata for the ultrasound UI."""
    return Response(get_phantom_metadata())


@api_view(["POST"])
def ultrasound_simulate(request):
    """Run ultrasound simulation for A-mode, B-mode, or Doppler mode."""
    t_start = time.time()
    data = request.data

    try:
        mode = str(data.get("mode", "A")).upper()
        tissue_overrides = data.get("tissue_overrides", {})
        if not isinstance(tissue_overrides, dict):
            tissue_overrides = {}

        params = {
            "frequency_mhz":       float(data.get("frequency_mhz",       5.0)),
            "snr":                 float(data.get("snr",                  220.0)),
            "window_type":         str(data.get("window_type",          "hanning")),
            "steering_angle_deg":  float(data.get("steering_angle_deg",  0.0)),
            "probe_angle_deg":     float(data.get("probe_angle_deg",     270.0)),
            "pulse_amplitude":     float(data.get("pulse_amplitude",     1.0)),
            "pulse_cycles":        int(data.get("pulse_cycles",        2)),
            "max_depth_mm":        float(data.get("max_depth_mm",        160.0)),
            "num_samples":         int(data.get("num_samples",         640)),
            "sector_width_deg":    float(data.get("sector_width_deg",    60.0)),
            "num_angles":          int(data.get("num_angles",          32)),
            "dynamic_range_db":    float(data.get("dynamic_range_db",    45.0)),
            "gate_depth_mm":       float(data.get("gate_depth_mm",       80.0)),
            "gate_width_mm":       float(data.get("gate_width_mm",       12.0)),
            "vessel_velocity_mps": float(data.get("vessel_velocity_mps", 0.55)),
            "velocity_scale_mps":  float(data.get("velocity_scale_mps",  1.5)),
            "wall_motion_filter":  _parse_bool(data.get("wall_motion_filter", False)),
            "tissue_overrides":    tissue_overrides,
        }
    except (ValueError, TypeError) as exc:
        return Response(
            {"error": f"Invalid ultrasound parameters: {exc}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    _ULTRASOUND_DISPATCH = {
        "A":       simulate_ultrasound_a_mode,
        "B":       simulate_ultrasound_b_mode,
        "D":       simulate_ultrasound_doppler,
        "DOPPLER": simulate_ultrasound_doppler,
    }

    handler = _ULTRASOUND_DISPATCH.get(mode)
    if handler is None:
        return Response(
            {"error": f"Unsupported ultrasound mode: {mode}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    result = handler(params)
    result["debug"]["computation_time_ms"] = round((time.time() - t_start) * 1000.0, 2)
    return Response(result)