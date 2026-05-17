import {
  Component, Input, OnChanges, SimpleChanges,
  ElementRef, ViewChild, AfterViewInit, inject, OnDestroy, NgZone
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { SimResult, DebugInfo } from '../../shared/models/simulation.models';
import { StateService } from '../../core/services/state.service';

@Component({
  selector: 'app-heatmap-viewer',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="heatmap-container">
      <div class="panel-header">
        <div class="panel-title">
          <span class="icon">HM</span>
          Interference Heatmap
        </div>
        <div class="header-badges">
          @if (state.isFrozen()) {
            <span class="badge frozen">PAUSED</span>
          }
          @if (result) {
            <span class="badge time">{{ result.debug.computation_time_ms | number:'1.0-0' }} ms</span>
          }
        </div>
      </div>

      <div class="canvas-wrapper" (mousemove)="onMouseMove($event)" (mouseleave)="onMouseLeave()">
        <canvas #heatmapCanvas></canvas>

        @if (result) {
          <div class="beam-overlay">
            <span>f = {{ formatFreq(result.debug.frequency) }}</span>
            <span>λ = {{ result.debug.wavelength_mm | number:'1.2-2' }} mm</span>
            <span>Steer {{ state.steeringAngle() | number:'1.0-0' }}°</span>
            <span>N = {{ result.debug.element_positions.length }}</span>
          </div>
        }

        @if (hoverInfo) {
          <div class="hover-tooltip" [style.left.px]="hoverInfo.x + 12" [style.top.px]="hoverInfo.y - 30">
            <span class="mono">{{ hoverInfo.intensity | number:'1.3-3' }}</span>
          </div>
        }

        @if (hoverInfo) {
          <div class="crosshair-h" [style.top.px]="hoverInfo.y"></div>
          <div class="crosshair-v" [style.left.px]="hoverInfo.x"></div>
        }

        @if (state.isLoading()) {
          <div class="loading-overlay">
            <div class="spinner"></div>
          </div>
        }
      </div>

      <div class="legend">
        <span class="legend-label">0 destructive</span>
        <div class="legend-bar"></div>
        <span class="legend-label">1 constructive</span>
      </div>
    </div>
  `,
  styles: [`
    .heatmap-container {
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

    .header-badges {
      display: flex;
      gap: 6px;
      align-items: center;
    }

    .badge {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      font-family: var(--font-mono);
    }

    .badge.frozen {
      background: rgba(0, 212, 255, 0.15);
      color: var(--cyan);
      border: 1px solid rgba(0, 212, 255, 0.3);
    }

    .badge.time {
      background: rgba(0, 255, 157, 0.1);
      color: var(--green);
      border: 1px solid rgba(0, 255, 157, 0.2);
    }

    .canvas-wrapper {
      flex: 1;
      position: relative;
      overflow: hidden;
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      background:
        radial-gradient(circle at top, rgba(0,212,255,0.08), transparent 38%),
        linear-gradient(180deg, rgba(13,18,36,0.98), rgba(7,11,24,0.98));
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.03);
      cursor: crosshair;
    }

    canvas {
      display: block;
      width: 100%;
      height: 100%;
      image-rendering: pixelated;
    }

    .beam-overlay {
      position: absolute;
      top: 10px;
      left: 10px;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      z-index: 5;
      pointer-events: none;
    }

    .beam-overlay span {
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid rgba(0,212,255,0.18);
      background: rgba(8, 12, 24, 0.72);
      color: rgba(222, 247, 255, 0.92);
      font-size: 10px;
      font-family: var(--font-mono);
      backdrop-filter: blur(6px);
    }

    .hover-tooltip {
      position: absolute;
      background: rgba(8, 12, 24, 0.9);
      border: 1px solid var(--border-hover);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 11px;
      color: var(--cyan);
      pointer-events: none;
      z-index: 10;
      backdrop-filter: blur(4px);
    }

    .crosshair-h, .crosshair-v {
      position: absolute;
      pointer-events: none;
      opacity: 0.35;
    }

    .crosshair-h {
      left: 0;
      right: 0;
      height: 1px;
      background: var(--cyan);
    }

    .crosshair-v {
      top: 0;
      bottom: 0;
      width: 1px;
      background: var(--cyan);
    }

    .loading-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(8, 12, 24, 0.5);
      backdrop-filter: blur(2px);
    }

    .legend {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }

    .legend-label {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .legend-bar {
      flex: 1;
      height: 8px;
      border-radius: 4px;
      background: linear-gradient(to right,
        #000033, #000099, #003399,
        #006633, #33cc00,
        #ffcc00, #ff6600, #ffffff
      );
      border: 1px solid var(--border);
    }
  `]
})
export class HeatmapViewerComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() result: SimResult | null = null;
  @ViewChild('heatmapCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;

  state = inject(StateService);
  hoverInfo: { x: number; y: number; intensity: number } | null = null;

  private readonly COLORMAP = this.buildColormap();
  private animationFrameId: number | null = null;
  private timeOffset = 0;
  private isDestroyed = false;
  private ngZone = inject(NgZone);
  private resizeListener = () => this.resizeCanvas();

  private cachedW = 0;
  private cachedH = 0;
  private cachedParamsKey = '';
  private aMap: Float32Array | null = null;
  private bMap: Float32Array | null = null;

  private getValidElementPositions(debug: DebugInfo): Array<[number, number]> {
    const rawPositions = Array.isArray(debug?.element_positions) ? debug.element_positions : [];
    return rawPositions.filter(
      (position): position is [number, number] =>
        Array.isArray(position)
        && position.length >= 2
        && Number.isFinite(position[0])
        && Number.isFinite(position[1])
    );
  }

  ngAfterViewInit(): void {
    this.resizeCanvas();
    window.addEventListener('resize', this.resizeListener);
    this.drawPlaceholder();

    this.ngZone.runOutsideAngular(() => {
      this.animate();
    });
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    window.removeEventListener('resize', this.resizeListener);
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['result'] && !this.result) {
      this.drawPlaceholder();
    }
  }

  private animate = () => {
    if (this.isDestroyed) return;

    if (!this.state.isFrozen()) {
      this.timeOffset += 0.15;
    }

    if (this.result && this.result.heatmap && !this.state.isLoading()) {
      this.renderHeatmapFrame(this.result.heatmap, this.result.debug, this.timeOffset);
    }

    this.animationFrameId = requestAnimationFrame(this.animate);
  };

  private resizeCanvas(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    const wrapper = canvas.parentElement!;
    canvas.width = wrapper.clientWidth;
    canvas.height = wrapper.clientHeight;
    if (!this.result) {
      this.drawPlaceholder();
    }
  }

  private drawPlaceholder(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const width = canvas.width;
    const height = canvas.height;
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#080c18');
    gradient.addColorStop(1, '#0d1224');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(0,212,255,0.08)';
    ctx.font = '13px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Awaiting simulation data...', width / 2, height / 2);
  }

  private updateAnimationCache(
    debug: DebugInfo,
    width: number,
    height: number,
    xCoords: Float32Array,
    yCoords: Float32Array
  ): void {
    const paramsKey = `${debug.k}_${debug.steering_phases_rad.join(',')}`;
    if (this.cachedW === width && this.cachedH === height && this.cachedParamsKey === paramsKey && this.aMap && this.bMap) {
      return;
    }

    this.cachedW = width;
    this.cachedH = height;
    this.cachedParamsKey = paramsKey;

    const len = width * height;
    this.aMap = new Float32Array(len);
    this.bMap = new Float32Array(len);

    for (let py = 0; py < height; py++) {
      const physY = yCoords[py];
      for (let px = 0; px < width; px++) {
        const physX = xCoords[px];
        let sumA = 0;
        let sumB = 0;
        let weightSum = 0;
        for (let index = 0; index < debug.element_positions.length; index++) {
          const [ex, ey] = debug.element_positions[index];
          const weight = debug.weights?.[index] ?? 1;
          const dx = physX - ex;
          const dy = physY - ey;
          const radius = Math.sqrt(dx * dx + dy * dy);
          const phase = debug.k * radius - (debug.steering_phases_rad[index] ?? 0);
          sumA += weight * Math.cos(phase);
          sumB += weight * Math.sin(phase);
          weightSum += weight;
        }
        const mapIndex = py * width + px;
        // Divide by weightSum — values stay in [-1, 1] for uniform windows
        this.aMap[mapIndex] = sumA / (weightSum || 1);
        this.bMap[mapIndex] = sumB / (weightSum || 1);
      }
    }
  }

  renderHeatmapFrame(heatmap: number[][], debug: DebugInfo, time: number): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas || !heatmap?.length) return;

    const width = canvas.width;
    const height = canvas.height;
    const rows = heatmap.length;
    const cols = heatmap[0].length;

    const ctx = canvas.getContext('2d')!;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    const extent = debug.grid_extent ?? 1;
    const y0 = debug.y_range?.[0] ?? 0;
    const y1 = debug.y_range?.[1] ?? 1;
    const waveNumber = debug.wavelength ? (2 * Math.PI / debug.wavelength) : 0;
    const amplitude = this.state.amplitude();

    const xCoords = new Float32Array(width);
    for (let px = 0; px < width; px++) {
      xCoords[px] = (px / width) * (2 * extent) - extent;
    }
    const yCoords = new Float32Array(height);
    for (let py = 0; py < height; py++) {
      yCoords[py] = y0 + (1 - py / height) * (y1 - y0);
    }

    this.updateAnimationCache(debug, width, height, xCoords, yCoords);

    const cosTime = Math.cos(time);
    const sinTime = Math.sin(time);

    // Fill background color (#080c18) so empty areas aren't transparent
    for (let i = 0; i < data.length; i += 4) {
      data[i]     = 8;
      data[i + 1] = 12;
      data[i + 2] = 24;
      data[i + 3] = 255;
    }

    // Nearest-neighbor sampling so the raw backend grid resolution is visible
    const getIntensity = (x: number, y: number): number => {
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      return heatmap[y0]?.[x0] ?? 0;
    };

    for (let py = 0; py < height; py++) {
      const logicalPyFrac = py / height;
      const logicalY = (1 - logicalPyFrac) * (rows - 1);

      for (let px = 0; px < width; px++) {
        const logicalPxFrac = px / width;
        const logicalX = logicalPxFrac * (cols - 1);

        const intensity = getIntensity(logicalX, logicalY);

        let colorValue = intensity;
        if (waveNumber > 0 && this.aMap && this.bMap) {
          const index = py * width + px;
          const realSum = this.aMap[index] * cosTime + this.bMap[index] * sinTime;

          // True dynamic wave simulation: troughs are dark, crests are bright.
          // Clamp to 0 to prevent NaN from Math.pow() if realSum dips below -1.0
          const wave = Math.max(0, 0.5 + 0.5 * realSum);
          colorValue = intensity * Math.pow(wave, 1.2);
        }
        colorValue = colorValue * amplitude;

        const [r, g, b] = this.valueToColor(colorValue);
        const dataIndex = (py * width + px) * 4;
        data[dataIndex]     = r;
        data[dataIndex + 1] = g;
        data[dataIndex + 2] = b;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    this.drawElements(ctx, debug, width, height);
    if (this.state.showRays()) {
      this.drawRays(ctx, debug, width, height);
    }
    this.drawBeamArrow(ctx, width, height);
  }

  private drawElements(ctx: CanvasRenderingContext2D, debug: DebugInfo, width: number, height: number): void {
    const extent = debug.grid_extent;
    const yRange = debug.y_range;
    const ySpan = yRange[1] - yRange[0] || 1;

    debug.element_positions.forEach(([ex, ey]: [number, number], index: number) => {
      const cx = ((ex + extent) / (2 * extent)) * width;
      // Map physical y → canvas pixel: y=yRange[0] → bottom (height-1), y=yRange[1] → top (0)
      const cy = (height - 1) - ((ey - yRange[0]) / ySpan) * (height - 1);

      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, 12);
      gradient.addColorStop(0, 'rgba(0,212,255,0.8)');
      gradient.addColorStop(0.4, 'rgba(0,212,255,0.3)');
      gradient.addColorStop(1, 'rgba(0,212,255,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#00d4ff';
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(0,212,255,0.9)';
      ctx.font = '9px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${index}`, cx, cy - 8);
    });
  }

  private drawRays(ctx: CanvasRenderingContext2D, debug: DebugInfo, width: number, height: number): void {
    const extent = debug.grid_extent;
    const yRange = debug.y_range;
    const ySpan = yRange[1] - yRange[0] || 1;

    ctx.strokeStyle = 'rgba(0,212,255,0.08)';
    ctx.lineWidth = 0.5;

    debug.element_positions.forEach(([ex, ey]: [number, number]) => {
      const cx = ((ex + extent) / (2 * extent)) * width;
      const cy = (height - 1) - ((ey - yRange[0]) / ySpan) * (height - 1);

      for (let angle = -60; angle <= 60; angle += 15) {
        const radians = angle * Math.PI / 180;
        const rayLength = height * 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.sin(radians) * rayLength, cy - Math.cos(radians) * rayLength);
        ctx.stroke();
      }
    });
  }

  formatFreq(hz: number): string {
    if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
    if (hz >= 1e6) return `${(hz / 1e6).toFixed(1)} MHz`;
    return `${hz.toFixed(0)} Hz`;
  }

  private drawBeamArrow(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const steerRadians = this.state.steeringAngle() * Math.PI / 180;
    const centerX = width / 2;
    // Arrow base sits at the element array row (bottom of canvas)
    const baseY = height - 1;
    const arrowLength = Math.min(width, height) * 0.22;

    const tipX = centerX + Math.sin(steerRadians) * arrowLength;
    const tipY = baseY - Math.cos(steerRadians) * arrowLength;

    ctx.strokeStyle = 'rgba(255, 107, 53, 0.7)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(centerX, baseY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.setLineDash([]);

    const headLength = 10;
    const angle = Math.atan2(tipY - baseY, tipX - centerX);
    ctx.fillStyle = 'rgba(255, 107, 53, 0.9)';
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - headLength * Math.cos(angle - 0.4), tipY - headLength * Math.sin(angle - 0.4));
    ctx.lineTo(tipX - headLength * Math.cos(angle + 0.4), tipY - headLength * Math.sin(angle + 0.4));
    ctx.closePath();
    ctx.fill();
  }

  onMouseMove(event: MouseEvent): void {
    if (!this.result?.heatmap) return;
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    const col = Math.floor((px / rect.width) * this.result.heatmap[0].length);
    const rows = this.result.heatmap.length;
    const row = rows - 1 - Math.floor((py / rect.height) * rows);
    const intensity = this.result.heatmap[row]?.[col] ?? 0;
    this.hoverInfo = { x: px, y: py, intensity };
  }

  onMouseLeave(): void {
    this.hoverInfo = null;
  }

  private valueToColor(value: number): [number, number, number] {
    if (!Number.isFinite(value) || value < 0) return this.COLORMAP[0];
    const index = Math.min(255, Math.floor(value * 255));
    return this.COLORMAP[index];
  }

  private buildColormap(): [number, number, number][] {
    const stops: [number, [number, number, number]][] = [
      [0, [8, 9, 48]],
      [0.10, [24, 15, 114]],
      [0.20, [55, 23, 148]],
      [0.30, [86, 52, 157]],
      [0.40, [113, 82, 165]],
      [0.50, [33, 145, 140]],
      [0.60, [94, 201, 97]],
      [0.70, [188, 223, 52]],
      [0.85, [253, 231, 37]],
      [1.0, [255, 255, 255]],
    ];

    const map: [number, number, number][] = [];
    for (let index = 0; index < 256; index++) {
      const t = index / 255;
      let low = stops[0];
      let high = stops[stops.length - 1];
      for (let stop = 0; stop < stops.length - 1; stop++) {
        if (t >= stops[stop][0] && t <= stops[stop + 1][0]) {
          low = stops[stop];
          high = stops[stop + 1];
          break;
        }
      }
      const range = high[0] - low[0];
      const fraction = range === 0 ? 0 : (t - low[0]) / range;
      map.push([
        Math.round(low[1][0] + fraction * (high[1][0] - low[1][0])),
        Math.round(low[1][1] + fraction * (high[1][1] - low[1][1])),
        Math.round(low[1][2] + fraction * (high[1][2] - low[1][2])),
      ]);
    }
    return map;
  }
}
