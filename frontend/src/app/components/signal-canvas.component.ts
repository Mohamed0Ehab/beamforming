import {
  Component,
  ElementRef,
  Input,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  ChangeDetectionStrategy,
  NgZone,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Body, Detection } from '../models/radar.models';

const SIG_W = 1200;
const SIG_H = 320;
const BODY_COLORS = ['#D85A30', '#1D9E75', '#9b59b6', '#e67e22', '#2980b9'];

@Component({
  selector: 'app-signal-canvas',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel" style="margin-bottom:12px">
      <div class="panel-title">received signal vs scan angle (0\u00b0\u2013360\u00b0)</div>
      <canvas #signalCanvas [width]="1200" [height]="320"></canvas>
    </div>
  `,
})
export class SignalCanvasComponent implements AfterViewInit, OnDestroy {
  @ViewChild('signalCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;
  @Input() scanAngle = 0;
  @Input() beamWidth = 45;
  @Input() sigBuf: number[] = [];
  @Input() peakBuf: number[] = [];
  @Input() written: number[] = [];
  @Input() stableMaxV = 0.01;
  @Input() detectionThreshold = 0.2;
  @Input() bodies: Body[] = [];
  @Input() detections: Detection[] = [];
  @Input() bufN = 720;

  private ctx!: CanvasRenderingContext2D;
  private rafId: number | null = null;
  private dirty = false;
  private cachedDark = true;

  constructor(private zone: NgZone) {}

  ngAfterViewInit(): void {
    this.ctx = this.canvasRef.nativeElement.getContext('2d')!;
    this.cachedDark = window.matchMedia('(prefers-color-scheme:dark)').matches;
    this.zone.runOutsideAngular(() => this.renderLoop());
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }

  /** Imperative state push — avoids Angular input diffing overhead */
  updateState(
    scanAngle: number,
    beamWidth: number,
    sigBuf: number[],
    peakBuf: number[],
    written: number[],
    stableMaxV: number,
    detectionThreshold: number,
    bodies: Body[],
    detections: Detection[],
    bufN: number,
  ): void {
    this.scanAngle = scanAngle;
    this.beamWidth = beamWidth;
    this.sigBuf = sigBuf;
    this.peakBuf = peakBuf;
    this.written = written;
    this.stableMaxV = stableMaxV;
    this.detectionThreshold = detectionThreshold;
    this.bodies = bodies;
    this.detections = detections;
    this.bufN = bufN;
    this.dirty = true;
  }

  private renderLoop(): void {
    this.rafId = requestAnimationFrame(() => {
      if (this.dirty && this.ctx) {
        this.dirty = false;
        this.draw();
      }
      this.renderLoop();
    });
  }

  draw(): void {
    const ctx = this.ctx;
    const W = SIG_W;
    const H = SIG_H;
    ctx.clearRect(0, 0, W, H);

    const dark = this.cachedDark;
    const gc = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)';
    const tc = dark ? 'rgba(255,255,255,0.50)' : 'rgba(0,0,0,0.45)';
    const N = this.sigBuf.length;

    const maxV = this.stableMaxV > 0.01 ? this.stableMaxV * 1.15 : 0.01;

    // Find current max for threshold
    let currentMax = 0;
    for (let i = 0; i < N; i++) {
      if (this.written[i] && this.peakBuf[i] > currentMax) {
        currentMax = this.peakBuf[i];
      }
    }
    if (currentMax < 0.01) currentMax = 0.01;

    const pL = 60;
    const pR = 20;
    const pT = 16;
    const pB = 44;
    const w = W - pL - pR;
    const h = H - pT - pB;

    // Grid
    ctx.strokeStyle = gc;
    ctx.lineWidth = 1;
    ctx.fillStyle = tc;
    ctx.font = '12px system-ui,sans-serif';
    for (let g = 0; g <= 4; g++) {
      const y = pT + h - (g / 4) * h;
      ctx.beginPath();
      ctx.moveTo(pL, y);
      ctx.lineTo(pL + w, y);
      ctx.stroke();
      ctx.fillText(((g / 4) * maxV).toFixed(2), 2, y + 4);
    }
    for (let d = 0; d <= 360; d += 30) {
      const x = pL + (d / 360) * w;
      ctx.beginPath();
      ctx.moveTo(x, pT);
      ctx.lineTo(x, pT + h);
      ctx.stroke();
      ctx.fillText(d + '\u00b0', x - 10, pT + h + 18);
    }

    // Threshold line
    if (currentMax > 0.01) {
      const tY = pT + h - ((this.detectionThreshold * currentMax) / maxV) * h;
      ctx.save();
      ctx.strokeStyle = '#e74c3c';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      ctx.moveTo(pL, tY);
      ctx.lineTo(pL + w, tY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#e74c3c';
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillText('threshold', pL + w - 52, tY - 3);
      ctx.restore();
    }

    // Peak hold trace
    ctx.beginPath();
    ctx.strokeStyle = dark ? 'rgba(55,138,221,0.25)' : 'rgba(55,138,221,0.15)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    for (let i = 0; i < N; i++) {
      const x = pL + (i / (N - 1)) * w;
      const val = this.written[i] ? Math.min(this.peakBuf[i] / maxV, 1) : 0;
      const y = pT + h - val * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Signal fill
    ctx.beginPath();
    ctx.moveTo(pL, pT + h);
    for (let i = 0; i < N; i++) {
      const x = pL + (i / (N - 1)) * w;
      const val = this.written[i] ? Math.min(this.sigBuf[i] / maxV, 1) : 0;
      ctx.lineTo(x, pT + h - val * h);
    }
    ctx.lineTo(pL + w, pT + h);
    ctx.closePath();
    ctx.fillStyle = dark ? 'rgba(55,138,221,0.15)' : 'rgba(55,138,221,0.10)';
    ctx.fill();

    // Signal line
    ctx.beginPath();
    ctx.strokeStyle = '#378ADD';
    ctx.lineWidth = 2;
    for (let i = 0; i < N; i++) {
      const x = pL + (i / (N - 1)) * w;
      const val = this.written[i] ? Math.min(this.sigBuf[i] / maxV, 1) : 0;
      const y = pT + h - val * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Body markers (ground truth)
    ctx.save();
    this.bodies.forEach((b, idx) => {
      const dist = Math.hypot(b.x, b.y);
      if (dist < 0.03) return;
      const angDeg = ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360;
      const bufIdx = Math.round((angDeg / 360) * N) % N;
      if (!this.written[bufIdx]) return;
      const x = pL + (bufIdx / (N - 1)) * w;
      const val = Math.min(this.peakBuf[bufIdx] / maxV, 1);
      const y = pT + h - val * h;
      const col = BODY_COLORS[idx % BODY_COLORS.length];

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.3;
      ctx.beginPath();
      ctx.moveTo(x, pT + h);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = col;
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillText(`Body ${b.id}`, x + 7, y - 4);
    });
    ctx.restore();

    // Detection markers on signal plot
    ctx.save();
    this.detections.forEach((det, i) => {
      const angIdx = Math.round((det.angle / 360) * N) % N;
      const x = pL + (angIdx / (N - 1)) * w;
      const val = this.written[angIdx] ? Math.min(this.peakBuf[angIdx] / maxV, 1) : 0.5;
      const y = pT + h - val * h;
      ctx.strokeStyle = '#e74c3c';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.arc(x, y - 8, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#e74c3c';
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillText(`D${i + 1} s\u2248${det.estSize.toFixed(2)}`, x + 12, y - 12);
    });
    ctx.restore();

    // Scan line
    ctx.save();
    const bx = pL + (this.scanAngle / 360) * w;
    ctx.strokeStyle = '#BA7517';
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    ctx.moveTo(bx, pT);
    ctx.lineTo(bx, pT + h);
    ctx.stroke();
    const halfBWpx = (this.beamWidth / 720) * w;
    ctx.fillStyle = 'rgba(186,117,23,0.08)';
    ctx.fillRect(bx - halfBWpx, pT, halfBWpx * 2, h);
    ctx.restore();

    // Axis labels
    ctx.fillStyle = tc;
    ctx.font = '12px system-ui,sans-serif';
    ctx.fillText('scan angle \u2192', pL + w / 2 - 35, H - 4);
    ctx.fillText(`beam: ${this.beamWidth.toFixed(1)}\u00b0`, pL, H - 4);
  }
}
