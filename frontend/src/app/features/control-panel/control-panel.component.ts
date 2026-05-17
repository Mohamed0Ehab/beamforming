import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';

import { StateService } from '../../core/services/state.service';
import { SimulationService } from '../../core/services/simulation.service';
import { GridSize, Preset, WindowType } from '../../shared/models/simulation.models';

type FrequencyUnit = 'Hz' | 'kHz' | 'MHz' | 'GHz';

@Component({
  selector: 'app-control-panel',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="control-panel">
      <div class="panel-header">
        <div class="panel-title">
          <span class="icon">Ctrl</span>
          <span>Parameters</span>
        </div>
        <button class="btn btn-icon" (click)="state.resetToDefaults()" data-tooltip="Reset all">R</button>
      </div>

      <div class="section">
        <div class="section-label">Playground Presets</div>
        <div class="preset-grid">
          @for (p of presets(); track p.id) {
            <button
              class="preset-btn"
              [class.active]="state.activePresetId() === p.id"
              (click)="applyPreset(p)"
              [attr.data-tooltip]="p.description">
              <span class="preset-name">{{ p.name }}</span>
            </button>
          }
        </div>
      </div>

      <div class="divider"></div>

      <!-- ── FREQUENCY ─────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Frequency</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              min="0"
              [step]="frequencyStep()"
              [ngModel]="frequencyInputValue()"
              (ngModelChange)="onFrequencyInputChange($event)" />
            <select
              class="unit-select"
              [ngModel]="frequencyUnit()"
              (ngModelChange)="onFrequencyUnitChange($event)">
              @for (unit of frequencyUnits; track unit) {
                <option [ngValue]="unit">{{ unit }}</option>
              }
            </select>
          </div>
        </div>
        <div class="param-control-row">
          <!-- Range: 100 MHz – 30 GHz for realistic phased-array work -->
          <input
            class="param-slider"
            type="range"
            [min]="state.frequency() < 100000000 ? state.frequency() : 100000000"
            [max]="state.frequency() > 30000000000 ? state.frequency() : 30000000000"
            step="1000000"
            [ngModel]="state.frequency()"
            (input)="onParam('frequency', $any($event.target).value)" />
        </div>
        <div class="param-meta freq-ticks">
          <span>100 MHz</span>
          <span>1 GHz</span>
          <span>10 GHz</span>
          <span>30 GHz</span>
        </div>
        <div class="param-meta">
          Lambda = <span class="mono text-cyan">{{ state.wavelength_mm() | number:'1.2-2' }} mm</span>
          &nbsp;·&nbsp; d/λ =
          <span class="mono" [class.text-orange]="state.spacingInLambda() > 0.5"
                             [class.text-cyan]="state.spacingInLambda() <= 0.5">
            {{ state.spacingInLambda() | number:'1.2-2' }}
          </span>
          @if (state.spacingInLambda() > 0.5) {
            <span class="warn-badge">Grating lobes</span>
          }
        </div>
      </div>

      <!-- ── ELEMENTS ──────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Elements</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              min="1"
              step="1"
              [ngModel]="state.numElements()"
              (ngModelChange)="onParamInput('num_elements', $event)" />
            <span class="input-unit">el</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            min="1"
            [max]="state.numElements() > 128 ? state.numElements() : 128"
            step="1"
            [ngModel]="state.numElements()"
            (input)="onParam('num_elements', $any($event.target).value)" />
        </div>
        <div class="param-meta">
          Array aperture: <span class="mono text-cyan">{{ apertureSize() | number:'1.3-3' }} m</span>
        </div>
      </div>

      <!-- ── SPACING ───────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Spacing</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              step="0.001"
              [ngModel]="state.spacing()"
              (ngModelChange)="onParamInput('spacing', $event)" />
            <span class="input-unit">m</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            [min]="state.spacing() < 0.001 ? state.spacing() : 0.001"
            [max]="state.spacing() > 0.5 ? state.spacing() : 0.5"
            step="0.0001"
            [ngModel]="state.spacing()"
            (input)="onParam('spacing', $any($event.target).value)" />
        </div>
      </div>

      <!-- ── STEERING ──────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Steering</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              step="1"
              [ngModel]="state.steeringAngle()"
              (ngModelChange)="onParamInput('steering_angle', $event)" />
            <span class="input-unit">deg</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            [min]="state.steeringAngle() < -80 ? state.steeringAngle() : -80"
            [max]="state.steeringAngle() > 80 ? state.steeringAngle() : 80"
            step="1"
            [ngModel]="state.steeringAngle()"
            (input)="onParam('steering_angle', $any($event.target).value)" />
        </div>
        <div class="angle-ticks">
          <span>-80</span><span>-40</span><span>0</span><span>40</span><span>80</span>
        </div>
      </div>

 

      <!-- ── FOCAL DEPTH (Near-field focusing) ─────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Focal Depth</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              step="0.1"
              min="0"
              [ngModel]="state.focalDepth()"
              (ngModelChange)="onParamInput('focal_depth', $event)" />
            <span class="input-unit">m</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            min="0"
            [max]="state.focalDepth() > 50 ? state.focalDepth() : 50"
            step="0.1"
            [ngModel]="state.focalDepth()"
            (input)="onParam('focal_depth', $any($event.target).value)" />
        </div>
        <div class="param-meta">
          @if (state.focalDepth() === 0) {
            <span class="text-cyan">Plane Wave (Far Field)</span>
          } @else {
            Focusing beam at {{ state.focalDepth() | number:'1.1-1' }} m
          }
        </div>
      </div>

      <!-- ── AMPLITUDE ─────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Amplitude</span>
          <div class="param-edit header-edit">
            <input
              class="param-input"
              type="number"
              step="0.01"
              [ngModel]="state.amplitude()"
              (ngModelChange)="onParamInput('amplitude', $event)" />
            <span class="input-unit">lin</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            min="0"
            max="1"
            step="0.01"
            [ngModel]="state.amplitude()"
            (input)="onParam('amplitude', $any($event.target).value)" />
        </div>
      </div>

      <div class="divider"></div>

      <!-- ── SNR ──────────────────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">SNR</span>
          <div class="param-edit header-edit" [class.is-warning]="state.snr() < 20">
            <input
              class="param-input"
              type="number"
              step="1"
              [ngModel]="state.snr()"
              (ngModelChange)="onParamInput('snr', $event)" />
            <span class="input-unit">dB</span>
          </div>
        </div>
        <div class="param-control-row">
          <input
            class="param-slider"
            type="range"
            min="0"
            max="1000"
            step="1"
            [ngModel]="state.snr()"
            (input)="onParam('snr', $any($event.target).value)" />
        </div>
        <div class="noise-row">
          <button class="btn" [class.btn-active]="state.noiseEnabled()" (click)="state.toggleNoise()">
            {{ state.noiseEnabled() ? 'Noise ON' : 'Noise OFF' }}
          </button>
        </div>
      </div>

      <div class="divider"></div>

      <!-- ── APODIZATION WINDOW ─────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Apodization Window</span>
          <span class="value-badge">{{ state.windowType() }}</span>
        </div>
        <div class="window-grid">
          @for (w of windows; track w.id) {
            <button class="window-btn" [class.active]="state.windowType() === w.id" (click)="setWindow(w.id)">
              {{ w.label }}
            </button>
          }
        </div>
      </div>

      <!-- ── GRID RESOLUTION ───────────────────────────── -->
      <div class="param-group">
        <div class="param-header">
          <span class="param-label">Grid Resolution</span>
          <span class="value-badge">{{ state.gridSize() }} × {{ state.gridSize() }}</span>
        </div>
        <div class="resolution-grid">
          @for (r of resolutions; track r) {
            <button class="window-btn" [class.active]="state.gridSize() === r" (click)="setResolution(r)">
              {{ r }}
            </button>
          }
        </div>
      </div>

      <div class="divider"></div>

      <!-- ── VIEW CONTROLS ─────────────────────────────── -->
      <div class="view-controls">
        <button class="btn" [class.btn-active]="state.isFrozen()" (click)="state.toggleFreeze()">
          {{ state.isFrozen() ? 'Resume Wave' : 'Freeze Wave' }}
        </button>
        <button class="btn" [class.btn-active]="state.showRays()" (click)="state.toggleRays()">
          {{ state.showRays() ? 'Rays ON' : 'Rays' }}
        </button>
      </div>
    </div>
  `,
  styles: [`
    .control-panel {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 16px;
      height: 100%;
      overflow-y: auto;
    }

    .panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
    }

    .panel-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 13px;
      color: var(--text-primary);
    }

    .icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 34px;
      height: 24px;
      padding: 0 8px;
      border: 1px solid var(--border);
      border-radius: 999px;
      color: var(--cyan);
      font-size: 10px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .btn-icon {
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 50%;
    }

    .section-label {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 6px;
    }

    .preset-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .preset-btn {
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-card);
      color: var(--text-secondary);
      cursor: pointer;
      transition: all var(--transition-fast);
      text-align: left;
    }

    .preset-btn:hover {
      border-color: var(--border-hover);
      color: var(--text-primary);
      background: var(--bg-hover);
    }

    .preset-btn.active {
      border-color: var(--cyan);
      color: var(--cyan);
      background: var(--bg-active);
      box-shadow: 0 0 8px var(--cyan-glow);
    }

    .preset-name {
      font-size: 10px;
      font-weight: 600;
      line-height: 1.2;
    }

    .divider {
      height: 1px;
      background: var(--border);
      margin: 2px 0;
    }

    .param-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 0;
    }

    .param-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .value-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 30px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: linear-gradient(180deg, rgba(0, 212, 255, 0.08), rgba(255, 255, 255, 0.02));
      color: var(--cyan);
      font-size: 10px;
      font-weight: 600;
      font-family: var(--font-mono);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
    }

    .param-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary);
    }

    .param-control-row {
      display: block;
      width: 100%;
      padding-top: 2px;
    }

    .param-slider {
      width: 100%;
      margin: 0;
      accent-color: var(--cyan);
    }

    .param-edit {
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 30px;
      min-width: 118px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: linear-gradient(180deg, rgba(0, 212, 255, 0.08), rgba(255, 255, 255, 0.02));
      color: var(--cyan);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
    }

    .param-edit:focus-within {
      border-color: var(--cyan);
      box-shadow: 0 0 0 1px rgba(0, 212, 255, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.03);
    }

    .param-edit.is-warning {
      border-color: rgba(255, 107, 53, 0.45);
      color: var(--orange);
      background: linear-gradient(180deg, rgba(255, 107, 53, 0.12), rgba(255, 255, 255, 0.02));
    }

    .param-input {
      appearance: textfield;
      -moz-appearance: textfield;
      width: 100%;
      min-width: 0;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font-size: 10px;
      font-weight: 600;
      font-family: var(--font-mono);
      letter-spacing: 0.04em;
      outline: none;
    }

    .param-input::-webkit-outer-spin-button,
    .param-input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }

    .unit-select {
      border: 0;
      background: transparent;
      color: #ffffff;
      font-size: 10px;
      font-weight: 600;
      font-family: var(--font-mono);
      letter-spacing: 0.04em;
      outline: none;
      cursor: pointer;
    }

    .unit-select option {
      color: #ffffff;
      background: #0d1224;
    }

    .input-unit {
      font-size: 10px;
      color: inherit;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      white-space: nowrap;
      opacity: 0.85;
    }

    .param-meta {
      font-size: 10px;
      color: var(--text-muted);
      line-height: 1.4;
    }

    .freq-ticks {
      display: flex;
      justify-content: space-between;
      font-family: var(--font-mono);
    }

    .angle-ticks {
      display: flex;
      justify-content: space-between;
      font-size: 9px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .warn-badge {
      display: inline-flex;
      align-items: center;
      margin-left: 6px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9px;
      color: var(--orange);
      background: rgba(255, 107, 53, 0.1);
      border: 1px solid rgba(255, 107, 53, 0.3);
    }

    .noise-row,
    .window-grid,
    .resolution-grid,
    .view-controls {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .window-btn,
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      padding: 6px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: all var(--transition-fast);
      white-space: nowrap;
    }

    .window-btn:hover,
    .btn:hover {
      border-color: var(--border-hover);
      color: var(--text-primary);
      background: var(--bg-hover);
    }

    .window-btn.active,
    .btn.btn-active {
      border-color: var(--cyan);
      color: var(--cyan);
      background: var(--bg-active);
    }

    @media (max-width: 720px) {
      .preset-grid {
        grid-template-columns: 1fr;
      }

      .param-header {
        align-items: flex-start;
        flex-direction: column;
        gap: 8px;
      }
    }
  `]
})
export class ControlPanelComponent implements OnInit, OnDestroy {
  state = inject(StateService);
  private simService = inject(SimulationService);

  presets = signal<Preset[]>([]);
  frequencyUnit = signal<FrequencyUnit>('GHz');
  private destroy$ = new Subject<void>();

  frequencyUnits: FrequencyUnit[] = ['Hz', 'kHz', 'MHz', 'GHz'];

  windows = [
    { id: 'normal' as WindowType,   label: 'Normal'   },
    { id: 'hanning' as WindowType,  label: 'Hanning'  },
    { id: 'hamming' as WindowType,  label: 'Hamming'  },
    { id: 'blackman' as WindowType, label: 'Blackman' },
  ];

  resolutions: GridSize[] = [64, 128, 256];

  ngOnInit(): void {
    this.frequencyUnit.set(this.preferredFrequencyUnit(this.state.frequency()));
    this.simService.getPresets().pipe(takeUntil(this.destroy$)).subscribe(r => {
      this.presets.set(r.presets);
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  onParam(key: string, value: number | string): void {
    const v = +value;
    switch (key) {
      case 'frequency': {
        const freq = +value;
        this.state.frequency.set(freq);
        // Only adjust spacing if it exceeds λ/2 (to prevent grating lobes)
        // This allows the user to see differences (d/λ < 0.5) without forced locking
        const lambda = 3e8 / freq;
        if (this.state.spacing() > lambda / 2) {
          this.state.spacing.set(lambda / 2);
        }
        break;
      }
      case 'spacing': {
        const spacing = +value;
        this.state.spacing.set(spacing);
        // Only adjust frequency if the new spacing would cause grating lobes
        const lambda = 3e8 / this.state.frequency();
        if (spacing > lambda / 2) {
          const freq = 3e8 / (2 * spacing);
          this.state.frequency.set(freq);
        }
        break;
      }
      case 'num_elements':
        this.state.numElements.set(+value);
        break;
      case 'steering_angle':
        this.state.steeringAngle.set(+value);
        break;
      case 'focal_depth':
        this.state.focalDepth.set(+value);
        break;
      case 'amplitude':
        this.state.amplitude.set(+value);
        break;
      case 'snr':
        this.state.snr.set(+value);
        break;
    }
    this.state.activePresetId.set(null);
  }

  onParamInput(key: string, value: number | string): void {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    this.onParam(key, num);
  }

  onFrequencyInputChange(value: number | string): void {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue) || numericValue < 0) {
      return;
    }
    this.onParam('frequency', numericValue * this.frequencyScale());
  }

  onFrequencyUnitChange(unit: FrequencyUnit): void {
    this.frequencyUnit.set(unit);
  }

  setWindow(w: WindowType): void {
    this.state.windowType.set(w);
    this.state.activePresetId.set(null);
  }

  setResolution(r: GridSize): void {
    this.state.gridSize.set(r);
  }

  applyPreset(p: Preset): void {
    this.state.applyPreset(p.params);
    this.frequencyUnit.set(this.preferredFrequencyUnit(p.params.frequency));
    this.state.activePresetId.set(p.id);
  }

  apertureSize(): number {
    return Math.max(0, this.state.numElements() - 1) * this.state.spacing();
  }

  frequencyInputValue(): number {
    return this.state.frequency() / this.frequencyScale();
  }

  frequencyStep(): string {
    switch (this.frequencyUnit()) {
      case 'Hz':  return '1';
      case 'kHz': return '0.1';
      case 'MHz': return '1';
      case 'GHz':
      default:    return '0.001';
    }
  }

  private frequencyScale(): number {
    switch (this.frequencyUnit()) {
      case 'Hz':  return 1;
      case 'kHz': return 1e3;
      case 'MHz': return 1e6;
      case 'GHz':
      default:    return 1e9;
    }
  }

  private preferredFrequencyUnit(hz: number): FrequencyUnit {
    if (hz >= 1e9) return 'GHz';
    if (hz >= 1e6) return 'MHz';
    if (hz >= 1e3) return 'kHz';
    return 'Hz';
  }
}
