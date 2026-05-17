import {
  Component, Input, OnChanges, SimpleChanges,
  ElementRef, ViewChild, inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { SimResult, DebugInfo } from '../../shared/models/simulation.models';
import { StateService } from '../../core/services/state.service';

@Component({
  selector: 'app-array-geometry',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="geo-container">
      <div class="panel-header">
        <span class="panel-title"><span class="icon">AG</span> Array Geometry</span>
        <span class="text-muted" style="font-size:10px">N={{ debug?.element_positions?.length ?? 0 }} elements</span>
      </div>

      <div class="svg-wrapper" #wrapper>
        <svg #geoSvg [attr.width]="svgW" [attr.height]="svgH" [attr.viewBox]="viewBox">
          <line x1="20" [attr.y1]="cy" [attr.x2]="svgW - 20" [attr.y2]="cy"
            stroke="rgba(0,212,255,0.15)" stroke-width="1"/>

          @if (debug) {
            <path [attr.d]="conePath" fill="rgba(255,107,53,0.06)" stroke="rgba(255,107,53,0.3)" stroke-width="1"/>
            <line
              [attr.x1]="svgW / 2" [attr.y1]="cy"
              [attr.x2]="arrowTipX" [attr.y2]="arrowTipY"
              stroke="#ff6b35" stroke-width="2" stroke-dasharray="5,3"/>
          }

          @for (el of elements; track el.index) {
            <g [attr.transform]="'translate(' + el.svgX + ',' + cy + ')'">
              <circle r="10" fill="rgba(0,212,255,0.06)"/>
              <rect x="-5" y="-14" width="10" height="16" rx="2"
                fill="#0d1224" stroke="#00d4ff" stroke-width="1.2"/>
              <line x1="0" y1="-14" x2="0" y2="-20"
                stroke="#00d4ff" stroke-width="1.5"/>
              <circle cy="-21" r="2" fill="#00d4ff"/>
              <path [attr.d]="el.phasePath" fill="none" stroke="#00ff9d" stroke-width="1.5" opacity="0.7"/>
              @if (el.showLabel) {
                <text text-anchor="middle" y="18" fill="rgba(0,212,255,0.6)" font-size="8" font-family="JetBrains Mono">
                  {{ el.index }}
                </text>
              }
              @if (el.showPhase) {
                <text text-anchor="middle" y="-26" fill="rgba(0,255,157,0.8)" font-size="7" font-family="JetBrains Mono">
                  {{ el.phaseDeg | number:'1.0-0' }}°
                </text>
              }
            </g>
          }

          @if (debug) {
            <g>
              <line [attr.x1]="svgW - 60" [attr.y1]="cy + 22" [attr.x2]="svgW - 20" [attr.y2]="cy + 22"
                stroke="rgba(0,212,255,0.4)" stroke-width="1"/>
              <text [attr.x]="svgW - 40" [attr.y]="cy + 32"
                text-anchor="middle" fill="rgba(0,212,255,0.4)" font-size="7" font-family="JetBrains Mono">
                {{ scaleLabel }}
              </text>
            </g>
          }
        </svg>
      </div>
    </div>
  `,
  styles: [`
    .geo-container {
      display: flex;
      flex-direction: column;
      gap: 6px;
      height: 100%;
      padding: 12px;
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

    .svg-wrapper {
      flex: 1;
      overflow-x: auto;
      overflow-y: hidden;
      background: rgba(0,0,0,0.2);
      border-radius: 4px;
      text-align: center;
    }
  `]
})
export class ArrayGeometryComponent implements OnChanges {
  @Input() result: SimResult | null = null;
  @ViewChild('geoSvg') svgRef!: ElementRef<SVGElement>;

  state = inject(StateService);

  svgW = 500;
  readonly svgH = 120;
  readonly cy = 60;
  viewBox = `0 0 500 120`;

  elements: Array<{ index: number; svgX: number; phaseDeg: number; phasePath: string; showLabel: boolean; showPhase: boolean; }> = [];
  conePath = '';
  arrowTipX = 250;
  arrowTipY = this.cy - 50;
  scaleLabel = '';

  get debug(): DebugInfo | null {
    return this.result?.debug ?? null;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['result'] && this.result) {
      this.build(this.result.debug);
    }
  }


  private build(debug: DebugInfo): void {
    if (!debug?.element_positions?.length) return;

    const positions = debug.element_positions;
    const phases = debug.steering_phases_deg ?? [];
    const elementCount = positions.length;

    const physSpacing = positions.length > 1 ? Math.abs(positions[1][0] - positions[0][0]) : 0.05;

    // Use a wavelength-based scale (40px per wavelength) so spacing changes
    // are visible, but cap it so the SVG never exceeds a scrollable width.
    const wavelength = debug.wavelength ?? 0.1;
    const rawPxPerMeter = 40 / wavelength;

    // Desired total array width in px
    const desiredArrayPx = (elementCount - 1) * physSpacing * rawPxPerMeter;
    const margin = 40;
    const maxSvgW = 4000; // reasonable horizontal scroll limit
    const minSvgW = 500;

    // If the array would be huge, scale down so it fits within maxSvgW
    const availableForArray = maxSvgW - margin * 2 - 20;
    const pxPerMeter = desiredArrayPx > availableForArray
      ? availableForArray / ((elementCount - 1) * physSpacing || 1)
      : rawPxPerMeter;

    const svgSpacing = physSpacing * pxPerMeter;          // px between adjacent elements
    const totalArrayPx = (elementCount - 1) * svgSpacing; // full array span in px

    // Grow the SVG to fit the array, but cap at maxSvgW
    this.svgW = Math.min(maxSvgW, Math.max(minSvgW, Math.ceil(totalArrayPx) + margin * 2 + 20));
    this.viewBox = `0 0 ${this.svgW} ${this.svgH}`;

    const centerPx = this.svgW / 2;  // SVG pixel corresponding to physical x=0

    // Show every Nth index label to avoid overlap
    const labelStep = svgSpacing >= 18 ? 1
                    : svgSpacing >= 10 ? 5
                    : svgSpacing >= 6  ? 10
                    : 20;
    // Show phase text only when there's sufficient room
    const phaseStep = svgSpacing >= 30 ? 1
                    : svgSpacing >= 18 ? 2
                    : svgSpacing >= 10 ? 5
                    : svgSpacing >= 6  ? 10
                    : 0; // 0 = hide entirely

    this.elements = positions.map(([positionX], index) => {
      const svgX = centerPx + positionX * pxPerMeter;
      const phaseDeg = phases[index] ?? 0;
      const showLabel = index % labelStep === 0;
      const showPhase = phaseStep > 0 && index % phaseStep === 0;
      return { index, svgX, phaseDeg, phasePath: this.buildPhaseArc(phaseDeg), showLabel, showPhase };
    });

    this.scaleLabel = `d=${physSpacing.toFixed(3)} m`;

    const steerDeg = this.state.steeringAngle();
    const steerRad = steerDeg * Math.PI / 180;
    const coneHeight = this.cy - 5;
    const halfCone = 15 * Math.PI / 180;
    const centerX = this.svgW / 2;

    const lx = centerX + coneHeight * Math.sin(steerRad - halfCone);
    const ly = this.cy - coneHeight * Math.cos(steerRad - halfCone);
    const rx = centerX + coneHeight * Math.sin(steerRad + halfCone);
    const ry = this.cy - coneHeight * Math.cos(steerRad + halfCone);
    this.conePath = `M${centerX},${this.cy} L${lx},${ly} L${rx},${ry} Z`;

    this.arrowTipX = centerX + coneHeight * Math.sin(steerRad);
    this.arrowTipY = this.cy - coneHeight * Math.cos(steerRad);
  }

  private buildPhaseArc(phaseDeg: number): string {
    const radius = 7;
    const start = -Math.PI / 2;
    const end = start + (phaseDeg * Math.PI) / 180;
    const x1 = radius * Math.cos(start);
    const y1 = radius * Math.sin(start);
    const x2 = radius * Math.cos(end);
    const y2 = radius * Math.sin(end);
    const large = Math.abs(phaseDeg) > 180 ? 1 : 0;
    const sweep = phaseDeg >= 0 ? 1 : 0;
    return `M${x1.toFixed(2)},${y1.toFixed(2)} A${radius},${radius} 0 ${large},${sweep} ${x2.toFixed(2)},${y2.toFixed(2)}`;
  }
}
