"""
signal_engine.py  —  Beamforming Signal Engine (OOP refactor)
Mirrors the architecture of image_signal.py:
  SimulationRequest — typed, validated input     (≈ raw params dict, but typed)
  SimulationState   — lazy-cached container      (≈ ImageState)
  BaseSimOperation  — abstract base              (≈ BaseImageOperation)
  Specific processors                            (≈ BrightnessContrastProcessor, …)
  SimulationPipeline — unified façade            (≈ ImagePipeline)
  Module-level convenience functions             (backwards-compatible)
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Tuple
import numpy as np


# ═══════════════════════════════════════════════════════════
#  CONSTANTS
# ═══════════════════════════════════════════════════════════

SPEED_OF_LIGHT: float = 3e8  # m/s


# ═══════════════════════════════════════════════════════════
#  UTILITY CLASSES
# ═══════════════════════════════════════════════════════════

class GridCacheManager:
    """
    Caches per-element grid distances and amplitude-decay arrays
    for repeated runs that share the same physical geometry.
    Evicts the oldest entry when the cache is full (LRU-lite).
    """

    def __init__(self, max_size: int = 32) -> None:
        self.max_size = max_size
        self._cache: Dict[Tuple[Any, ...], Tuple[np.ndarray, np.ndarray]] = {}

    @staticmethod
    def _round(value: float) -> float:
        return round(float(value), 8)

    def get_grid_distances(
        self,
        num_elements: int,
        spacing: float,
        wavelength: float,
        grid_size: int,
        half_extent: float,
        positions_tuple: Tuple[Tuple[float, float], ...],
    ) -> Tuple[np.ndarray, np.ndarray]:
        """
        Returns (distances, decays) of shape (num_elements, H, W).
        Results are memoised by a key built from all geometry parameters.
        """
        rounded_positions = tuple(
            (self._round(ex), self._round(ey)) for ex, ey in positions_tuple
        )
        key = (
            int(num_elements),
            self._round(spacing),
            self._round(wavelength),
            int(grid_size),
            self._round(half_extent),
            rounded_positions,
        )

        if key in self._cache:
            return self._cache[key]

        x = np.linspace(-half_extent, half_extent, grid_size)
        y = np.linspace(0, half_extent * 1.5, grid_size)
        X, Y = np.meshgrid(x, y)

        distances_list: List[np.ndarray] = []
        decays_list:    List[np.ndarray] = []
        for ex, ey in positions_tuple:
            radius = np.sqrt((X - ex) ** 2 + (Y - ey) ** 2) + 1e-10
            decay  = 1.0 / np.sqrt(radius / wavelength + 1.0)
            distances_list.append(radius)
            decays_list.append(decay)

        result = (np.array(distances_list), np.array(decays_list))

        if len(self._cache) >= self.max_size:
            self._cache.pop(next(iter(self._cache)))

        self._cache[key] = result
        return result


GRID_CACHE = GridCacheManager()


class WaveEnvironment:
    """
    Wave properties derived purely from the operating frequency.
    Immutable after construction.
    """

    def __init__(self, frequency: float) -> None:
        self.frequency:  float = float(frequency)
        self.wavelength: float = SPEED_OF_LIGHT / self.frequency
        self.k:          float = 2.0 * np.pi / self.wavelength


class AntennaArray:
    """
    Physical layout and apodisation weights of the phased array.
    Positions are centred on the origin; weights follow the chosen window.
    """

    _WINDOW_BUILDERS: Dict[str, Any] = {
        "normal":   lambda n: np.ones(n),
        "none":     lambda n: np.ones(n),
        "hanning":  np.hanning,
        "hamming":  np.hamming,
        "blackman": np.blackman,
    }

    def __init__(self, num_elements: int, spacing: float, window_type: str) -> None:
        self.num_elements: int        = int(num_elements)
        self.spacing:      float      = float(spacing)
        self.window_type:  str        = window_type.strip().lower()
        self.positions:    np.ndarray = self._build_positions()
        self.weights:      np.ndarray = self._build_weights()

    def _build_positions(self) -> np.ndarray:
        total_width = (self.num_elements - 1) * self.spacing
        x_positions = np.linspace(-total_width / 2, total_width / 2, self.num_elements)
        return np.column_stack([x_positions, np.zeros(self.num_elements)])

    def _build_weights(self) -> np.ndarray:
        builder = self._WINDOW_BUILDERS.get(self.window_type, lambda n: np.ones(n))
        return builder(self.num_elements)

    def centered_indices(self) -> np.ndarray:
        """Returns element indices centred around zero: [-(N-1)/2 … (N-1)/2]."""
        return np.arange(self.num_elements) - (self.num_elements - 1) / 2.0

    @property
    def positions_tuple(self) -> Tuple[Tuple[float, float], ...]:
        """Cache-key-friendly representation of element positions."""
        return tuple((float(p[0]), float(p[1])) for p in self.positions)


# ═══════════════════════════════════════════════════════════
#  SIMULATION REQUEST  (typed, validated input object)
#  Used by SimulationPipeline to construct a SimulationState.
#  Mirrors how BeamformingSimulation accepted a SimulationRequest.
# ═══════════════════════════════════════════════════════════

class SimulationRequest:
    """
    Typed, validated input for one beamforming run.

    The pipeline constructs this from a raw params dict,
    applies all clamping/defaults here, then passes it into
    SimulationState — so neither the state nor the processors
    ever touch unvalidated data.
    """

    # Allowed window names — anything else falls back to "normal".
    _VALID_WINDOWS = {"normal", "none", "hanning", "hamming", "blackman"}

    def __init__(self, params: Dict[str, Any]) -> None:
        self.frequency:      float = float(params["frequency"])
        self.spacing:        float = float(params["spacing"])
        self.num_elements:   int   = int(params["num_elements"])
        self.steering_angle: float = float(params["steering_angle"])
        self.amplitude:      float = float(params["amplitude"])
        self.focal_depth:    float = float(params.get("focal_depth", 0))
        self.grid_size:      int   = int(params.get("grid_size", 128))

        raw_window = str(params.get("window_type", "normal")).strip().lower()
        self.window_type: str = raw_window if raw_window in self._VALID_WINDOWS else "normal"

        self._clamp()

    def _clamp(self) -> None:
        """Enforce safe numeric ranges — single source of truth for validation."""
        self.num_elements = max(1,     self.num_elements)
        self.grid_size    = max(32,    self.grid_size)
        self.amplitude    = max(0.0,   self.amplitude)
        self.frequency    = max(1.0,   self.frequency)
        self.spacing      = max(0.001, self.spacing)

    @classmethod
    def from_dict(cls, params: Dict[str, Any]) -> "SimulationRequest":
        """Named constructor — preferred over calling __init__ directly."""
        return cls(params)


# ═══════════════════════════════════════════════════════════
#  SIMULATION STATE  (lazy-cached container — mirrors ImageState)
# ═══════════════════════════════════════════════════════════

class SimulationState:
    """
    Lazily-cached container for one beamforming run.
    Accepts a validated SimulationRequest; nothing is computed
    until first property access, and every result is memoised.

    Mirrors the role of ImageState in image_signal.py.
    """

    def __init__(self, request: SimulationRequest) -> None:
        # ── store the validated request ─────────────────────
        self.request: SimulationRequest = request

        # ── lazy slots ──────────────────────────────────────
        self._environment:     Optional[WaveEnvironment] = None
        self._array:           Optional[AntennaArray]    = None
        self._half_extent:     Optional[float]           = None
        self._grid:            Optional[Tuple]           = None
        self._distances:       Optional[np.ndarray]      = None
        self._decays:          Optional[np.ndarray]      = None
        self._steering_phases: Optional[np.ndarray]      = None
        self._heatmap:         Optional[np.ndarray]      = None
        self._beam_profile:    Optional[Dict[str, Any]]  = None

    # ── convenience accessors that mirror request fields ────
    # (keeps processor code readable: state.frequency not state.request.frequency)

    @property
    def frequency(self)      -> float: return self.request.frequency
    @property
    def spacing(self)        -> float: return self.request.spacing
    @property
    def num_elements(self)   -> int:   return self.request.num_elements
    @property
    def steering_angle(self) -> float: return self.request.steering_angle
    @property
    def amplitude(self)      -> float: return self.request.amplitude
    @property
    def focal_depth(self)    -> float: return self.request.focal_depth
    @property
    def window_type(self)    -> str:   return self.request.window_type
    @property
    def grid_size(self)      -> int:   return self.request.grid_size

    # ── core lazy properties ────────────────────────────────

    @property
    def environment(self) -> WaveEnvironment:
        if self._environment is None:
            self._environment = WaveEnvironment(self.frequency)
        return self._environment

    @property
    def array(self) -> AntennaArray:
        if self._array is None:
            self._array = AntennaArray(self.num_elements, self.spacing, self.window_type)
        return self._array

    @property
    def half_extent(self) -> float:
        """
        Viewing window half-width in metres.
        """
        if self._half_extent is None:
            aperture = max(
                (self.array.num_elements - 1) * self.array.spacing,
                self.array.spacing,
                1e-6,
            )
            wl = self.environment.wavelength
            # Show 20 wavelengths or 3× aperture, whichever is larger.
            # Cap at 60 m so the grid stays computationally sensible.
            base = min(max(wl * 20.0, aperture * 3.0, 0.05), 60.0)
            
            if self.focal_depth > 0:
                # y_range goes up to half_extent * 1.5. To keep focal point comfortably in view:
                base = max(base, self.focal_depth / 1.2)
                
            self._half_extent = base
        return self._half_extent

    @property
    def grid(self) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Returns (x, y, X, Y) where X/Y are 2-D meshgrid arrays."""
        if self._grid is None:
            x = np.linspace(-self.half_extent, self.half_extent, self.grid_size)
            y = np.linspace(0, self.half_extent * 1.5, self.grid_size)
            X, Y = np.meshgrid(x, y)
            self._grid = (x, y, X, Y)
        return self._grid

    @property
    def distances(self) -> np.ndarray:
        """Per-element distance arrays, shape (num_elements, H, W)."""
        if self._distances is None:
            self._distances, self._decays = GRID_CACHE.get_grid_distances(
                num_elements=self.array.num_elements,
                spacing=self.array.spacing,
                wavelength=self.environment.wavelength,
                grid_size=self.grid_size,
                half_extent=self.half_extent,
                positions_tuple=self.array.positions_tuple,
            )
        return self._distances

    @property
    def decays(self) -> np.ndarray:
        """Per-element amplitude-decay arrays, shape (num_elements, H, W)."""
        if self._decays is None:
            _ = self.distances      # populates both distances and decays
        return self._decays

    @property
    def steering_phases(self) -> np.ndarray:
        """
        Per-element steering phases (radians).
        Supports both far-field (plane wave) and near-field (focused) beams.
        """
        if self._steering_phases is None:
            theta = np.radians(self.steering_angle)
            x_n   = self.array.centered_indices() * self.array.spacing

            if self.focal_depth > 0:
                F = self.focal_depth
                # Distance from element to focal point (F*sin(theta), F*cos(theta))
                r_n = np.sqrt(F**2 - 2 * F * x_n * np.sin(theta) + x_n**2)
                # Phase applied cancels the propagation delay (normalised to centre)
                self._steering_phases = self.environment.k * (r_n - F)
            else:
                # Far-field plane wave approximation
                self._steering_phases = -self.environment.k * x_n * np.sin(theta)
                
        return self._steering_phases

    @property
    def heatmap(self) -> np.ndarray:
        """
        Normalised 2-D interference intensity, shape (H, W) in [0, 1].
        Amplitude is excluded from the weight; the frontend applies it
        as a visual brightness scale independently.
        """
        if self._heatmap is None:
            size       = self.grid_size
            real_field = np.zeros((size, size))
            imag_field = np.zeros((size, size))

            for idx in range(self.array.num_elements):
                phase  = self.environment.k * self.distances[idx] - self.steering_phases[idx]
                weight = self.array.weights[idx] * self.decays[idx]
                real_field += weight * np.cos(phase)
                imag_field += weight * np.sin(phase)

            intensity = real_field ** 2 + imag_field ** 2
            peak      = intensity.max()
            self._heatmap = intensity / peak if peak > 0 else intensity
        return self._heatmap

    @property
    def beam_profile(self) -> Dict[str, Any]:
        """
        Normalised 1-D angular beam profile over [-180°, +180°].
        Evaluated at r -> infinity for far-field, or at r = F along a focal arc for near-field.
        """
        if self._beam_profile is None:
            angles_deg  = np.linspace(-180, 180, 720)
            angles_rad  = np.radians(angles_deg)
            x_n         = self.array.centered_indices() * self.array.spacing

            if self.focal_depth > 0:
                F = self.focal_depth
                # Exact distance from each element to each point on the focal arc
                r_obs = np.sqrt(
                    F**2 - 2 * F * x_n[None, :] * np.sin(angles_rad)[:, None] + x_n[None, :]**2
                )
                phase_term = self.environment.k * r_obs - self.steering_phases[None, :]
            else:
                theta_steer = np.radians(self.steering_angle)
                phase_term = x_n[None, :] * (
                    self.environment.k
                    * (np.sin(angles_rad)[:, None] - np.sin(theta_steer))
                )

            array_factor = np.sum(
                np.exp(1j * phase_term) * self.array.weights[None, :], axis=1
            )
            magnitude  = np.abs(array_factor)
            peak       = magnitude.max()
            normalized = magnitude / peak if peak > 0 else magnitude

            self._beam_profile = {
                "angles":     angles_deg.tolist(),
                "magnitudes": normalized.tolist(),
            }
        return self._beam_profile

    # ── convenience serialiser ──────────────────────────────

    def to_dict(self) -> Dict[str, Any]:
        """
        Serialise all computed results into a JSON-safe dict.
        Mirrors ImageState.process_image_dict().
        """
        return {
            "heatmap":           self.heatmap.tolist(),
            "beam_profile":      self.beam_profile,
            "grid_extent":       self.half_extent,
            "wavelength":        self.environment.wavelength,
            "k":                 self.environment.k,
            "element_positions": self.array.positions.tolist(),
            "steering_phases":   self.steering_phases.tolist(),
            "weights":           self.array.weights.tolist(),
            "grid_size":         self.grid_size,
            "x_range":           [-self.half_extent, self.half_extent],
            "y_range":           [0.0, self.half_extent * 1.5],
        }


# ═══════════════════════════════════════════════════════════
#  BASE OPERATION  (mirrors BaseImageOperation)
# ═══════════════════════════════════════════════════════════

class BaseSimOperation(ABC):
    """Abstract base — every processor receives a SimulationState and returns a dict."""

    @abstractmethod
    def apply(self, state: SimulationState, **kwargs) -> Dict[str, Any]:
        ...


# ═══════════════════════════════════════════════════════════
#  PROCESSORS
# ═══════════════════════════════════════════════════════════

class HeatmapProcessor(BaseSimOperation):
    """Return the normalised 2-D interference heatmap."""

    def apply(self, state: SimulationState, **kwargs) -> Dict[str, Any]:
        return {"heatmap": state.heatmap.tolist()}


class BeamProfileProcessor(BaseSimOperation):
    """Return the normalised angular beam profile."""

    def apply(self, state: SimulationState, **kwargs) -> Dict[str, Any]:
        return {"beam_profile": state.beam_profile}


class SteeringProcessor(BaseSimOperation):
    """Return per-element steering phases in radians and degrees."""

    def apply(self, state: SimulationState, **kwargs) -> Dict[str, Any]:
        phases_rad = state.steering_phases
        return {
            "steering_phases_rad": phases_rad.tolist(),
            "steering_phases_deg": np.degrees(phases_rad).tolist(),
        }


class ArrayGeometryProcessor(BaseSimOperation):
    """Return element positions and apodisation weights."""

    def apply(self, state: SimulationState, **kwargs) -> Dict[str, Any]:
        return {
            "element_positions": state.array.positions.tolist(),
            "weights":           state.array.weights.tolist(),
            "spacing":           state.array.spacing,
            "num_elements":      state.array.num_elements,
        }


class DebugInfoProcessor(BaseSimOperation):
    """Assemble the full debug payload expected by the REST response."""

    def apply(
        self,
        state: SimulationState,
        computation_time_ms: float = 0.0,
        **kwargs,
    ) -> Dict[str, Any]:
        wl         = state.environment.wavelength
        phases_rad = state.steering_phases
        return {
            "wavelength":          wl,
            "wavelength_mm":       wl * 1000.0,
            "k":                   state.environment.k,
            "frequency":           state.frequency,
            "frequency_ghz":       state.frequency / 1e9,
            "element_positions":   state.array.positions.tolist(),
            "steering_phases_rad": phases_rad.tolist(),
            "steering_phases_deg": np.degrees(phases_rad).tolist(),
            "weights":             state.array.weights.tolist(),
            "computation_time_ms": round(computation_time_ms, 2),
            "grid_extent":         state.half_extent,
            "x_range":             [-state.half_extent, state.half_extent],
            "y_range":             [0.0, state.half_extent * 1.5],
        }


class NoisyHeatmapProcessor(BaseSimOperation):
    """Apply an external NoiseGenerator to the interference heatmap."""

    def apply(
        self,
        state: SimulationState,
        noise_generator=None,
        **kwargs,
    ) -> Dict[str, Any]:
        heatmap = state.heatmap.copy()
        if noise_generator is not None:
            heatmap = noise_generator.add_to_heatmap(heatmap)
        return {"heatmap": heatmap.tolist()}


class NoisyBeamProfileProcessor(BaseSimOperation):
    """
    Apply an external NoiseGenerator to the beam-profile magnitudes
    and return both linear and dB representations.
    """

    def apply(
        self,
        state: SimulationState,
        noise_generator=None,
        **kwargs,
    ) -> Dict[str, Any]:
        magnitudes = np.array(state.beam_profile["magnitudes"])
        if noise_generator is not None:
            magnitudes = noise_generator.add_to_beam_profile(magnitudes)

        magnitudes_db = np.clip(20.0 * np.log10(magnitudes + 1e-6), -60.0, 0.0)
        return {
            "beam_profile": {
                "angles":        state.beam_profile["angles"],
                "magnitudes":    magnitudes.tolist(),
                "magnitudes_db": magnitudes_db.tolist(),
            }
        }


class FullSimulationProcessor(BaseSimOperation):
    """
    Orchestrates the complete simulation pipeline —
    the single entry point used by the REST view.
    """

    def __init__(self) -> None:
        self._noisy_heatmap = NoisyHeatmapProcessor()
        self._noisy_beam    = NoisyBeamProfileProcessor()
        self._debug         = DebugInfoProcessor()

    def apply(
        self,
        state: SimulationState,
        noise_generator=None,
        computation_time_ms: float = 0.0,
        **kwargs,
    ) -> Dict[str, Any]:
        return {
            **self._noisy_heatmap.apply(state, noise_generator=noise_generator),
            **self._noisy_beam.apply(state, noise_generator=noise_generator),
            "debug": self._debug.apply(state, computation_time_ms=computation_time_ms),
        }


# ═══════════════════════════════════════════════════════════
#  SIMULATION PIPELINE  (mirrors ImagePipeline)
# ═══════════════════════════════════════════════════════════

class SimulationPipeline:
    """
    Unified façade over all beamforming processors.
    Instantiated once at module level.

    Every public method follows the same three-step pattern:
      1. Build a SimulationRequest  (validates + clamps the raw dict)
      2. Build a SimulationState    (lazy container wrapping the request)
      3. Delegate to a processor    (computes only what is needed)

    This mirrors exactly how ImagePipeline works:
      ImagePipeline._state(b64) → ImageState → processor.apply(state)
      SimulationPipeline._state(params) → SimulationRequest → SimulationState → processor.apply(state)
    """

    def __init__(self) -> None:
        self._full_sim      = FullSimulationProcessor()
        self._heatmap       = HeatmapProcessor()
        self._beam_profile  = BeamProfileProcessor()
        self._steering      = SteeringProcessor()
        self._geometry      = ArrayGeometryProcessor()
        self._debug         = DebugInfoProcessor()
        self._noisy_heatmap = NoisyHeatmapProcessor()
        self._noisy_beam    = NoisyBeamProfileProcessor()

    @staticmethod
    def _request(params: Dict[str, Any]) -> SimulationRequest:
        """Validate and clamp raw params into a typed SimulationRequest."""
        return SimulationRequest.from_dict(params)

    @staticmethod
    def _state(params: Dict[str, Any]) -> SimulationState:
        """Full entry: raw dict → SimulationRequest → SimulationState."""
        return SimulationState(SimulationPipeline._request(params))

    # ── public API ──────────────────────────────────────────

    def run_simulation(
        self,
        params: Dict[str, Any],
        noise_generator=None,
        computation_time_ms: float = 0.0,
    ) -> Dict[str, Any]:
        """Full simulation with optional noise — primary API entry point."""
        return self._full_sim.apply(
            self._state(params),
            noise_generator=noise_generator,
            computation_time_ms=computation_time_ms,
        )

    def get_heatmap(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._heatmap.apply(self._state(params))

    def get_beam_profile(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._beam_profile.apply(self._state(params))

    def get_steering_phases(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._steering.apply(self._state(params))

    def get_array_geometry(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._geometry.apply(self._state(params))

    def get_debug_info(
        self,
        params: Dict[str, Any],
        computation_time_ms: float = 0.0,
    ) -> Dict[str, Any]:
        return self._debug.apply(
            self._state(params),
            computation_time_ms=computation_time_ms,
        )

    def get_noisy_heatmap(
        self, params: Dict[str, Any], noise_generator
    ) -> Dict[str, Any]:
        return self._noisy_heatmap.apply(
            self._state(params), noise_generator=noise_generator
        )

    def get_noisy_beam_profile(
        self, params: Dict[str, Any], noise_generator
    ) -> Dict[str, Any]:
        return self._noisy_beam.apply(
            self._state(params), noise_generator=noise_generator
        )


# ═══════════════════════════════════════════════════════════
#  MODULE-LEVEL SINGLETON + CONVENIENCE FUNCTIONS
#  (backwards-compatible — same public signature as original)
# ═══════════════════════════════════════════════════════════

pipeline = SimulationPipeline()


def run_simulation(params: Dict[str, Any]) -> Dict[str, Any]:
    """
    Backwards-compatible entry point.
    Returns raw state dict (no noise) so views.py can apply noise itself.
    """
    return SimulationState(SimulationRequest.from_dict(params)).to_dict()


def run_full_simulation(
    params: Dict[str, Any],
    noise_generator=None,
    computation_time_ms: float = 0.0,
) -> Dict[str, Any]:
    """Full simulation with optional noise — preferred new entry point."""
    return pipeline.run_simulation(
        params,
        noise_generator=noise_generator,
        computation_time_ms=computation_time_ms,
    )


def get_heatmap(params: Dict[str, Any]) -> Dict[str, Any]:
    return pipeline.get_heatmap(params)


def get_beam_profile(params: Dict[str, Any]) -> Dict[str, Any]:
    return pipeline.get_beam_profile(params)


def get_steering_phases(params: Dict[str, Any]) -> Dict[str, Any]:
    return pipeline.get_steering_phases(params)


def get_array_geometry(params: Dict[str, Any]) -> Dict[str, Any]:
    return pipeline.get_array_geometry(params)


def get_debug_info(
    params: Dict[str, Any],
    computation_time_ms: float = 0.0,
) -> Dict[str, Any]:
    return pipeline.get_debug_info(params, computation_time_ms=computation_time_ms)


# ═══════════════════════════════════════════════════════════
#  PUBLIC API
# ═══════════════════════════════════════════════════════════

__all__ = [
    "SimulationRequest",
    "SimulationState",
    "WaveEnvironment",
    "AntennaArray",
    "GridCacheManager",
    "GRID_CACHE",
    "BaseSimOperation",
    "HeatmapProcessor",
    "BeamProfileProcessor",
    "SteeringProcessor",
    "ArrayGeometryProcessor",
    "DebugInfoProcessor",
    "NoisyHeatmapProcessor",
    "NoisyBeamProfileProcessor",
    "FullSimulationProcessor",
    "SimulationPipeline",
    "pipeline",
    "run_simulation",
    "run_full_simulation",
    "get_heatmap",
    "get_beam_profile",
    "get_steering_phases",
    "get_array_geometry",
    "get_debug_info",
]