import {
  AfterViewInit,
  Component,
  ElementRef,
  effect,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, debounceTime, forkJoin, switchMap, takeUntil } from 'rxjs';
import { StateService } from '../../core/services/state.service';

type WindowType = 'rectangular' | 'hanning' | 'hamming' | 'blackman';
type UltrasoundMode = 'A' | 'B' | 'D';
type EditableTissueField =
  | 'echogenicity'
  | 'sound_speed'
  | 'impedance'
  | 'attenuation_db_cm_mhz';

const SECTOR_EDGE_LIMIT_DEG = 80;

interface TissueRegion {
  id: string;
  name: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angle_deg: number;
  echogenicity: number;
  sound_speed: number;
  impedance: number;
  attenuation_db_cm_mhz: number;
  color: string;
}

interface PhantomPayload {
  coordinate_system: string;
  model?: string;
  x_range: [number, number];
  y_range: [number, number];
  surface_region_id: string;
  regions: TissueRegion[];
}

interface BoundaryEvent {
  depth_mm: number;
  from_region: string;
  to_region: string;
  reflection_coeff: number;
}

interface AModePeak {
  depth_mm: number;
  magnitude: number;
  boundary_depth_mm?: number;
  from_region?: string;
  to_region?: string;
  from_label?: string;
  to_label?: string;
  reflection_coeff?: number;
}

interface PhantomResponse {
  phantom: PhantomPayload;
  defaults: {
    frequency_mhz: number;
    snr: number;
    window_type: WindowType;
    steering_angle_deg: number;
    probe_angle_deg: number;
    pulse_amplitude: number;
    pulse_cycles: number;
    max_depth_mm: number;
    num_samples: number;
  };
}

interface AModePayload {
  depth_mm: number[];
  time_us: number[];
  amplitude: number[];
  rf: number[];
  peaks: AModePeak[];
  raw_peaks?: AModePeak[];
  boundary_peaks?: AModePeak[];
  boundaries?: BoundaryEvent[];
}

interface BModePayload {
  depth_mm: number[];
  lateral_deg: number[];
  intensity: number[][];
  metadata?: {
    num_depths: number;
    num_angles: number;
    sector_width_deg: number;
    dynamic_range_db: number;
  };
}

interface DModePayload {
  depth_mm: number[];
  lateral_deg: number[];
  b_intensity: number[][];
  color_velocity: number[][];
  velocity_mps: number[][];
  frequency_shift_hz: number[][];
  confidence: number[][];
  metadata?: {
    gate_depth_mm: number;
    gate_width_mm: number;
    vessel_velocity_mps: number;
    velocity_scale_mps: number;
    wall_motion_filter: boolean;
    max_velocity_mps: number;
    max_freq_shift_hz: number;
  };
}

interface SimulateResponse {
  mode: UltrasoundMode;
  a_mode?: AModePayload;
  b_mode?: BModePayload;
  d_mode?: DModePayload;
  probe: {
    angle_deg: number;
    x: number;
    y: number;
    beam_dir: [number, number];
    steering_angle_deg: number;
  };
  phantom: {
    surface_region_id: string;
    regions: TissueRegion[];
    contact_region_name: string;
  };
  debug: {
    frequency_mhz: number;
    snr: number;
    window_type: WindowType;
    pulse_cycles: number;
    pulse_amplitude: number;
    max_depth_mm: number;
    num_samples: number;
    boundary_count: number;
    mean_sound_speed_mps: number;
    computation_time_ms: number;
  };
}

@Component({
  selector: 'app-ultrasound-sim',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="ultra-root">
      <section class="left-column">
        <div class="phantom-column">
          <div class="glass-panel phantom-panel">
            <div class="panel-header">
              <div class="panel-title">
                <span class="icon">🫀</span>
                Ultrasound Phantom
              </div>
              <div class="header-badges">
                @if (isLoading) {
                  <span class="badge loading">Computing...</span>
                }
                @if (!isLoading && totalComputationMs !== null) {
                  <span class="badge ok">{{ totalComputationMs | number:'1.0-0' }}ms</span>
                }
                @if (apiError) {
                  <span class="badge error">{{ apiError }}</span>
                }
              </div>
            </div>

            <div class="phantom-canvas-wrap"
              (mousemove)="onPhantomMouseMove($event)"
              (mousedown)="onPhantomMouseDown($event)"
              (mouseup)="onPhantomMouseUp()"
              (mouseleave)="onPhantomMouseLeave()">
              <canvas #phantomCanvas></canvas>

              @if (hoverRegion || phantomProjectionInfo) {
                <div class="hover-tooltip" [style.left.px]="hoverScreen.x + 14" [style.top.px]="hoverScreen.y - 28">
                  @if (hoverRegion) {
                    <div>{{ hoverRegion.name }}</div>
                    <div class="mono">Z {{ hoverRegion.impedance / 1e6 | number:'1.2-2' }} MRayl</div>
                  }
                  @if (phantomProjectionInfo) {
                    <div class="mono">x/y: {{ phantomProjectionInfo.worldX | number:'1.2-2' }}, {{ phantomProjectionInfo.worldY | number:'1.2-2' }}</div>
                    <div>Depth: {{ phantomProjectionInfo.depthMm | number:'1.1-1' }} mm · Angle: {{ phantomProjectionInfo.angleDeg | number:'1.1-1' }}°</div>
                    <div class="mono">Axial/Lateral: {{ phantomProjectionInfo.axialMm | number:'1.1-1' }} / {{ phantomProjectionInfo.lateralMm | number:'1.1-1' }} mm</div>
                    @if (phantomProjectionInfo.bLine !== null && phantomProjectionInfo.bSample !== null) {
                      <div class="mono">B idx [d,θ]: [{{ phantomProjectionInfo.bSample }}, {{ phantomProjectionInfo.bLine }}]</div>
                    }
                    @if (phantomProjectionInfo.dLine !== null && phantomProjectionInfo.dSample !== null) {
                      <div class="mono">D idx [d,θ]: [{{ phantomProjectionInfo.dSample }}, {{ phantomProjectionInfo.dLine }}]</div>
                    }
                    @if (!phantomProjectionInfo.inSector) {
                      <div class="mono">Outside active sector</div>
                    }
                  }
                </div>
              }
            </div>

            <div class="phantom-footer">
              <span class="foot-item">Hover point: mapped to depth/angle and B/D indices</span>
            </div>

          </div>

          <div class="glass-panel tissue-panel">
            <div class="panel-header compact-header">
              <div class="panel-title">
                <span class="icon">🧬</span>
                Tissue Parameters
              </div>
              <button class="btn" (click)="resetAllTissueOverrides()">Reset</button>
            </div>

            <div class="tissue-scroll">
              @if (selectedRegion) {
                <div class="inspector-card compact-inspector">
                  <div class="inspector-name">{{ selectedRegion.name }}</div>

                  <div class="edit-row compact-row">
                    <label>Echogenicity (a.u.)</label>
                    <input type="number" step="0.01" min="0.01" max="1" [ngModel]="selectedRegion.echogenicity" (ngModelChange)="onTissueFieldChange('echogenicity', $event)" />
                  </div>

                  <div class="edit-row compact-row">
                    <label>Speed Of Sound (m/s)</label>
                    <input type="number" step="1" min="1300" max="2000" [ngModel]="selectedRegion.sound_speed" (ngModelChange)="onTissueFieldChange('sound_speed', $event)" />
                  </div>

                  <div class="edit-row compact-row">
                    <label>Impedance (MRayl)</label>
                    <input type="number" step="0.01" min="1.2" max="8" [ngModel]="toMRayl(selectedRegion.impedance)" (ngModelChange)="onTissueImpedanceChanged($event)" />
                  </div>

                  <div class="edit-row compact-row">
                    <label>Attenuation (dB/cm/MHz)</label>
                    <input type="number" step="0.01" min="0.01" max="2.5" [ngModel]="selectedRegion.attenuation_db_cm_mhz" (ngModelChange)="onTissueFieldChange('attenuation_db_cm_mhz', $event)" />
                  </div>

                  <div class="inspector-actions">
                    <button class="btn" (click)="clearSelectedTissueOverride()">Reset Selected</button>
                  </div>
                </div>
              } @else {
                <div class="inspector-empty">Click any phantom region to edit its tissue properties.</div>
              }
            </div>
          </div>
        </div>

        <div class="imaging-column">
          <div class="imaging-top-panels">
            <div class="glass-panel b-mode-panel">
              <div class="panel-header sector-header">
                <div class="panel-title">
                  <span class="icon">🖼️</span>
                  B-Mode Sector Image
                </div>
                <div class="trace-toggles">
                  <span class="peak-chip">{{ sectorWidthDeg | number:'1.0-0' }}° sector</span>
                  <span class="peak-chip">{{ numAngles }} lines</span>
                </div>
              </div>

              <div class="b-mode-canvas-wrap" (mousemove)="onBModeMouseMove($event)" (mouseleave)="onBModeMouseLeave()">
                <canvas #bModeCanvas></canvas>

                @if (bModeHoverInfo) {
                  <div class="graph-tooltip" [style.left.px]="bModeHoverInfo.tooltipX" [style.top.px]="bModeHoverInfo.tooltipY">
                    <div>Depth: {{ bModeHoverInfo.depthMm | number:'1.1-1' }} mm</div>
                    <div>Angle: {{ bModeHoverInfo.angleDeg | number:'1.1-1' }}°</div>
                    <div class="mono">Intensity: {{ bModeHoverInfo.intensity | number:'1.2-2' }}</div>
                  </div>
                }
              </div>
            </div>

            <div class="glass-panel d-mode-panel">
              <div class="panel-header sector-header">
                <div class="panel-title">
                  <span class="icon">🌊</span>
                  Color Doppler Overlay
                </div>
                <div class="trace-toggles">
                  <span class="peak-chip">Gate {{ gateDepthMm | number:'1.0-0' }} mm</span>
                  <span class="peak-chip">Scale ±{{ velocityScaleMps | number:'1.1-1' }} m/s</span>
                </div>
              </div>

              <div class="d-mode-canvas-wrap" (mousemove)="onDModeMouseMove($event)" (mouseleave)="onDModeMouseLeave()">
                <canvas #dModeCanvas></canvas>

                @if (dModeHoverInfo) {
                  <div class="graph-tooltip" [style.left.px]="dModeHoverInfo.tooltipX" [style.top.px]="dModeHoverInfo.tooltipY">
                    <div>Depth: {{ dModeHoverInfo.depthMm | number:'1.1-1' }} mm</div>
                    <div>Angle: {{ dModeHoverInfo.angleDeg | number:'1.1-1' }}°</div>
                    <div class="mono">Vel: {{ dModeHoverInfo.velocityMps | number:'1.2-2' }} m/s · Conf: {{ dModeHoverInfo.confidence | number:'1.2-2' }}</div>
                  </div>
                }
              </div>
            </div>
          </div>

          <div class="glass-panel a-mode-panel">
            <div class="panel-header">
              <div class="panel-title">
                <span class="icon">📈</span>
                Echo Trace
              </div>
              <div class="trace-toggles">
                <button class="btn" [class.btn-active]="showEnvelope" (click)="setTraceView(true)">Envelope</button>
                <button class="btn" [class.btn-active]="!showEnvelope" (click)="setTraceView(false)">RF</button>
              </div>
            </div>

            <div class="a-mode-canvas-wrap" (mousemove)="onAModeMouseMove($event)" (mouseleave)="onAModeMouseLeave()">
              <canvas #aModeCanvas></canvas>

              @if (aModeHoverInfo) {
                <div class="a-peak-tooltip" [style.left.px]="aModeHoverInfo.tooltipX" [style.top.px]="aModeHoverInfo.tooltipY">
                  <div>Depth: {{ aModeHoverInfo.depthMm | number:'1.1-1' }} mm</div>
                  <div>{{ showEnvelope ? 'Amplitude' : 'RF' }}: {{ aModeHoverInfo.value | number:'1.2-2' }}</div>
                  @if (aModeHoverPeak) {
                    <div class="mono">Peak: {{ getPeakMeaning(aModeHoverPeak) }}</div>
                  }
                </div>
              }
            </div>

          </div>
        </div>
      </section>

      <aside class="glass-panel right-column">
        <div class="panel-header sticky">
          <div class="panel-title">
            <span class="icon">⚙️</span>
            Ultrasound Controls
          </div>
          <button class="btn" (click)="resetAllTissueOverrides()">Reset Tissues</button>
        </div>

        <div class="controls-scroll">
          <div class="section-label">Probe And Pulse</div>

          <div class="param-group">
            <div class="param-header">
              <span class="param-label">Frequency</span>
              <span class="value-badge">{{ frequencyMhz | number:'1.1-1' }} MHz</span>
            </div>
            <input type="range" min="2" max="15" step="0.1" [ngModel]="frequencyMhz" (input)="onFrequencyChanged($any($event.target).valueAsNumber)" />
          </div>

          <div class="param-group">
            <div class="param-header">
              <span class="param-label">SNR</span>
              <span class="value-badge">{{ snr | number:'1.0-0' }}</span>
            </div>
            <input type="range" min="0" max="1000" step="1" [ngModel]="snr" (input)="onSNRChanged($any($event.target).valueAsNumber)" />
          </div>

          <div class="param-group">
            <div class="param-header">
              <span class="param-label">Steering Angle</span>
              <span class="value-badge">{{ steeringAngleDeg | number:'1.0-0' }}°</span>
            </div>
            <input type="range" [min]="steeringMinDeg" [max]="steeringMaxDeg" step="1" [ngModel]="steeringAngleDeg" (input)="onSteeringChanged($any($event.target).valueAsNumber)" />

            @if (steeringOutOfPhantom) {
              <div class="warning-chip">Warning: Beam is steering outside the phantom body. Reduce steer or rotate probe.</div>
            }
          </div>

          <div class="param-group">
            <div class="param-header">
              <span class="param-label">Probe Angle</span>
              <span class="value-badge">{{ probeAngleDeg | number:'1.0-0' }}°</span>
            </div>
            <input type="range" min="0" max="359" step="1" [ngModel]="probeAngleDeg" (input)="onProbeAngleChanged($any($event.target).valueAsNumber)" />
          </div>

          <div class="param-group two-col">
            <div>
              <div class="param-header">
                <span class="param-label">Pulse Amp</span>
                <span class="value-badge">{{ pulseAmplitude | number:'1.2-2' }}</span>
              </div>
              <input type="range" min="0.1" max="2" step="0.01" [ngModel]="pulseAmplitude" (input)="onPulseAmplitudeChanged($any($event.target).valueAsNumber)" />
            </div>
            <div>
              <div class="param-header">
                <span class="param-label">Pulse Cycles</span>
                <span class="value-badge">{{ pulseCycles }}</span>
              </div>
              <input type="range" min="1" max="8" step="1" [ngModel]="pulseCycles" (input)="onPulseCyclesChanged($any($event.target).valueAsNumber)" />
            </div>
          </div>

          <div class="param-group">
            <div class="param-header">
              <span class="param-label">Apodization</span>
            </div>
            <div class="window-grid">
              @for (w of windowTypes; track w) {
                <button class="window-btn" [class.active]="windowType === w" (click)="setWindowType(w)">{{ w }}</button>
              }
            </div>
          </div>

          <div class="divider"></div>
          <div class="section-label">B-Mode Scan Geometry</div>

            <div class="param-group">
              <div class="param-header">
                <span class="param-label">Sector Width</span>
                <span class="value-badge">{{ sectorWidthDeg | number:'1.0-0' }}°</span>
              </div>
              <input type="range" min="20" max="120" step="1" [ngModel]="sectorWidthDeg" (input)="onSectorWidthChanged($any($event.target).valueAsNumber)" />
            </div>

            <div class="param-group">
              <div class="param-header">
                <span class="param-label">Scan Lines</span>
                <span class="value-badge">{{ numAngles }}</span>
              </div>
              <input type="range" min="8" max="96" step="1" [ngModel]="numAngles" (input)="onNumAnglesChanged($any($event.target).valueAsNumber)" />
            </div>

            <div class="param-group">
              <div class="param-header">
                <span class="param-label">Dynamic Range</span>
                <span class="value-badge">{{ dynamicRangeDb | number:'1.0-0' }} dB</span>
              </div>
              <input type="range" min="20" max="80" step="1" [ngModel]="dynamicRangeDb" (input)="onDynamicRangeChanged($any($event.target).valueAsNumber)" />
            </div>
          <div class="divider"></div>
          <div class="section-label">Doppler Settings</div>

            <div class="param-group">
              <div class="param-header">
                <span class="param-label">Gate Depth</span>
                <span class="value-badge">{{ gateDepthMm | number:'1.0-0' }} mm</span>
              </div>
              <input type="range" min="5" max="180" step="1" [ngModel]="gateDepthMm" (input)="onGateDepthChanged($any($event.target).valueAsNumber)" />
            </div>

            <div class="param-group two-col">
              <div>
                <div class="param-header">
                  <span class="param-label">Gate Width</span>
                  <span class="value-badge">{{ gateWidthMm | number:'1.0-0' }} mm</span>
                </div>
                <input type="range" min="2" max="40" step="1" [ngModel]="gateWidthMm" (input)="onGateWidthChanged($any($event.target).valueAsNumber)" />
              </div>
              <div>
                <div class="param-header">
                  <span class="param-label">Flow Velocity</span>
                  <span class="value-badge">{{ vesselVelocityMps | number:'1.2-2' }} m/s</span>
                </div>
                <input type="range" min="-2" max="2" step="0.01" [ngModel]="vesselVelocityMps" (input)="onVesselVelocityChanged($any($event.target).valueAsNumber)" />
              </div>
            </div>

            <div class="param-group two-col">
              <div>
                <div class="param-header">
                  <span class="param-label">Velocity Scale</span>
                  <span class="value-badge">±{{ velocityScaleMps | number:'1.1-1' }}</span>
                </div>
                <input type="range" min="0.2" max="3" step="0.1" [ngModel]="velocityScaleMps" (input)="onVelocityScaleChanged($any($event.target).valueAsNumber)" />
              </div>
              <div>
                <div class="param-header">
                  <span class="param-label">Wall Filter</span>
                </div>
                <button class="btn" [class.btn-active]="wallMotionFilter" (click)="toggleWallMotionFilter()">
                  {{ wallMotionFilter ? 'On' : 'Off' }}
                </button>
              </div>
            </div>

            <div class="param-group two-col">
              <div>
                <div class="param-header">
                  <span class="param-label">Color Gain</span>
                  <span class="value-badge">{{ dopplerColorGain | number:'1.1-1' }}x</span>
                </div>
                <input type="range" min="0.6" max="3.5" step="0.1" [ngModel]="dopplerColorGain" (input)="onDopplerColorGainChanged($any($event.target).valueAsNumber)" />
              </div>
              <div>
                <div class="param-header">
                  <span class="param-label">Min Confidence</span>
                  <span class="value-badge">{{ dopplerMinConfidence | number:'1.2-2' }}</span>
                </div>
                <input type="range" min="0" max="0.4" step="0.01" [ngModel]="dopplerMinConfidence" (input)="onDopplerConfidenceChanged($any($event.target).valueAsNumber)" />
              </div>
            </div>

            <div class="param-group">
              <div class="param-header">
                <span class="param-label">Min Velocity Threshold</span>
                <span class="value-badge">{{ dopplerVelocityThreshold | number:'1.2-2' }}</span>
              </div>
              <input type="range" min="0" max="0.3" step="0.01" [ngModel]="dopplerVelocityThreshold" (input)="onDopplerVelocityThresholdChanged($any($event.target).valueAsNumber)" />
            </div>
        </div>
      </aside>
    </div>
  `,
  styles: [`
    .ultra-root {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 300px;
      gap: 10px;
      height: 100%;
      padding: 10px;
      min-height: 0;
      overflow: auto;
      animation: fadeIn 0.35s ease both;
    }

    .left-column {
      min-width: 0;
      display: grid;
      grid-template-columns: clamp(305px, 31vw, 390px) minmax(0, 1fr);
      gap: 10px;
      min-height: 0;
    }

    .phantom-column {
      min-height: 0;
      display: grid;
      gap: 10px;
      grid-template-rows: minmax(0, 4.4fr) minmax(150px, 210px);
    }

    .imaging-column {
      min-height: 0;
      display: grid;
      gap: 10px;
      grid-template-rows: minmax(0, 1fr) minmax(220px, 290px);
    }

    .imaging-top-panels {
      min-height: 0;
      display: grid;
      gap: 10px;
      grid-template-columns: 1fr 1fr;
    }

    .panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
      flex-wrap: wrap;
    }

    .panel-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .compact-header {
      margin-bottom: 6px;
    }

    .icon {
      font-size: 16px;
    }

    .header-badges {
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 22px;
    }

    .badge {
      font-size: 10px;
      font-family: var(--font-mono);
      border-radius: 14px;
      padding: 3px 9px;
      border: 1px solid var(--border);
      white-space: nowrap;
    }

    .badge.loading {
      color: var(--cyan);
      background: rgba(0, 212, 255, 0.12);
      border-color: rgba(0, 212, 255, 0.35);
    }

    .badge.ok {
      color: var(--green);
      background: rgba(0, 255, 157, 0.1);
      border-color: rgba(0, 255, 157, 0.25);
    }

    .badge.error {
      color: var(--orange);
      background: rgba(255, 107, 53, 0.1);
      border-color: rgba(255, 107, 53, 0.25);
    }

    .phantom-panel,
    .a-mode-panel,
    .b-mode-panel,
    .d-mode-panel,
    .tissue-panel,
    .right-column {
      min-height: 0;
      overflow: hidden;
      padding: 12px;
      display: flex;
      flex-direction: column;
    }

    .phantom-panel,
    .b-mode-panel,
    .d-mode-panel,
    .tissue-panel {
      min-width: 0;
    }

    .phantom-canvas-wrap,
    .b-mode-canvas-wrap,
    .d-mode-canvas-wrap {
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      overflow: hidden;
      position: relative;
      min-height: 0;
      display: flex;
      align-items: stretch;
      justify-content: stretch;
      background: radial-gradient(circle at 20% 20%, rgba(0, 212, 255, 0.08), rgba(8, 12, 24, 0.9));
    }

    .phantom-canvas-wrap {
      flex: 1;
      cursor: crosshair;
    }

    .a-mode-canvas-wrap,
    .b-mode-canvas-wrap,
    .d-mode-canvas-wrap {
      flex: 1;
    }

    .a-mode-panel {
      overflow: visible;
    }

    .a-mode-canvas-wrap {
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      position: relative;
      overflow: visible;
      min-height: 0;
      display: flex;
      align-items: stretch;
      justify-content: stretch;
      background: radial-gradient(circle at 20% 20%, rgba(0, 212, 255, 0.08), rgba(8, 12, 24, 0.9));
      flex: 1;
    }

    .phantom-canvas-wrap canvas,
    .a-mode-canvas-wrap canvas,
    .b-mode-canvas-wrap canvas,
    .d-mode-canvas-wrap canvas {
      width: 100%;
      height: 100%;
      display: block;
    }

    .hover-tooltip {
      position: absolute;
      pointer-events: none;
      font-size: 10px;
      color: var(--text-primary);
      background: rgba(8, 12, 24, 0.92);
      border: 1px solid var(--border-hover);
      border-radius: 6px;
      padding: 4px 8px;
      backdrop-filter: blur(5px);
      z-index: 3;
      min-width: 130px;
    }

    .a-peak-tooltip {
      position: absolute;
      pointer-events: none;
      font-size: 10px;
      color: var(--text-primary);
      background: rgba(8, 12, 24, 0.95);
      border: 1px solid rgba(0, 212, 255, 0.35);
      border-radius: 6px;
      padding: 4px 8px;
      z-index: 4;
      min-width: 145px;
      line-height: 1.35;
      white-space: nowrap;
    }

    .graph-tooltip {
      position: absolute;
      pointer-events: none;
      font-size: 10px;
      color: var(--text-primary);
      background: rgba(8, 12, 24, 0.95);
      border: 1px solid rgba(0, 212, 255, 0.35);
      border-radius: 6px;
      padding: 4px 8px;
      z-index: 4;
      min-width: 160px;
      line-height: 1.35;
      white-space: nowrap;
    }

    .phantom-footer {
      margin-top: 7px;
      min-width: 0;
    }

    .foot-item {
      display: block;
      font-size: 10px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .trace-toggles {
      display: flex;
      gap: 6px;
      align-items: center;
    }

    .sector-header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      column-gap: 8px;
      flex-wrap: nowrap;
    }

    .sector-header .panel-title {
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .sector-header .trace-toggles {
      flex-wrap: nowrap;
      align-self: center;
      margin-top: 3px;
    }

    .btn {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: transparent;
      color: var(--text-secondary);
      padding: 4px 10px;
      font-size: 11px;
      cursor: pointer;
      transition: all var(--transition-fast);
    }

    .btn:hover {
      color: var(--text-primary);
      border-color: var(--border-hover);
      background: var(--bg-hover);
    }

    .btn.btn-active {
      color: var(--cyan);
      border-color: var(--border-active);
      background: var(--bg-active);
    }

    .peaks-row {
      margin-top: 8px;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-height: 22px;
    }

    .peak-chip {
      font-size: 10px;
      color: var(--cyan);
      border: 1px solid rgba(0, 212, 255, 0.3);
      border-radius: 12px;
      padding: 2px 8px;
      background: rgba(0, 212, 255, 0.08);
      font-family: var(--font-mono);
    }

    .peak-chip.muted {
      color: var(--text-muted);
      border-color: var(--border);
      background: rgba(0, 0, 0, 0.24);
    }

    .right-column {
      position: sticky;
      top: 10px;
      height: 100%;
      max-height: none;
    }

    .sticky {
      position: sticky;
      top: 0;
      z-index: 2;
      background: linear-gradient(to bottom, rgba(13, 18, 36, 0.95), rgba(13, 18, 36, 0.78));
      padding-bottom: 8px;
      margin-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }

    .controls-scroll {
      overflow-y: auto;
      min-height: 0;
      padding-right: 2px;
      flex: 1;
    }

    .param-group {
      margin-bottom: 9px;
    }

    .param-group.two-col {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .param-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 3px;
      gap: 6px;
    }

    .param-label {
      font-size: 11px;
      color: var(--text-secondary);
    }

    .window-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .window-btn {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: transparent;
      color: var(--text-secondary);
      padding: 5px 8px;
      font-size: 11px;
      cursor: pointer;
      text-transform: capitalize;
      transition: all var(--transition-fast);
    }

    .window-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-hover);
      background: var(--bg-hover);
    }

    .window-btn.active {
      color: var(--cyan);
      border-color: var(--border-active);
      background: var(--bg-active);
    }

    .divider {
      height: 1px;
      background: linear-gradient(to right, transparent, var(--border), transparent);
      margin: 12px 0;
    }

    .section-label {
      font-size: 10px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 6px;
    }

    .inspector-card {
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: rgba(0, 0, 0, 0.18);
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .compact-inspector {
      padding: 8px;
      gap: 6px;
    }

    .tissue-scroll {
      overflow-y: auto;
      min-height: 0;
      padding-right: 2px;
    }

    .inspector-name {
      color: var(--cyan);
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 2px;
    }

    .edit-row {
      display: grid;
      grid-template-columns: 1fr 105px;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      color: var(--text-secondary);
    }

    .compact-row {
      grid-template-columns: 1fr 92px;
      gap: 6px;
      font-size: 10px;
    }

    .edit-row input {
      width: 100%;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg-card);
      color: var(--text-primary);
      font-size: 11px;
      padding: 4px 6px;
      outline: none;
    }

    .edit-row input:focus {
      border-color: var(--border-hover);
      box-shadow: 0 0 0 2px rgba(0, 212, 255, 0.15);
    }

    .inspector-actions {
      display: flex;
      justify-content: flex-end;
      margin-top: 2px;
    }

    .inspector-empty {
      border: 1px dashed var(--border);
      border-radius: var(--radius-sm);
      padding: 10px;
      color: var(--text-muted);
      font-size: 11px;
      line-height: 1.45;
      background: rgba(0, 0, 0, 0.16);
    }

    .mono {
      font-family: var(--font-mono);
      color: var(--text-secondary);
      font-size: 10px;
    }

    .warning-chip {
      margin-top: 7px;
      border: 1px solid rgba(255, 159, 64, 0.4);
      background: rgba(255, 159, 64, 0.1);
      color: rgba(255, 206, 150, 0.98);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 10px;
      line-height: 1.35;
    }

    @media (max-width: 1180px) {
      .ultra-root {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }

      .left-column {
        grid-template-columns: 1fr;
      }

      .phantom-column,
      .imaging-column {
        grid-template-rows: minmax(300px, 58vh) minmax(170px, 240px);
      }

      .imaging-top-panels {
        grid-template-columns: 1fr 1fr;
      }

      .right-column {
        position: static;
        max-height: none;
      }
    }

    @media (max-width: 900px) {
      .imaging-top-panels {
        grid-template-columns: 1fr;
      }
    }
  `],
})
export class UltrasoundSimComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('phantomCanvas') phantomCanvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('aModeCanvas') aModeCanvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('bModeCanvas') bModeCanvasRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('dModeCanvas') dModeCanvasRef?: ElementRef<HTMLCanvasElement>;

  private readonly http = inject(HttpClient);
  private readonly state = inject(StateService);
  private readonly destroy$ = new Subject<void>();
  private readonly simulateTrigger$ = new Subject<void>();
  private readonly apiBase = 'http://localhost:8000/api/ultrasound';
  private readonly backendDepthNorm = 1.85;
  private pendingSimulationWhileFrozen = false;

  private isViewReady = false;

  showEnvelope = true;
  isLoading = false;
  apiError = '';

  phantomPayload: PhantomPayload | null = null;
  simulateResult: SimulateResponse | null = null;
  dopplerResult: SimulateResponse | null = null;

  hoverRegion: TissueRegion | null = null;
  hoverScreen = { x: 0, y: 0 };
  phantomProjectionInfo: {
    worldX: number;
    worldY: number;
    depthMm: number;
    angleDeg: number;
    axialMm: number;
    lateralMm: number;
    inSector: boolean;
    bLine: number | null;
    bSample: number | null;
    dLine: number | null;
    dSample: number | null;
  } | null = null;
  aModeHoverPeak: AModePeak | null = null;
  aModeHoverScreen = { x: 0, y: 0 };
  aModeHoverInfo: { depthMm: number; value: number; tooltipX: number; tooltipY: number } | null = null;
  bModeHoverInfo: { depthMm: number; angleDeg: number; intensity: number; tooltipX: number; tooltipY: number } | null = null;
  dModeHoverInfo: { depthMm: number; angleDeg: number; velocityMps: number; confidence: number; tooltipX: number; tooltipY: number } | null = null;
  selectedRegionId: string | null = null;

  isDraggingProbe = false;

  frequencyMhz = 5.0;
  snr = 220.0;
  windowType: WindowType = 'hanning';
  steeringAngleDeg = 0.0;
  probeAngleDeg = 270.0;
  pulseAmplitude = 1.0;
  pulseCycles = 2;
  maxDepthMm = 160.0;
  numSamples = 640;

  sectorWidthDeg = 60;
  numAngles = 32;
  dynamicRangeDb = 45;
  steeringMinDeg = -50;
  steeringMaxDeg = 50;

  gateDepthMm = 80;
  gateWidthMm = 12;
  vesselVelocityMps = 0.55;
  velocityScaleMps = 1.5;
  wallMotionFilter = false;
  dopplerColorGain = 1.8;
  dopplerMinConfidence = 0.03;
  dopplerVelocityThreshold = 0.02;

  readonly windowTypes: WindowType[] = ['rectangular', 'hanning', 'hamming', 'blackman'];

  tissueOverrides: Record<string, Partial<Pick<TissueRegion, EditableTissueField>>> = {};

  get selectedRegion(): TissueRegion | null {
    if (!this.selectedRegionId) {
      return null;
    }

    const found = this.getRenderedRegions().find((region) => region.id === this.selectedRegionId);
    return found ?? null;
  }

  get totalComputationMs(): number | null {
    let total = 0;
    let hasValue = false;

    if (this.simulateResult) {
      total += this.simulateResult.debug.computation_time_ms;
      hasValue = true;
    }

    if (this.dopplerResult) {
      total += this.dopplerResult.debug.computation_time_ms;
      hasValue = true;
    }

    return hasValue ? total : null;
  }

  constructor() {
    effect(() => {
      const frozen = this.state.isFrozen();
      if (!frozen && this.pendingSimulationWhileFrozen && this.phantomPayload) {
        this.pendingSimulationWhileFrozen = false;
        this.simulateTrigger$.next();
      }
    });
  }

  ngOnInit(): void {
    this.simulateTrigger$
      .pipe(
        debounceTime(16),
        switchMap(() => {
          this.isLoading = true;
          this.apiError = '';
          this.aModeHoverPeak = null;
          this.aModeHoverInfo = null;
          this.bModeHoverInfo = null;
          this.dModeHoverInfo = null;

          return forkJoin({
            a: this.http.post<SimulateResponse>(`${this.apiBase}/simulate/`, this.buildSimulationPayload('A')),
            d: this.http.post<SimulateResponse>(`${this.apiBase}/simulate/`, this.buildSimulationPayload('D')),
          });
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ a, d }) => {
          this.apiError = '';
          this.simulateResult = a;
          this.dopplerResult = d;
          this.isLoading = false;
          this.drawPhantom();
          this.drawAllPanels();
        },
        error: () => {
          this.aModeHoverPeak = null;
          this.aModeHoverInfo = null;
          this.bModeHoverInfo = null;
          this.dModeHoverInfo = null;
          this.isLoading = false;
          this.apiError = 'Backend offline';
          this.drawAllPanels();
        },
      });

    this.http
      .get<PhantomResponse>(`${this.apiBase}/phantom/`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.phantomPayload = res.phantom;
          this.frequencyMhz = res.defaults.frequency_mhz;
          this.snr = res.defaults.snr;
          this.windowType = res.defaults.window_type;
          this.steeringAngleDeg = res.defaults.steering_angle_deg;
          this.probeAngleDeg = res.defaults.probe_angle_deg;
          this.pulseAmplitude = res.defaults.pulse_amplitude;
          this.pulseCycles = res.defaults.pulse_cycles;
          this.maxDepthMm = res.defaults.max_depth_mm;
          this.numSamples = res.defaults.num_samples;
          this.refreshSteeringLimits();
          this.drawPhantom();
          this.queueSimulation();
        },
        error: () => {
          this.apiError = 'Backend offline';
        },
      });
  }

  ngAfterViewInit(): void {
    this.isViewReady = true;
    this.drawPhantom();
    this.drawAllPanels();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.drawPhantom();
    this.drawAllPanels();
  }

  setWindowType(value: WindowType): void {
    this.windowType = value;
    this.queueSimulation();
  }

  onFrequencyChanged(value: number): void {
    this.frequencyMhz = this.clampNumber(value, 2, 15);
    this.queueSimulation();
  }

  onSNRChanged(value: number): void {
    this.snr = this.clampNumber(value, 0, 1000);
    this.queueSimulation();
  }

  onSteeringChanged(value: number): void {
    this.steeringAngleDeg = this.clampSteeringAngle(value);
    this.drawPhantom();
    this.queueSimulation();
  }

  onProbeAngleChanged(value: number): void {
    this.probeAngleDeg = ((value % 360) + 360) % 360;
    this.refreshSteeringLimits();
    this.drawPhantom();
    this.queueSimulation();
  }

  onPulseAmplitudeChanged(value: number): void {
    this.pulseAmplitude = this.clampNumber(value, 0.1, 2.0);
    this.queueSimulation();
  }

  onPulseCyclesChanged(value: number): void {
    this.pulseCycles = Math.round(this.clampNumber(value, 1, 8));
    this.queueSimulation();
  }

  setTraceView(useEnvelope: boolean): void {
    this.showEnvelope = useEnvelope;
    this.drawAMode();
  }

  onAModeMouseMove(event: MouseEvent): void {
    const canvas = this.aModeCanvasRef?.nativeElement;
    const aMode = this.simulateResult?.a_mode;
    if (!canvas || !aMode?.peaks?.length) {
      this.aModeHoverPeak = null;
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));

    const layout = this.getAModePlotLayout(width, height);

    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    this.aModeHoverScreen = { x, y };

    const left = layout.left;
    const right = layout.right;
    const top = layout.top;
    const bottom = layout.bottom;
    const plotWidth = layout.plotWidth;
    const plotHeight = layout.plotHeight;
    const depthMax = Math.max(aMode.depth_mm[aMode.depth_mm.length - 1] ?? this.maxDepthMm, 1);

    const inPlot = x >= left && x <= right && y >= top && y <= bottom;
    if (!inPlot) {
      this.aModeHoverInfo = null;
      this.aModeHoverPeak = null;
      this.drawAMode();
      return;
    }

    const tHover = this.clampNumber((x - left) / Math.max(plotWidth, 1), 0, 1);
    const idx = Math.round(tHover * Math.max(aMode.depth_mm.length - 1, 0));
    const depth = aMode.depth_mm[idx] ?? tHover * depthMax;
    const valueArr = this.showEnvelope ? aMode.amplitude : aMode.rf;
    const value = valueArr[idx] ?? 0;
    const tooltipPos = this.getTooltipPosition(x, y, width, height);
    this.aModeHoverInfo = {
      depthMm: depth,
      value,
      tooltipX: tooltipPos.x,
      tooltipY: tooltipPos.y,
    };

    let nearest: AModePeak | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;

    for (const peak of aMode.peaks) {
      const t = this.clampNumber(peak.depth_mm / depthMax, 0, 1);
      const px = left + t * plotWidth;
      const py = bottom - this.clampNumber(peak.magnitude, 0, 1) * plotHeight;
      const d = Math.hypot(px - x, py - y);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = peak;
      }
    }

    this.aModeHoverPeak = nearestDist <= 10 ? nearest : null;
    this.drawAMode();
  }

  onAModeMouseLeave(): void {
    this.aModeHoverPeak = null;
    this.aModeHoverInfo = null;
    this.drawAMode();
  }

  onBModeMouseMove(event: MouseEvent): void {
    const canvas = this.bModeCanvasRef?.nativeElement;
    const bMode = this.getBModeData();
    if (!canvas || !bMode) {
      this.bModeHoverInfo = null;
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const nd = bMode.depth_mm.length;
    const na = bMode.lateral_deg.length;
    if (nd < 2 || na < 2) {
      this.bModeHoverInfo = null;
      return;
    }

    const lateralRad = bMode.lateral_deg.map((deg) => (deg * Math.PI) / 180);
    const minTheta = Math.min(...lateralRad);
    const maxTheta = Math.max(...lateralRad);

    const cx = width * 0.5;
    const cy = height * 0.5;
    const pad = 8;
    const thetaAbs = Math.max(Math.abs(minTheta), Math.abs(maxTheta));
    const radiusByHeight = Math.max(10, height - 2 * pad);
    const radiusByWidth =
      thetaAbs > 1e-5
        ? Math.max(10, (width * 0.5 - pad) / Math.sin(thetaAbs))
        : Number.POSITIVE_INFINITY;
    const maxRadius = Math.max(10, Math.min(radiusByHeight, radiusByWidth));
    const originY = cy - 0.5 * maxRadius;

    const dx = x - cx;
    const dy = y - originY;
    const r = Math.hypot(dx, dy);
    const theta = Math.atan2(dx, dy);

    if (r > maxRadius || theta < minTheta || theta > maxTheta) {
      this.bModeHoverInfo = null;
      return;
    }

    const depthMax = bMode.depth_mm[nd - 1] ?? this.maxDepthMm;
    const depthMm = this.clampNumber(r / Math.max(maxRadius, 1e-6), 0, 1) * depthMax;

    const rowIdx = Math.round(this.clampNumber(r / Math.max(maxRadius, 1e-6), 0, 1) * (nd - 1));
    const thetaT = this.clampNumber((theta - minTheta) / Math.max(maxTheta - minTheta, 1e-6), 0, 1);
    const colIdx = Math.round(thetaT * (na - 1));
    const intensity = this.clampNumber(bMode.intensity[rowIdx]?.[colIdx] ?? 0, 0, 1);

    const tooltipPos = this.getTooltipPosition(x, y, width, height);
    this.bModeHoverInfo = {
      depthMm,
      angleDeg: (theta * 180) / Math.PI,
      intensity,
      tooltipX: tooltipPos.x,
      tooltipY: tooltipPos.y,
    };
  }

  onBModeMouseLeave(): void {
    this.bModeHoverInfo = null;
  }

  onDModeMouseMove(event: MouseEvent): void {
    const canvas = this.dModeCanvasRef?.nativeElement;
    const dMode = this.dopplerResult?.d_mode;
    if (!canvas || !dMode) {
      this.dModeHoverInfo = null;
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const nd = dMode.depth_mm.length;
    const na = dMode.lateral_deg.length;
    if (nd < 2 || na < 2) {
      this.dModeHoverInfo = null;
      return;
    }

    const lateralRad = dMode.lateral_deg.map((deg) => (deg * Math.PI) / 180);
    const minTheta = Math.min(...lateralRad);
    const maxTheta = Math.max(...lateralRad);

    const cx = width * 0.5;
    const cy = height * 0.5;
    const pad = 8;
    const thetaAbs = Math.max(Math.abs(minTheta), Math.abs(maxTheta));
    const radiusByHeight = Math.max(10, height - 2 * pad);
    const radiusByWidth =
      thetaAbs > 1e-5
        ? Math.max(10, (width * 0.5 - pad) / Math.sin(thetaAbs))
        : Number.POSITIVE_INFINITY;
    const maxRadius = Math.max(10, Math.min(radiusByHeight, radiusByWidth));
    const originY = cy - 0.5 * maxRadius;

    const dx = x - cx;
    const dy = y - originY;
    const r = Math.hypot(dx, dy);
    const theta = Math.atan2(dx, dy);

    if (r > maxRadius || theta < minTheta || theta > maxTheta) {
      this.dModeHoverInfo = null;
      return;
    }

    const depthMax = dMode.depth_mm[nd - 1] ?? this.maxDepthMm;
    const depthMm = this.clampNumber(r / Math.max(maxRadius, 1e-6), 0, 1) * depthMax;

    const rowIdx = Math.round(this.clampNumber(r / Math.max(maxRadius, 1e-6), 0, 1) * (nd - 1));
    const thetaT = this.clampNumber((theta - minTheta) / Math.max(maxTheta - minTheta, 1e-6), 0, 1);
    const colIdx = Math.round(thetaT * (na - 1));
    const velocityMps = dMode.velocity_mps[rowIdx]?.[colIdx] ?? 0;
    const confidence = this.clampNumber(dMode.confidence[rowIdx]?.[colIdx] ?? 0, 0, 1);

    const tooltipPos = this.getTooltipPosition(x, y, width, height);
    this.dModeHoverInfo = {
      depthMm,
      angleDeg: (theta * 180) / Math.PI,
      velocityMps,
      confidence,
      tooltipX: tooltipPos.x,
      tooltipY: tooltipPos.y,
    };
  }

  onDModeMouseLeave(): void {
    this.dModeHoverInfo = null;
  }

  onSectorWidthChanged(value: number): void {
    this.sectorWidthDeg = Math.round(this.clampNumber(value, 20, 120));
    this.refreshSteeringLimits();
    this.drawPhantom();
    this.queueSimulation();
  }

  onNumAnglesChanged(value: number): void {
    this.numAngles = Math.round(this.clampNumber(value, 8, 96));
    this.queueSimulation();
  }

  onDynamicRangeChanged(value: number): void {
    this.dynamicRangeDb = Math.round(this.clampNumber(value, 20, 80));
    this.queueSimulation();
  }

  onGateDepthChanged(value: number): void {
    this.gateDepthMm = this.clampNumber(value, 5, this.maxDepthMm);
    this.queueSimulation();
  }

  onGateWidthChanged(value: number): void {
    this.gateWidthMm = this.clampNumber(value, 2, 40);
    this.queueSimulation();
  }

  onVesselVelocityChanged(value: number): void {
    this.vesselVelocityMps = this.clampNumber(value, -2, 2);
    this.queueSimulation();
  }

  onVelocityScaleChanged(value: number): void {
    this.velocityScaleMps = this.clampNumber(value, 0.2, 3);
    this.queueSimulation();
  }

  onDopplerColorGainChanged(value: number): void {
    this.dopplerColorGain = this.clampNumber(value, 0.6, 3.5);
    this.drawDoppler();
  }

  onDopplerConfidenceChanged(value: number): void {
    this.dopplerMinConfidence = this.clampNumber(value, 0.0, 0.4);
    this.drawDoppler();
  }

  onDopplerVelocityThresholdChanged(value: number): void {
    this.dopplerVelocityThreshold = this.clampNumber(value, 0.0, 0.3);
    this.drawDoppler();
  }

  toggleWallMotionFilter(): void {
    this.wallMotionFilter = !this.wallMotionFilter;
    this.queueSimulation();
  }

  onTissueFieldChange(field: EditableTissueField, value: number): void {
    if (!this.selectedRegionId) {
      return;
    }

    const current = this.tissueOverrides[this.selectedRegionId] ?? {};
    const numeric = Number(value);

    const nextValue = this.clampTissueField(field, Number.isFinite(numeric) ? numeric : 0);
    this.tissueOverrides[this.selectedRegionId] = {
      ...current,
      [field]: nextValue,
    };

    this.drawPhantom();
    this.queueSimulation();
  }

  onTissueImpedanceChanged(value: number): void {
    const numeric = Number(value);
    const rayl = Number.isFinite(numeric) ? numeric * 1e6 : 0;
    this.onTissueFieldChange('impedance', rayl);
  }

  clearSelectedTissueOverride(): void {
    if (!this.selectedRegionId) {
      return;
    }
    delete this.tissueOverrides[this.selectedRegionId];
    this.tissueOverrides = { ...this.tissueOverrides };
    this.drawPhantom();
    this.queueSimulation();
  }

  resetAllTissueOverrides(): void {
    this.tissueOverrides = {};
    this.drawPhantom();
    this.queueSimulation();
  }

  onPhantomMouseMove(event: MouseEvent): void {
    const canvas = this.phantomCanvasRef?.nativeElement;
    if (!canvas || !this.phantomPayload) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    this.hoverScreen = { x, y };

    const world = this.canvasToWorld(x, y, rect.width, rect.height);
    this.phantomProjectionInfo = this.getPhantomProjectionInfo(world.x, world.y);

    if (this.isDraggingProbe) {
      const body = this.getBodyRegion();
      if (!body) {
        return;
      }

      const theta = Math.atan2(
        (world.y - body.cy) / Math.max(body.ry, 1e-6),
        (world.x - body.cx) / Math.max(body.rx, 1e-6)
      );
      this.probeAngleDeg = ((theta * 180) / Math.PI + 360) % 360;
      this.refreshSteeringLimits();
      this.drawPhantom();
      this.queueSimulation();
      return;
    }

    this.hoverRegion = this.resolveRegionAtWorld(world.x, world.y);
  }

  onPhantomMouseDown(event: MouseEvent): void {
    const canvas = this.phantomCanvasRef?.nativeElement;
    if (!canvas || !this.phantomPayload) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    const body = this.getBodyRegion();
    if (!body) {
      return;
    }

    const probe = this.getProbePoint(body);
    const probeCanvas = this.worldToCanvas(probe.x, probe.y, rect.width, rect.height);
    const dist = Math.hypot(px - probeCanvas.x, py - probeCanvas.y);

    if (dist <= 12) {
      this.isDraggingProbe = true;
      return;
    }

    const world = this.canvasToWorld(px, py, rect.width, rect.height);
    const region = this.resolveRegionAtWorld(world.x, world.y);
    this.selectedRegionId = region ? region.id : null;
    this.drawPhantom();
  }

  onPhantomMouseUp(): void {
    this.isDraggingProbe = false;
  }

  onPhantomMouseLeave(): void {
    this.isDraggingProbe = false;
    this.hoverRegion = null;
    this.phantomProjectionInfo = null;
  }

  private getPhantomProjectionInfo(worldX: number, worldY: number): {
    worldX: number;
    worldY: number;
    depthMm: number;
    angleDeg: number;
    axialMm: number;
    lateralMm: number;
    inSector: boolean;
    bLine: number | null;
    bSample: number | null;
    dLine: number | null;
    dSample: number | null;
  } | null {
    const body = this.getBodyRegion();
    if (!body) {
      return null;
    }

    const probe = this.getProbePoint(body);
    const beam = this.getBeamDirection(body, probe);
    const sectorRangeNorm = this.getDisplayedSectorRangeNorm();
    const displayedDepthMm = this.getDisplayedDepthMaxMm();
    if (sectorRangeNorm <= 1e-6 || displayedDepthMm <= 1e-6) {
      return null;
    }

    const dx = worldX - probe.x;
    const dy = worldY - probe.y;
    const axialNorm = dx * beam.x + dy * beam.y;
    const lateralNorm = dx * (-beam.y) + dy * beam.x;

    const axialMm = (axialNorm / sectorRangeNorm) * displayedDepthMm;
    const lateralMm = (lateralNorm / sectorRangeNorm) * displayedDepthMm;
    const angleDeg = (Math.atan2(lateralNorm, axialNorm) * 180) / Math.PI;
    const halfSectorDeg = this.clampNumber(this.sectorWidthDeg, 20, 120) * 0.5;
    const inSector = axialNorm >= 0 && axialNorm <= sectorRangeNorm && Math.abs(angleDeg) <= halfSectorDeg;

    const info = {
      worldX,
      worldY,
      depthMm: axialMm,
      angleDeg,
      axialMm,
      lateralMm,
      inSector,
      bLine: null as number | null,
      bSample: null as number | null,
      dLine: null as number | null,
      dSample: null as number | null,
    };

    const bMode = this.getBModeData();
    if (bMode && bMode.depth_mm.length > 1 && bMode.lateral_deg.length > 1) {
      const bDepthMax = bMode.depth_mm[bMode.depth_mm.length - 1] ?? displayedDepthMm;
      const bDepthT = this.clampNumber(axialMm / Math.max(bDepthMax, 1e-6), 0, 1);
      const bMinAngle = bMode.lateral_deg[0] ?? -halfSectorDeg;
      const bMaxAngle = bMode.lateral_deg[bMode.lateral_deg.length - 1] ?? halfSectorDeg;
      const bAngleT = this.clampNumber((angleDeg - bMinAngle) / Math.max(bMaxAngle - bMinAngle, 1e-6), 0, 1);
      info.bSample = Math.round(bDepthT * (bMode.depth_mm.length - 1));
      info.bLine = Math.round(bAngleT * (bMode.lateral_deg.length - 1));
    }

    const dMode = this.dopplerResult?.d_mode;
    if (dMode && dMode.depth_mm.length > 1 && dMode.lateral_deg.length > 1) {
      const dDepthMax = dMode.depth_mm[dMode.depth_mm.length - 1] ?? displayedDepthMm;
      const dDepthT = this.clampNumber(axialMm / Math.max(dDepthMax, 1e-6), 0, 1);
      const dMinAngle = dMode.lateral_deg[0] ?? -halfSectorDeg;
      const dMaxAngle = dMode.lateral_deg[dMode.lateral_deg.length - 1] ?? halfSectorDeg;
      const dAngleT = this.clampNumber((angleDeg - dMinAngle) / Math.max(dMaxAngle - dMinAngle, 1e-6), 0, 1);
      info.dSample = Math.round(dDepthT * (dMode.depth_mm.length - 1));
      info.dLine = Math.round(dAngleT * (dMode.lateral_deg.length - 1));
    }

    return info;
  }

  private queueSimulation(): void {
    if (!this.phantomPayload) {
      return;
    }

    if (this.state.isFrozen()) {
      this.pendingSimulationWhileFrozen = true;
      return;
    }

    this.pendingSimulationWhileFrozen = false;
    this.simulateTrigger$.next();
  }

  private buildSimulationPayload(modeOverride: UltrasoundMode): Record<string, unknown> {
    return {
      mode: modeOverride,
      frequency_mhz: this.frequencyMhz,
      snr: this.snr,
      window_type: this.windowType,
      steering_angle_deg: this.steeringAngleDeg,
      probe_angle_deg: this.probeAngleDeg,
      pulse_amplitude: this.pulseAmplitude,
      pulse_cycles: this.pulseCycles,
      max_depth_mm: this.maxDepthMm,
      num_samples: this.numSamples,
      sector_width_deg: this.sectorWidthDeg,
      num_angles: this.numAngles,
      dynamic_range_db: this.dynamicRangeDb,
      gate_depth_mm: this.gateDepthMm,
      gate_width_mm: this.gateWidthMm,
      vessel_velocity_mps: this.vesselVelocityMps,
      velocity_scale_mps: this.velocityScaleMps,
      wall_motion_filter: this.wallMotionFilter,
      tissue_overrides: this.tissueOverrides,
    };
  }

  private drawAllPanels(): void {
    this.drawAMode();
    this.drawBMode();
    this.drawDoppler();
  }

  private getBModeData(): BModePayload | null {
    const dMode = this.dopplerResult?.d_mode;
    if (dMode) {
      return {
        depth_mm: dMode.depth_mm,
        lateral_deg: dMode.lateral_deg,
        intensity: dMode.b_intensity,
      };
    }

    return this.simulateResult?.b_mode ?? null;
  }

  private getRenderedRegions(): TissueRegion[] {
    if (!this.phantomPayload) {
      return [];
    }

    return this.phantomPayload.regions.map((region) => {
      const override = this.tissueOverrides[region.id];
      return {
        ...region,
        ...override,
      };
    });
  }

  private getBodyRegion(): TissueRegion | null {
    const regions = this.getRenderedRegions();
    const bodyId = this.phantomPayload?.surface_region_id;
    if (!bodyId) {
      return null;
    }
    const body = regions.find((region) => region.id === bodyId);
    return body ?? null;
  }

  private getProbePoint(body: TissueRegion): { x: number; y: number } {
    const t = (this.probeAngleDeg * Math.PI) / 180;
    const x = body.cx + body.rx * Math.cos(t);
    const y = body.cy + body.ry * Math.sin(t);
    return { x, y };
  }

  getPeakMeaning(peak: AModePeak): string {
    if (peak.from_label && peak.to_label) {
      return `${peak.from_label} -> ${peak.to_label}`;
    }
    return 'Local impedance transition';
  }

  private getPhantomBounds(): { minX: number; maxX: number; minY: number; maxY: number } {
    const regions = this.getRenderedRegions();
    if (regions.length === 0) {
      return { minX: -1, maxX: 1, minY: -1, maxY: 1 };
    }

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const region of regions) {
      const theta = (region.angle_deg * Math.PI) / 180;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const rxProj = Math.sqrt((region.rx * c) ** 2 + (region.ry * s) ** 2);
      const ryProj = Math.sqrt((region.rx * s) ** 2 + (region.ry * c) ** 2);

      minX = Math.min(minX, region.cx - rxProj);
      maxX = Math.max(maxX, region.cx + rxProj);
      minY = Math.min(minY, region.cy - ryProj);
      maxY = Math.max(maxY, region.cy + ryProj);
    }

    return { minX, maxX, minY, maxY };
  }

  private getViewport(
    width: number,
    height: number
  ): { scaleX: number; scaleY: number; centerX: number; centerY: number; canvasCenterX: number; canvasCenterY: number } {
    const safeW = Math.max(width, 1);
    const safeH = Math.max(height, 1);

    const bounds = this.getPhantomBounds();
    const boundsW = Math.max(bounds.maxX - bounds.minX, 1e-6);
    const boundsH = Math.max(bounds.maxY - bounds.minY, 1e-6);

    const paddingPx = 7;
    const availableW = Math.max(safeW - 2 * paddingPx, 1);
    const availableH = Math.max(safeH - 2 * paddingPx, 1);

    const deformX = 1.0;
    const deformY = 1.0;
    const fitScale = Math.min(
      availableW / (boundsW * deformX),
      availableH / (boundsH * deformY)
    );

    const centerX = 0.5 * (bounds.minX + bounds.maxX);
    const centerY = 0.5 * (bounds.minY + bounds.maxY);

    return {
      scaleX: Math.max(fitScale * deformX, 1e-3),
      scaleY: Math.max(fitScale * deformY, 1e-3),
      centerX,
      centerY,
      canvasCenterX: safeW * 0.5,
      canvasCenterY: safeH * 0.5,
    };
  }

  private getBeamDirection(body: TissueRegion, probe: { x: number; y: number }): { x: number; y: number } {
    return this.getBeamDirectionForSteering(body, probe, this.steeringAngleDeg);
  }

  private getBeamDirectionForSteering(
    body: TissueRegion,
    probe: { x: number; y: number },
    steeringAngleDeg: number
  ): { x: number; y: number } {
    const nx = -(probe.x - body.cx) / (body.rx * body.rx + 1e-12);
    const ny = -(probe.y - body.cy) / (body.ry * body.ry + 1e-12);

    const nNorm = Math.hypot(nx, ny) + 1e-12;
    const nux = nx / nNorm;
    const nuy = ny / nNorm;

    const angle = (steeringAngleDeg * Math.PI) / 180;
    const rx = Math.cos(angle) * nux - Math.sin(angle) * nuy;
    const ry = Math.sin(angle) * nux + Math.cos(angle) * nuy;
    const rNorm = Math.hypot(rx, ry) + 1e-12;

    return { x: rx / rNorm, y: ry / rNorm };
  }

  private getDisplayedSectorRangeNorm(): number {
    const displayedDepthMm = this.getDisplayedDepthMaxMm();
    const refDepthMm = Math.max(
      this.simulateResult?.debug.max_depth_mm ?? 0,
      this.dopplerResult?.debug.max_depth_mm ?? 0,
      this.maxDepthMm,
      1
    );

    const depthRatio = this.clampNumber(displayedDepthMm / refDepthMm, 0.1, 1.2);
    return this.backendDepthNorm * depthRatio;
  }

  private getDisplayedDepthMaxMm(): number {
    const depthCandidates: number[] = [];
    const bMode = this.getBModeData();
    const dMode = this.dopplerResult?.d_mode;

    const bDepth = bMode?.depth_mm?.[bMode.depth_mm.length - 1];
    if (Number.isFinite(bDepth)) {
      depthCandidates.push(bDepth as number);
    }

    const dDepth = dMode?.depth_mm?.[dMode.depth_mm.length - 1];
    if (Number.isFinite(dDepth)) {
      depthCandidates.push(dDepth as number);
    }

    if (depthCandidates.length === 0) {
      depthCandidates.push(this.maxDepthMm);
    }

    return Math.max(...depthCandidates);
  }

  get steeringOutOfPhantom(): boolean {
    const body = this.getBodyRegion();
    if (!body) {
      return false;
    }

    const probe = this.getProbePoint(body);
    const sectorWidthDeg = this.clampNumber(this.sectorWidthDeg, 20, 120);
    const halfSectorDeg = sectorWidthDeg * 0.5;
    const startSamples = Math.max(5, Math.ceil(sectorWidthDeg / 12));
    const nearCheck = [0.06, 0.12, 0.2];

    for (let ai = 0; ai < startSamples; ai++) {
      const t = startSamples === 1 ? 0.5 : ai / (startSamples - 1);
      const raySteering = this.steeringAngleDeg - halfSectorDeg + t * sectorWidthDeg;
      const ray = this.getBeamDirectionForSteering(body, probe, raySteering);
      const insideSamples = nearCheck.filter((step) =>
        this.isPointInRegion(probe.x + ray.x * step, probe.y + ray.y * step, body)
      ).length;

      if (insideSamples < 2) {
        return true;
      }
    }

    return false;
  }

  private refreshSteeringLimits(): void {
    const halfSectorDeg = 0.5 * this.clampNumber(this.sectorWidthDeg, 20, 120);
    const steeringLimit = Math.max(0, SECTOR_EDGE_LIMIT_DEG - halfSectorDeg);
    this.steeringMinDeg = -steeringLimit;
    this.steeringMaxDeg = steeringLimit;
    this.steeringAngleDeg = this.clampSteeringAngle(this.steeringAngleDeg);
  }

  private clampSteeringAngle(value: number): number {
    return this.clampNumber(value, this.steeringMinDeg, this.steeringMaxDeg);
  }

  private drawPhantom(): void {
    if (!this.isViewReady || !this.phantomCanvasRef || !this.phantomPayload) {
      return;
    }

    const canvas = this.phantomCanvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, 'rgba(8, 15, 28, 0.95)');
    gradient.addColorStop(1, 'rgba(8, 12, 24, 1)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    const viewport = this.getViewport(width, height);
    this.drawPhantomGrid(ctx, width, height, viewport);

    const regions = this.getRenderedRegions();

    for (const region of regions) {
      const center = this.worldToCanvas(region.cx, region.cy, width, height);
      const rx = region.rx * viewport.scaleX;
      const ry = region.ry * viewport.scaleY;
      const angle = (-region.angle_deg * Math.PI) / 180;

      const alpha = this.clampNumber(0.12 + region.echogenicity * 0.55, 0.1, 0.85);
      ctx.fillStyle = this.hexToRgba(region.color, alpha);

      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, angle, 0, Math.PI * 2);
      ctx.fill();

      const isSelected = this.selectedRegionId === region.id;
      const isHover = this.hoverRegion?.id === region.id;

      if (isSelected || isHover) {
        ctx.strokeStyle = isSelected ? 'rgba(0, 255, 157, 0.95)' : 'rgba(0, 212, 255, 0.95)';
        ctx.lineWidth = isSelected ? 2.4 : 1.5;
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, rx, ry, angle, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    const body = this.getBodyRegion();
    if (!body) {
      return;
    }

    const probe = this.getProbePoint(body);
    const beam = this.getBeamDirection(body, probe);
    const beamAngle = Math.atan2(beam.y, beam.x);
    const halfSectorAngle = (this.clampNumber(this.sectorWidthDeg, 20, 120) * Math.PI) / 360;
    const sectorRangeNorm = this.getDisplayedSectorRangeNorm();

    const probeCanvas = this.worldToCanvas(probe.x, probe.y, width, height);

    ctx.fillStyle = 'rgba(0, 212, 255, 0.12)';
    ctx.beginPath();
    ctx.moveTo(probeCanvas.x, probeCanvas.y);

    const samples = 44;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const theta = beamAngle - halfSectorAngle + t * (2 * halfSectorAngle);
      const sx = probe.x + Math.cos(theta) * sectorRangeNorm;
      const sy = probe.y + Math.sin(theta) * sectorRangeNorm;
      const point = this.worldToCanvas(sx, sy, width, height);
      ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 212, 255, 0.72)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    const leftEdge = this.worldToCanvas(
      probe.x + Math.cos(beamAngle - halfSectorAngle) * sectorRangeNorm,
      probe.y + Math.sin(beamAngle - halfSectorAngle) * sectorRangeNorm,
      width,
      height
    );
    const rightEdge = this.worldToCanvas(
      probe.x + Math.cos(beamAngle + halfSectorAngle) * sectorRangeNorm,
      probe.y + Math.sin(beamAngle + halfSectorAngle) * sectorRangeNorm,
      width,
      height
    );
    ctx.moveTo(probeCanvas.x, probeCanvas.y);
    ctx.lineTo(leftEdge.x, leftEdge.y);
    ctx.moveTo(probeCanvas.x, probeCanvas.y);
    ctx.lineTo(rightEdge.x, rightEdge.y);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(0, 212, 255, 0.28)';
    ctx.lineWidth = 1;
    for (let i = -2; i <= 2; i++) {
      const t = i / 2;
      const theta = beamAngle + t * halfSectorAngle * 0.82;
      const point = this.worldToCanvas(
        probe.x + Math.cos(theta) * sectorRangeNorm,
        probe.y + Math.sin(theta) * sectorRangeNorm,
        width,
        height
      );
      ctx.beginPath();
      ctx.moveTo(probeCanvas.x, probeCanvas.y);
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
    }

    this.drawPhantomSectorReference(
      ctx,
      probe,
      probeCanvas,
      beamAngle,
      halfSectorAngle,
      sectorRangeNorm,
      this.getDisplayedDepthMaxMm(),
      width,
      height
    );

    const probeFanRadius = 14;
    const probeCanvasAngle = -beamAngle;
    ctx.fillStyle = 'rgba(0, 212, 255, 0.95)';
    ctx.beginPath();
    ctx.moveTo(probeCanvas.x, probeCanvas.y);
    ctx.arc(
      probeCanvas.x,
      probeCanvas.y,
      probeFanRadius,
      probeCanvasAngle - halfSectorAngle * 0.72,
      probeCanvasAngle + halfSectorAngle * 0.72
    );
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(probeCanvas.x, probeCanvas.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 212, 255, 0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  private drawAMode(): void {
    if (!this.isViewReady || !this.aModeCanvasRef) {
      return;
    }

    const canvas = this.aModeCanvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = 'rgba(8, 12, 24, 1)';
    ctx.fillRect(0, 0, width, height);

    const layout = this.getAModePlotLayout(width, height);
    const left = layout.left;
    const right = layout.right;
    const top = layout.top;
    const bottom = layout.bottom;
    const plotWidth = layout.plotWidth;
    const plotHeight = layout.plotHeight;

    ctx.strokeStyle = 'rgba(0, 212, 255, 0.12)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = top + (i / 4) * plotHeight;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }

    for (let i = 0; i <= 4; i++) {
      const x = left + (i / 4) * plotWidth;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(136, 153, 187, 0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(left, bottom);
    ctx.lineTo(right, bottom);
    ctx.stroke();

    const aMode = this.simulateResult?.a_mode;
    if (!aMode) {
      ctx.fillStyle = 'rgba(136, 153, 187, 0.85)';
      ctx.font = '12px Inter';
      ctx.fillText('Waiting for A-mode data...', left + 8, top + 18);
      return;
    }

    const yData = this.showEnvelope ? aMode.amplitude : aMode.rf;
    const n = yData.length;
    const depthMax = Math.max(aMode.depth_mm[n - 1] ?? this.maxDepthMm, 1);

    if (n < 2) {
      return;
    }

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const x = left + t * plotWidth;

      let y: number;
      if (this.showEnvelope) {
        y = bottom - this.clampNumber(yData[i], 0, 1) * plotHeight;
      } else {
        const norm = this.clampNumber((yData[i] + 1) * 0.5, 0, 1);
        y = bottom - norm * plotHeight;
      }

      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }

    if (this.showEnvelope) {
      ctx.strokeStyle = 'rgba(0, 255, 157, 0.95)';
      ctx.shadowColor = 'rgba(0, 255, 157, 0.35)';
    } else {
      ctx.strokeStyle = 'rgba(0, 212, 255, 0.95)';
      ctx.shadowColor = 'rgba(0, 212, 255, 0.35)';
    }
    ctx.shadowBlur = 8;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    if (this.showEnvelope) {
      ctx.fillStyle = 'rgba(0, 255, 157, 0.9)';
      for (const peak of aMode.peaks) {
        const t = this.clampNumber(peak.depth_mm / depthMax, 0, 1);
        const x = left + t * plotWidth;
        const y = bottom - this.clampNumber(peak.magnitude, 0, 1) * plotHeight;
        const isHovered = this.aModeHoverPeak === peak;

        ctx.beginPath();
        ctx.arc(x, y, isHovered ? 4.2 : 2.5, 0, Math.PI * 2);
        ctx.fill();

        if (isHovered) {
          ctx.strokeStyle = 'rgba(240, 252, 255, 0.95)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }
    }

    ctx.fillStyle = 'rgba(136, 153, 187, 0.9)';
    ctx.font = '10px Inter';
    ctx.fillText('0 mm', left - 4, bottom + 13);
    ctx.fillText(`${Math.round(depthMax)} mm`, right - 44, bottom + 13);

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(136, 153, 187, 0.9)';
    ctx.fillText('Depth (mm)', left + plotWidth * 0.5, height - 8);
    ctx.textAlign = 'start';

    const yAxisLabel = this.showEnvelope ? 'Envelope Amplitude (a.u.)' : 'RF Amplitude (a.u.)';
    ctx.save();
    ctx.translate(layout.yLabelX, top + plotHeight / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(yAxisLabel, 0, 0);
    ctx.restore();
  }

  private drawBMode(): void {
    if (!this.isViewReady || !this.bModeCanvasRef) {
      return;
    }

    const canvas = this.bModeCanvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;
    const physW = Math.max(1, Math.floor(width * dpr));
    const physH = Math.max(1, Math.floor(height * dpr));

    canvas.width = physW;
    canvas.height = physH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = 'rgba(8, 12, 24, 1)';
    ctx.fillRect(0, 0, width, height);

    const bMode = this.getBModeData();
    if (!bMode) {
      ctx.fillStyle = 'rgba(136, 153, 187, 0.85)';
      ctx.font = '12px Inter';
      ctx.fillText('Waiting for B-mode data...', 16, 24);
      return;
    }

    const nd = bMode.depth_mm.length;
    const na = bMode.lateral_deg.length;
    if (nd < 2 || na < 2) {
      return;
    }

    const cx = physW * 0.5;
    const cy = physH * 0.5;
    const lateralRad = bMode.lateral_deg.map((deg) => (deg * Math.PI) / 180);

    const pad = 8;
    const maxTheta = lateralRad.reduce((a, b) => Math.abs(b) > a ? Math.abs(b) : a, 0);
    const radiusByHeight = Math.max(10, physH - 2 * pad * dpr);
    const radiusByWidth =
      maxTheta > 1e-5
        ? Math.max(10, (physW * 0.5 - pad * dpr) / Math.sin(maxTheta))
        : Number.POSITIVE_INFINITY;
    const maxRadius = Math.max(10, Math.min(radiusByHeight, radiusByWidth));
    const originY = cy - 0.5 * maxRadius;

    const radiusStep = maxRadius / Math.max(nd - 1, 1);
    const px = Math.max(1, Math.floor(radiusStep) + 1);
    const imageData = ctx.createImageData(physW, physH);
    const pixels = imageData.data;
    for (let idx = 0; idx < pixels.length; idx += 4) {
      pixels[idx] = 8;
      pixels[idx + 1] = 12;
      pixels[idx + 2] = 24;
      pixels[idx + 3] = 255;
    }

    for (let i = 0; i < nd; i++) {
      const r = i * radiusStep;
      const row = bMode.intensity[i] ?? [];
      for (let j = 0; j < na; j++) {
        const v = this.clampNumber(row[j] ?? 0, 0, 1);
        const g = Math.round(v * 255);
        const a = Math.round(this.clampNumber(0.25 + 0.95 * v, 0, 1) * 255);

        const theta = lateralRad[j];
        const x = Math.round(cx + r * Math.sin(theta));
        const y = Math.round(originY + r * Math.cos(theta));
        if (x < 0 || x >= physW || y < 0 || y >= physH) {
          continue;
        }

        this.writeImageBlock(pixels, physW, physH, x, y, px, g, g, g, a);
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(imageData, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cssCx = width * 0.5;
    const cssCy = height * 0.5;
    const cssRadiusByHeight = Math.max(10, height - 2 * pad);
    const cssRadiusByWidth =
      maxTheta > 1e-5
        ? Math.max(10, (width * 0.5 - pad) / Math.sin(maxTheta))
        : Number.POSITIVE_INFINITY;
    const cssMaxRadius = Math.max(10, Math.min(cssRadiusByHeight, cssRadiusByWidth));
    const cssOriginY = cssCy - 0.5 * cssMaxRadius;
    const depthMax = bMode.depth_mm[bMode.depth_mm.length - 1] ?? this.maxDepthMm;

    this.drawSectorGrid(ctx, cssCx, cssOriginY, cssMaxRadius, lateralRad, depthMax, {
      lineColor: 'rgba(0, 212, 255, 0.2)',
      axisColor: 'rgba(0, 212, 255, 0.35)',
      labelColor: 'rgba(180, 198, 230, 0.8)',
    });

    ctx.strokeStyle = 'rgba(0, 212, 255, 0.45)';
    ctx.lineWidth = 1;
    for (const deg of [-0.5 * this.sectorWidthDeg, 0, 0.5 * this.sectorWidthDeg]) {
      const t = (deg * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(cssCx, cssOriginY);
      ctx.lineTo(cssCx + cssMaxRadius * Math.sin(t), cssOriginY + cssMaxRadius * Math.cos(t));
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(0, 212, 255, 0.3)';
    ctx.beginPath();
    ctx.arc(
      cssCx,
      cssOriginY,
      cssMaxRadius,
      Math.PI * 0.5 - lateralRad[lateralRad.length - 1],
      Math.PI * 0.5 - lateralRad[0]
    );
    ctx.stroke();

    ctx.fillStyle = 'rgba(136, 153, 187, 0.9)';
    ctx.font = '10px Inter';
    ctx.fillText(`Depth 0-${Math.round(depthMax)} mm`, 12, height - 8);
  }

  private drawDoppler(): void {
    if (!this.isViewReady || !this.dModeCanvasRef) {
      return;
    }

    const canvas = this.dModeCanvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;
    const physW = Math.max(1, Math.floor(width * dpr));
    const physH = Math.max(1, Math.floor(height * dpr));

    canvas.width = physW;
    canvas.height = physH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = 'rgba(8, 12, 24, 1)';
    ctx.fillRect(0, 0, width, height);

    const dMode = this.dopplerResult?.d_mode;
    if (!dMode) {
      ctx.fillStyle = 'rgba(136, 153, 187, 0.85)';
      ctx.font = '12px Inter';
      ctx.fillText('Waiting for Doppler data...', 16, 24);
      return;
    }

    const nd = dMode.depth_mm.length;
    const na = dMode.lateral_deg.length;
    if (nd < 2 || na < 2) {
      return;
    }

    const cx = physW * 0.5;
    const cy = physH * 0.5;
    const lateralRad = dMode.lateral_deg.map((deg) => (deg * Math.PI) / 180);

    const pad = 8;
    const maxTheta = lateralRad.reduce((a, b) => Math.abs(b) > a ? Math.abs(b) : a, 0);
    const radiusByHeight = Math.max(10, physH - 2 * pad * dpr);
    const radiusByWidth =
      maxTheta > 1e-5
        ? Math.max(10, (physW * 0.5 - pad * dpr) / Math.sin(maxTheta))
        : Number.POSITIVE_INFINITY;
    const maxRadius = Math.max(10, Math.min(radiusByHeight, radiusByWidth));
    const originY = cy - 0.5 * maxRadius;

    const radiusStep = maxRadius / Math.max(nd - 1, 1);
    const px = Math.max(1, Math.floor(radiusStep) + 1);
    const imageData = ctx.createImageData(physW, physH);
    const pixels = imageData.data;
    for (let idx = 0; idx < pixels.length; idx += 4) {
      pixels[idx] = 8;
      pixels[idx + 1] = 12;
      pixels[idx + 2] = 24;
      pixels[idx + 3] = 255;
    }

    for (let i = 0; i < nd; i++) {
      const r = i * radiusStep;
      const grayRow = dMode.b_intensity[i] ?? [];
      const velRow = dMode.color_velocity[i] ?? [];
      const confRow = dMode.confidence[i] ?? [];

      for (let j = 0; j < na; j++) {
        const theta = lateralRad[j];
        const x = Math.round(cx + r * Math.sin(theta));
        const y = Math.round(originY + r * Math.cos(theta));
        if (x < 0 || x >= physW || y < 0 || y >= physH) {
          continue;
        }

        const gNorm = this.clampNumber(grayRow[j] ?? 0, 0, 1);
        const g = Math.round(gNorm * 220);
        this.writeImageBlock(pixels, physW, physH, x, y, px, g, g, g, 204);

        const vNorm = this.clampNumber((velRow[j] ?? 0) * this.dopplerColorGain, -1, 1);
        const conf = this.clampNumber((confRow[j] ?? 0) * this.dopplerColorGain, 0, 1);
        if (Math.abs(vNorm) < this.dopplerVelocityThreshold || conf < this.dopplerMinConfidence) {
          continue;
        }

        const alpha = Math.round(this.clampNumber(0.08 + conf * 0.92, 0, 1) * 255);
        if (vNorm >= 0) {
          this.writeImageBlock(
            pixels,
            physW,
            physH,
            x,
            y,
            px,
            Math.round(165 + 90 * Math.abs(vNorm)),
            Math.round(16 + 78 * (1 - Math.abs(vNorm))),
            30,
            alpha
          );
        } else {
          this.writeImageBlock(
            pixels,
            physW,
            physH,
            x,
            y,
            px,
            20,
            Math.round(34 + 88 * (1 - Math.abs(vNorm))),
            Math.round(165 + 90 * Math.abs(vNorm)),
            alpha
          );
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(imageData, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cssCx = width * 0.5;
    const cssCy = height * 0.5;
    const cssRadiusByHeight = Math.max(10, height - 2 * pad);
    const cssRadiusByWidth =
      maxTheta > 1e-5
        ? Math.max(10, (width * 0.5 - pad) / Math.sin(maxTheta))
        : Number.POSITIVE_INFINITY;
    const cssMaxRadius = Math.max(10, Math.min(cssRadiusByHeight, cssRadiusByWidth));
    const cssOriginY = cssCy - 0.5 * cssMaxRadius;
    const depthMax = dMode.depth_mm[dMode.depth_mm.length - 1] ?? this.maxDepthMm;

    this.drawSectorGrid(ctx, cssCx, cssOriginY, cssMaxRadius, lateralRad, depthMax, {
      lineColor: 'rgba(0, 212, 255, 0.18)',
      axisColor: 'rgba(0, 212, 255, 0.32)',
      labelColor: 'rgba(180, 198, 230, 0.8)',
    });

    const gateDepth = dMode.metadata?.gate_depth_mm ?? this.gateDepthMm;
    const gateWidth = dMode.metadata?.gate_width_mm ?? this.gateWidthMm;

    const gateR = this.clampNumber(gateDepth / Math.max(depthMax, 1), 0, 1) * cssMaxRadius;
    const gateHalf = this.clampNumber((0.5 * gateWidth) / Math.max(depthMax, 1), 0, 1) * cssMaxRadius;

    ctx.strokeStyle = 'rgba(255, 230, 120, 0.9)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(
      cssCx,
      cssOriginY,
      Math.max(4, gateR - gateHalf),
      Math.PI * 0.5 - lateralRad[lateralRad.length - 1],
      Math.PI * 0.5 - lateralRad[0]
    );
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(
      cssCx,
      cssOriginY,
      Math.min(cssMaxRadius, gateR + gateHalf),
      Math.PI * 0.5 - lateralRad[lateralRad.length - 1],
      Math.PI * 0.5 - lateralRad[0]
    );
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(136, 153, 187, 0.9)';
    ctx.font = '10px Inter';
    const maxVel = dMode.metadata?.max_velocity_mps ?? this.velocityScaleMps;
    ctx.fillText(`Velocity range ±${maxVel.toFixed(2)} m/s`, 12, height - 8);
  }

  private resolveRegionAtWorld(x: number, y: number): TissueRegion | null {
    const regions = this.getRenderedRegions();

    for (let idx = regions.length - 1; idx >= 0; idx--) {
      const region = regions[idx];
      if (this.isPointInRegion(x, y, region)) {
        return region;
      }
    }

    return null;
  }

  private isPointInRegion(x: number, y: number, region: TissueRegion): boolean {
    const angle = (region.angle_deg * Math.PI) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const dx = x - region.cx;
    const dy = y - region.cy;

    const xr = c * dx + s * dy;
    const yr = -s * dx + c * dy;

    if (region.rx <= 0 || region.ry <= 0) {
      return false;
    }

    return (xr * xr) / (region.rx * region.rx) + (yr * yr) / (region.ry * region.ry) <= 1;
  }

  private worldToCanvas(x: number, y: number, width: number, height: number): { x: number; y: number } {
    const viewport = this.getViewport(width, height);
    return {
      x: viewport.canvasCenterX + (x - viewport.centerX) * viewport.scaleX,
      y: viewport.canvasCenterY - (y - viewport.centerY) * viewport.scaleY,
    };
  }

  private canvasToWorld(x: number, y: number, width: number, height: number): { x: number; y: number } {
    const viewport = this.getViewport(width, height);
    const clampedX = this.clampNumber(x, 0, width);
    const clampedY = this.clampNumber(y, 0, height);
    return {
      x: ((clampedX - viewport.canvasCenterX) / Math.max(viewport.scaleX, 1e-6)) + viewport.centerX,
      y: ((viewport.canvasCenterY - clampedY) / Math.max(viewport.scaleY, 1e-6)) + viewport.centerY,
    };
  }

  private clampTissueField(field: EditableTissueField, value: number): number {
    switch (field) {
      case 'echogenicity':
        return this.clampNumber(value, 0.01, 1.0);
      case 'sound_speed':
        return this.clampNumber(value, 1300, 2000);
      case 'impedance':
        return this.clampNumber(value, 1.2e6, 100.0e6);
      case 'attenuation_db_cm_mhz':
        return this.clampNumber(value, 0.01, 2.5);
    }
  }

  private clampNumber(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  }

  private writeImageBlock(
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
    centerX: number,
    centerY: number,
    size: number,
    r: number,
    g: number,
    b: number,
    a: number
  ): void {
    const half = Math.max(0, Math.floor(size / 2));
    const startX = Math.max(0, centerX - half);
    const endX = Math.min(width - 1, centerX + half);
    const startY = Math.max(0, centerY - half);
    const endY = Math.min(height - 1, centerY + half);

    for (let y = startY; y <= endY; y++) {
      const rowOffset = y * width;
      for (let x = startX; x <= endX; x++) {
        const idx = (rowOffset + x) * 4;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
        pixels[idx + 3] = Math.max(pixels[idx + 3], a);
      }
    }
  }

  private getTooltipPosition(x: number, y: number, width: number, height: number): { x: number; y: number } {
    const tooltipWidth = 170;
    const tooltipHeight = 54;

    const posX = this.clampNumber(x + 10, 6, Math.max(6, width - tooltipWidth));
    const preferAbove = y > 42;
    const rawY = preferAbove ? y - 34 : y + 12;
    const posY = this.clampNumber(rawY, 6, Math.max(6, height - tooltipHeight));

    return { x: posX, y: posY };
  }

  private getAModePlotLayout(width: number, height: number): {
    left: number;
    right: number;
    top: number;
    bottom: number;
    plotWidth: number;
    plotHeight: number;
    yLabelX: number;
  } {
    const left = 54;
    const right = Math.max(left + 50, width - 14);
    const top = 12;
    const bottom = Math.max(top + 50, height - 28);
    const plotWidth = Math.max(1, right - left);
    const plotHeight = Math.max(1, bottom - top);

    return {
      left,
      right,
      top,
      bottom,
      plotWidth,
      plotHeight,
      yLabelX: left - 23,
    };
  }

  private drawPhantomGrid(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    viewport: { scaleX: number; scaleY: number; centerX: number; centerY: number; canvasCenterX: number; canvasCenterY: number }
  ): void {
    const bounds = this.getPhantomBounds();
    const minorStep = 0.2;
    const majorStep = 0.4;
    const minX = Math.floor(bounds.minX / minorStep) * minorStep;
    const maxX = Math.ceil(bounds.maxX / minorStep) * minorStep;
    const minY = Math.floor(bounds.minY / minorStep) * minorStep;
    const maxY = Math.ceil(bounds.maxY / minorStep) * minorStep;

    const toCanvasX = (x: number) => viewport.canvasCenterX + (x - viewport.centerX) * viewport.scaleX;
    const toCanvasY = (y: number) => viewport.canvasCenterY - (y - viewport.centerY) * viewport.scaleY;
    const isMajorTick = (value: number) => Math.abs(Math.round(value / majorStep) * majorStep - value) < 1e-6;

    const majorXCount = Math.max(1, Math.floor((maxX - minX) / majorStep));
    const majorYCount = Math.max(1, Math.floor((maxY - minY) / majorStep));
    const labelEveryX = Math.max(1, Math.ceil((majorXCount * 44) / Math.max(width - 36, 1)));
    const labelEveryY = Math.max(1, Math.ceil((majorYCount * 28) / Math.max(height - 28, 1)));

    ctx.save();
    ctx.lineWidth = 1;
    let majorIndexX = 0;

    for (let x = minX; x <= maxX + 1e-6; x += minorStep) {
      const px = toCanvasX(x);
      const nearAxis = Math.abs(x) < minorStep * 0.5;
      const major = isMajorTick(x);
      ctx.strokeStyle = nearAxis
        ? 'rgba(0, 212, 255, 0.24)'
        : major
          ? 'rgba(0, 212, 255, 0.13)'
          : 'rgba(0, 212, 255, 0.07)';
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
      ctx.stroke();

      if (major && !nearAxis) {
        if (majorIndexX % labelEveryX === 0 && px > 18 && px < width - 18) {
          ctx.fillStyle = 'rgba(180, 198, 230, 0.68)';
          ctx.font = '10px Inter';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(x.toFixed(1), px, height - 14);
        }
        majorIndexX++;
      }
    }

    let majorIndexY = 0;

    for (let y = minY; y <= maxY + 1e-6; y += minorStep) {
      const py = toCanvasY(y);
      const nearAxis = Math.abs(y) < minorStep * 0.5;
      const major = isMajorTick(y);
      ctx.strokeStyle = nearAxis
        ? 'rgba(0, 212, 255, 0.24)'
        : major
          ? 'rgba(0, 212, 255, 0.13)'
          : 'rgba(0, 212, 255, 0.07)';
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
      ctx.stroke();

      if (major && !nearAxis) {
        if (majorIndexY % labelEveryY === 0 && py > 14 && py < height - 18) {
          ctx.fillStyle = 'rgba(180, 198, 230, 0.68)';
          ctx.font = '10px Inter';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(y.toFixed(1), 4, py);
        }
        majorIndexY++;
      }
    }

    ctx.fillStyle = 'rgba(180, 198, 230, 0.7)';
    ctx.font = '10px Inter';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('x', width - 12, toCanvasY(0) + 4);
    ctx.fillText('y', toCanvasX(0) + 4, 4);
    ctx.restore();
  }

  private drawPhantomSectorReference(
    ctx: CanvasRenderingContext2D,
    probeWorld: { x: number; y: number },
    probeCanvas: { x: number; y: number },
    beamAngle: number,
    halfSectorAngle: number,
    sectorRangeNorm: number,
    depthMaxMm: number,
    width: number,
    height: number
  ): void {
    const ringCount = 4;
    const minDepthLabelSpacingPx = 26;
    const minAngleLabelSpacingPx = 44;

    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0, 212, 255, 0.22)';
    ctx.fillStyle = 'rgba(180, 198, 230, 0.78)';
    ctx.font = '10px Inter';

    const ringSpacingPx = Math.max(1, this.worldToCanvas(
      probeWorld.x + sectorRangeNorm / ringCount,
      probeWorld.y,
      width,
      height
    ).x - this.worldToCanvas(probeWorld.x, probeWorld.y, width, height).x);
    const labelDepthEvery = Math.max(1, Math.ceil(minDepthLabelSpacingPx / Math.max(Math.abs(ringSpacingPx), 1)));

    for (let i = 1; i <= ringCount; i++) {
      const t = i / ringCount;
      const rNorm = sectorRangeNorm * t;

      ctx.beginPath();
      const arcSamples = 28;
      for (let s = 0; s <= arcSamples; s++) {
        const f = s / arcSamples;
        const theta = beamAngle - halfSectorAngle + f * (2 * halfSectorAngle);
        const wx = probeWorld.x + Math.cos(theta) * rNorm;
        const wy = probeWorld.y + Math.sin(theta) * rNorm;
        const pt = this.worldToCanvas(wx, wy, width, height);
        if (s === 0) {
          ctx.moveTo(pt.x, pt.y);
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      }
      ctx.stroke();

      if (i % labelDepthEvery === 0 || i === ringCount) {
        const labelTheta = beamAngle + 0.85 * halfSectorAngle;
        const labelW = {
          x: probeWorld.x + Math.cos(labelTheta) * rNorm,
          y: probeWorld.y + Math.sin(labelTheta) * rNorm,
        };
        const labelPt = this.worldToCanvas(labelW.x, labelW.y, width, height);
        const depthLabel = Math.round(depthMaxMm * t);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${depthLabel} mm`, labelPt.x + 3, labelPt.y - 1);
      }
    }

    const angleLabels = [
      { theta: beamAngle - halfSectorAngle, text: `${Math.round((-halfSectorAngle * 180) / Math.PI)}°` },
      { theta: beamAngle, text: '0°' },
      { theta: beamAngle + halfSectorAngle, text: `${Math.round((halfSectorAngle * 180) / Math.PI)}°` },
    ];

    const edgeLeft = this.worldToCanvas(
      probeWorld.x + Math.cos(beamAngle - halfSectorAngle) * sectorRangeNorm,
      probeWorld.y + Math.sin(beamAngle - halfSectorAngle) * sectorRangeNorm,
      width,
      height
    );
    const edgeMid = this.worldToCanvas(
      probeWorld.x + Math.cos(beamAngle) * sectorRangeNorm,
      probeWorld.y + Math.sin(beamAngle) * sectorRangeNorm,
      width,
      height
    );
    const edgeRight = this.worldToCanvas(
      probeWorld.x + Math.cos(beamAngle + halfSectorAngle) * sectorRangeNorm,
      probeWorld.y + Math.sin(beamAngle + halfSectorAngle) * sectorRangeNorm,
      width,
      height
    );
    const canShowCenterAngle =
      Math.hypot(edgeMid.x - edgeLeft.x, edgeMid.y - edgeLeft.y) > minAngleLabelSpacingPx &&
      Math.hypot(edgeRight.x - edgeMid.x, edgeRight.y - edgeMid.y) > minAngleLabelSpacingPx;

    for (let idx = 0; idx < angleLabels.length; idx++) {
      if (idx === 1 && !canShowCenterAngle) {
        continue;
      }
      const label = angleLabels[idx];
      const wx = probeWorld.x + Math.cos(label.theta) * sectorRangeNorm;
      const wy = probeWorld.y + Math.sin(label.theta) * sectorRangeNorm;
      const pt = this.worldToCanvas(wx, wy, width, height);
      const ox = 10 * Math.cos(label.theta);
      const oy = 10 * Math.sin(label.theta);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label.text, pt.x + ox, pt.y + oy);
    }

    ctx.restore();
  }

  private drawSectorGrid(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    maxRadius: number,
    lateralRad: number[],
    depthMax: number,
    style: { lineColor: string; axisColor: string; labelColor: string }
  ): void {
    const minTheta = lateralRad[0] ?? 0;
    const maxTheta = lateralRad[lateralRad.length - 1] ?? 0;
    const ringCount = 4;
    const spokeCount = 6;

    ctx.save();
    ctx.lineWidth = 1;

    for (let i = 1; i <= ringCount; i++) {
      const t = i / ringCount;
      const r = maxRadius * t;
      ctx.strokeStyle = style.lineColor;
      ctx.beginPath();
      ctx.arc(centerX, centerY, r, Math.PI * 0.5 - maxTheta, Math.PI * 0.5 - minTheta);
      ctx.stroke();

      ctx.fillStyle = style.labelColor;
      ctx.font = '10px Inter';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const depthLabel = Math.round(depthMax * t);
      ctx.fillText(`${depthLabel} mm`, centerX + 6, centerY + r - 2);
    }

    for (let i = 0; i <= spokeCount; i++) {
      const t = i / spokeCount;
      const theta = minTheta + (maxTheta - minTheta) * t;
      const x = centerX + maxRadius * Math.sin(theta);
      const y = centerY + maxRadius * Math.cos(theta);
      const isCenter = Math.abs(theta) < 1e-6;

      ctx.strokeStyle = isCenter ? style.axisColor : style.lineColor;
      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.lineTo(x, y);
      ctx.stroke();

      if (i % 2 === 0) {
        ctx.fillStyle = style.labelColor;
        ctx.font = '10px Inter';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const deg = Math.round((theta * 180) / Math.PI);
        ctx.fillText(`${deg}°`, centerX + (maxRadius + 12) * Math.sin(theta), centerY + (maxRadius + 12) * Math.cos(theta));
      }
    }

    ctx.restore();
  }

  toMRayl(impedanceRayl: number): number {
    return impedanceRayl / 1e6;
  }

  private hexToRgba(hex: string, alpha: number): string {
    const normalized = hex.replace('#', '');
    if (normalized.length !== 6) {
      return `rgba(0, 212, 255, ${alpha})`;
    }

    const r = Number.parseInt(normalized.slice(0, 2), 16);
    const g = Number.parseInt(normalized.slice(2, 4), 16);
    const b = Number.parseInt(normalized.slice(4, 6), 16);

    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      return `rgba(0, 212, 255, ${alpha})`;
    }

    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
}
