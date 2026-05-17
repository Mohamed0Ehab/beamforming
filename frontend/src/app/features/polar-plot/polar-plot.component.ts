import {
  Component, Input, OnChanges, SimpleChanges,
  ElementRef, ViewChild, AfterViewInit, inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { SimResult } from '../../shared/models/simulation.models';
import { StateService } from '../../core/services/state.service';

@Component({
  selector: 'app-polar-plot',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="polar-container">
      <div class="panel-header">
        <div class="panel-title">
          <span class="icon">BP</span>
          Beam Profile
        </div>
        @if (result) {
          <span class="badge-db">Peak: <span class="mono text-cyan">{{ peakAngle | number:'1.0-0' }} deg</span></span>
        }
      </div>
      <div class="svg-wrapper">
        <svg #polarSvg width="100%" height="100%" [attr.viewBox]="viewBox">
          @for (ring of rings; track ring.r) {
            <circle [attr.cx]="cx" [attr.cy]="cy" [attr.r]="ring.r"
              fill="none" stroke="rgba(0,212,255,0.07)" stroke-width="1"/>
            <text [attr.x]="cx + 4" [attr.y]="cy - ring.r + 10"
              fill="rgba(0,212,255,0.3)" font-size="7" font-family="JetBrains Mono">
              {{ ring.label }}
            </text>
          }

          @for (ax of axes; track ax.angle) {
            <line
              [attr.x1]="cx" [attr.y1]="cy"
              [attr.x2]="cx + maxR * Math.sin(ax.rad)"
              [attr.y2]="cy - maxR * Math.cos(ax.rad)"
              stroke="rgba(0,212,255,0.06)" stroke-width="1"/>
            <text
              [attr.x]="cx + (maxR + 12) * Math.sin(ax.rad)"
              [attr.y]="cy - (maxR + 12) * Math.cos(ax.rad) + 3"
              fill="rgba(0,212,255,0.35)" font-size="7.5"
              font-family="JetBrains Mono" text-anchor="middle">
              {{ ax.label }}
            </text>
          }

          @if (sidelobePath) {
            <path [attr.d]="sidelobePath"
              fill="rgba(0,212,255,0.06)"
              stroke="rgba(0,212,255,0.25)"
              stroke-width="1"
              stroke-linejoin="round"/>
          }

          @if (beamPath) {
            <defs>
              <radialGradient id="beamGrad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#00d4ff" stop-opacity="0.35"/>
                <stop offset="100%" stop-color="#00d4ff" stop-opacity="0"/>
              </radialGradient>
            </defs>
            <path [attr.d]="beamPath"
              fill="url(#beamGrad)"
              stroke="#00d4ff"
              stroke-width="1.5"
              stroke-linejoin="round"
              class="beam-path"/>
          }

          <circle [attr.cx]="cx" [attr.cy]="cy" r="3" fill="#00d4ff" opacity="0.9"/>

          @if (result) {
            <line
              [attr.x1]="cx" [attr.y1]="cy"
              [attr.x2]="peakX" [attr.y2]="peakY"
              stroke="#ff6b35" stroke-width="1.5"
              stroke-dasharray="4,3" opacity="0.7"/>
          }

          <text [attr.x]="cx" [attr.y]="cy - maxR - 16" fill="rgba(0,212,255,0.6)"
            font-size="9" font-family="JetBrains Mono" text-anchor="middle">BROADSIDE</text>
        </svg>
      </div>
      <div class="legend-row">
        <span class="legend-item"><span class="dot cyan"></span>Main lobe</span>
        <span class="legend-item"><span class="dot orange"></span>Beam direction</span>
        <span class="legend-item"><span class="dot dim"></span>Side lobes</span>
      </div>
    </div>
  `,
  styles: [`
    .polar-container {
      display: flex;
      flex-direction: column;
      gap: 8px;
      height: 100%;
      padding: 14px;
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
    }

    .icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 20px;
      border-radius: 999px;
      border: 1px solid rgba(0,212,255,0.25);
      color: var(--cyan);
      font-size: 9px;
      letter-spacing: 0.08em;
    }

    .badge-db {
      font-size: 11px;
      color: var(--text-secondary);
    }

    .svg-wrapper {
      flex: 1;
      overflow: hidden;
    }

    .beam-path {
      transition: d 0.3s ease;
    }

    .legend-row {
      display: flex;
      gap: 14px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }

    .legend-item {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 10px;
      color: var(--text-muted);
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
    }

    .dot.cyan { background: var(--cyan); box-shadow: 0 0 4px var(--cyan); }
    .dot.orange { background: var(--orange); }
    .dot.dim { background: rgba(0,212,255,0.3); border: 1px solid rgba(0,212,255,0.3); }
  `]
})
export class PolarPlotComponent implements OnChanges, AfterViewInit {
  @Input() result: SimResult | null = null;
  @ViewChild('polarSvg') svgRef!: ElementRef<SVGElement>;
  readonly Math = Math;

  state = inject(StateService);

  readonly size = 260;
  readonly cx = 130;
  readonly cy = 140;
  readonly maxR = 110;
  readonly viewBox = `0 0 ${this.size} 290`;

  beamPath = '';
  sidelobePath = '';
  peakAngle = 0;
  peakX = this.cx;
  peakY = this.cy - this.maxR;

  readonly rings = [
    { r: this.maxR * 0.25, label: '-18 dB' },
    { r: this.maxR * 0.5, label: '-12 dB' },
    { r: this.maxR * 0.75, label: '-6 dB' },
    { r: this.maxR, label: '0 dB' },
  ];

  readonly axes = Array.from({ length: 12 }, (_, index) => {
    const deg = index * 30 - 180;
    return {
      angle: deg,
      rad: (deg * Math.PI) / 180,
      label: `${deg} deg`,
    };
  });

  ngAfterViewInit(): void {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['result'] && this.result?.beam_profile) {
      // Scale magnitudes by amplitude so the beam ring visually shrinks at low amplitude
      const amp = this.state.amplitude();
      const scaled = this.result.beam_profile.magnitudes.map(m => m * amp);
      this.buildPaths(this.result.beam_profile.angles, scaled);
    }
  }

  private buildPaths(angles: number[], magnitudes: number[]): void {
    if (!angles?.length) return;

    let maxMagnitude = 0;
    let maxIndex = 0;
    magnitudes.forEach((magnitude, index) => {
      if (magnitude > maxMagnitude) {
        maxMagnitude = magnitude;
        maxIndex = index;
      }
    });

    this.peakAngle = angles[maxIndex];
    const peakRad = (this.peakAngle * Math.PI) / 180;
    this.peakX = this.cx + this.maxR * Math.sin(peakRad);
    this.peakY = this.cy - this.maxR * Math.cos(peakRad);

    const points = angles.map((deg, index) => {
      const radians = (deg * Math.PI) / 180;
      const radius = magnitudes[index] * this.maxR;
      return { x: this.cx + radius * Math.sin(radians), y: this.cy - radius * Math.cos(radians) };
    });

    this.beamPath = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ') + ' Z';

    const threshold = 0.7;
    const sidePoints = angles.map((deg, index) => {
      const radians = (deg * Math.PI) / 180;
      const radius = Math.min(magnitudes[index], threshold) * this.maxR;
      return { x: this.cx + radius * Math.sin(radians), y: this.cy - radius * Math.cos(radians) };
    });

    this.sidelobePath = sidePoints.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ') + ' Z';
  }
}
