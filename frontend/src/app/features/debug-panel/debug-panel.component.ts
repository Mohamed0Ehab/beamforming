import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SimResult } from '../../shared/models/simulation.models';

@Component({
  selector: 'app-debug-panel',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="debug-container">
      <div class="panel-header">
        <span class="panel-title"><span class="icon">🔬</span> Debug / Insight</span>
        @if (result) {
          <span class="badge-time mono">{{ result.debug.computation_time_ms | number:'1.0-0' }} ms</span>
        }
      </div>

      @if (!result) {
        <div class="empty-state">
          <div class="empty-icon">📡</div>
          <div>Awaiting first simulation...</div>
        </div>
      } @else {
        <div class="debug-grid">

          <!-- Wave Parameters -->
          <div class="debug-card">
            <div class="card-label">Wave Physics</div>
            <div class="kv-row">
              <span class="key">Frequency</span>
              <span class="val mono">{{ result.debug.frequency_ghz | number:'1.3-3' }} GHz</span>
            </div>
            <div class="kv-row">
              <span class="key">Wavelength (λ)</span>
              <span class="val mono text-cyan">{{ result.debug.wavelength_mm | number:'1.2-2' }} mm</span>
            </div>
            <div class="kv-row">
              <span class="key">Wavenumber (k)</span>
              <span class="val mono">{{ result.debug.k | number:'1.1-1' }} rad/m</span>
            </div>
          </div>

          <!-- Phase Shifts per element -->
          <div class="debug-card">
            <div class="card-label">Phase Shifts per Element (°)</div>
            <div class="phase-list">
              @for (ph of result.debug.steering_phases_deg; track $index; let i = $index) {
                <div class="phase-item">
                  <span class="phase-idx">n{{ i }}</span>
                  <div class="phase-bar-track">
                    <div class="phase-bar"
                      [style.width.%]="phaseBarWidth(ph)"
                      [class.neg]="ph < 0">
                    </div>
                  </div>
                  <span class="phase-val mono" [class.text-cyan]="ph !== 0">
                    {{ ph | number:'1.1-1' }}°
                  </span>
                </div>
              }
            </div>
          </div>

          <!-- Apodization Weights -->
          <div class="debug-card">
            <div class="card-label">Window Weights (apodization)</div>
            <div class="weight-bars">
              @for (w of result.debug.weights; track $index) {
                <div class="weight-col">
                  <div class="weight-fill" [style.height.%]="w * 100"
                    [style.background]="weightColor(w)">
                  </div>
                  <span class="weight-label mono">{{ w | number:'1.2-2' }}</span>
                </div>
              }
            </div>
          </div>

          <!-- Grid Info -->
          <div class="debug-card">
            <div class="card-label">Simulation Grid</div>
            <div class="kv-row">
              <span class="key">Grid Size</span>
              <span class="val mono">{{ result.params.grid_size }}×{{ result.params.grid_size }}</span>
            </div>
            <div class="kv-row">
              <span class="key">Grid Extent</span>
              <span class="val mono">±{{ result.debug.grid_extent | number:'1.2-2' }} m</span>
            </div>
            <div class="kv-row">
              <span class="key">SNR</span>
              <span class="val mono" [class.text-orange]="result.params.snr < 20">
                {{ result.params.snr < 1000 ? (result.params.snr | number:'1.0-0') : '∞ (Clean)' }}
              </span>
            </div>
            <div class="kv-row">
              <span class="key">Window</span>
              <span class="val mono text-cyan">{{ result.params.window_type }}</span>
            </div>
          </div>

        </div>
      }
    </div>
  `,
  styles: [`
    .debug-container {
      display: flex;
      flex-direction: column;
      gap: 8px;
      height: 100%;
      padding: 12px;
      overflow: hidden;
    }

    .panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-shrink: 0;
    }

    .panel-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 13px;
      color: var(--text-primary);
      .icon { font-size: 15px; }
    }

    .badge-time {
      font-size: 10px;
      color: var(--green);
      background: rgba(0,255,157,0.08);
      border: 1px solid rgba(0,255,157,0.2);
      border-radius: 3px;
      padding: 1px 6px;
    }

    .empty-state {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      color: var(--text-muted);
      font-size: 12px;
      .empty-icon { font-size: 28px; opacity: 0.4; }
    }

    .debug-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      grid-template-rows: auto auto;
      gap: 8px;
      flex: 1;
      overflow-y: auto;
    }

    .debug-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .card-label {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 2px;
    }

    .kv-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      .key { font-size: 11px; color: var(--text-secondary); }
      .val { font-size: 11px; color: var(--text-primary); }
    }

    /* Phase list */
    .phase-list {
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 130px;
      overflow-y: auto;
    }

    .phase-item {
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .phase-idx {
      font-size: 9px;
      font-family: var(--font-mono);
      color: var(--text-muted);
      width: 18px;
      flex-shrink: 0;
    }

    .phase-bar-track {
      flex: 1;
      height: 4px;
      background: var(--bg-panel);
      border-radius: 2px;
      overflow: hidden;
    }

    .phase-bar {
      height: 100%;
      background: var(--cyan);
      border-radius: 2px;
      transition: width 0.3s ease;
      &.neg { background: var(--orange); }
    }

    .phase-val {
      font-size: 9px;
      width: 42px;
      text-align: right;
      flex-shrink: 0;
    }

    /* Weight bars */
    .weight-bars {
      display: flex;
      align-items: flex-end;
      gap: 3px;
      height: 60px;
    }

    .weight-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      height: 100%;
      justify-content: flex-end;
      gap: 2px;
    }

    .weight-fill {
      width: 100%;
      border-radius: 2px 2px 0 0;
      min-height: 2px;
      transition: height 0.3s ease;
    }

    .weight-label {
      font-size: 7px;
      color: var(--text-muted);
    }
  `]
})
export class DebugPanelComponent {
  @Input() result: SimResult | null = null;

  phaseBarWidth(deg: number): number {
    return Math.min(100, (Math.abs(deg) / 180) * 100);
  }

  weightColor(w: number): string {
    const r = Math.round(w * 0   + (1 - w) * 0);
    const g = Math.round(w * 212 + (1 - w) * 100);
    const b = Math.round(w * 255 + (1 - w) * 150);
    return `rgba(${r},${g},${b},0.85)`;
  }
}
