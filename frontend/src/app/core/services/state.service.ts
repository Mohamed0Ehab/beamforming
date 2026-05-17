import { Injectable, signal, computed } from '@angular/core';
import { SimParams, WindowType, GridSize } from '../../shared/models/simulation.models';

const DEFAULT_PARAMS: SimParams = {
  frequency: 3e9,
  spacing: 0.05,
  num_elements: 8,
  steering_angle: 0,
  focal_depth: 0,
  amplitude: 1.0,
  snr: 1000,
  window_type: 'normal',
  grid_size: 128,
};

@Injectable({ providedIn: 'root' })
export class StateService {
  // ── Core parameter signals ──────────────────────────────────────
  readonly frequency      = signal<number>(DEFAULT_PARAMS.frequency);
  readonly spacing        = signal<number>(DEFAULT_PARAMS.spacing);
  readonly numElements    = signal<number>(DEFAULT_PARAMS.num_elements);
  readonly steeringAngle  = signal<number>(DEFAULT_PARAMS.steering_angle);
  readonly focalDepth     = signal<number>(DEFAULT_PARAMS.focal_depth);
  readonly amplitude      = signal<number>(DEFAULT_PARAMS.amplitude);
  readonly snr            = signal<number>(DEFAULT_PARAMS.snr);
  readonly windowType     = signal<WindowType>(DEFAULT_PARAMS.window_type);
  readonly gridSize       = signal<GridSize>(DEFAULT_PARAMS.grid_size);

  // ── UI state signals ────────────────────────────────────────────
  readonly isFrozen       = signal<boolean>(false);
  readonly noiseEnabled   = signal<boolean>(true);
  readonly showRays       = signal<boolean>(false);
  readonly activePresetId = signal<string | null>(null);
  readonly isLoading      = signal<boolean>(false);

  // ── Computed: full params object ────────────────────────────────
  readonly params = computed<SimParams>(() => ({
    frequency:      this.frequency(),
    spacing:        this.spacing(),
    num_elements:   this.numElements(),
    steering_angle: this.steeringAngle(),
    focal_depth:    this.focalDepth(),
    amplitude:      this.amplitude(),
    snr:            this.noiseEnabled() ? this.snr() : 1000,
    window_type:    this.windowType(),
    grid_size:      this.gridSize(),
  }));

  // ── Computed: derived display values ────────────────────────────
  readonly wavelength = computed(() =>
    3e8 / this.frequency()
  );

  readonly wavelength_mm = computed(() =>
    this.wavelength() * 1000
  );

  readonly spacingInLambda = computed(() =>
    this.spacing() / this.wavelength()
  );

  // ── Methods ─────────────────────────────────────────────────────
  applyPreset(params: SimParams): void {
    this.frequency.set(params.frequency);
    this.spacing.set(params.spacing);
    this.numElements.set(params.num_elements);
    this.steeringAngle.set(params.steering_angle);
    this.focalDepth.set(params.focal_depth);
    this.amplitude.set(params.amplitude);
    this.snr.set(params.snr);
    this.windowType.set(params.window_type);
    this.gridSize.set(params.grid_size as GridSize);
  }

  toggleFreeze(): void {
    this.isFrozen.update(v => !v);
  }

  toggleNoise(): void {
    this.noiseEnabled.update(v => !v);
  }

  toggleRays(): void {
    this.showRays.update(v => !v);
  }

  resetToDefaults(): void {
    this.applyPreset(DEFAULT_PARAMS);
    this.activePresetId.set(null);
  }
}
