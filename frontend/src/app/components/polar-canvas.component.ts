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
import { Detection } from '../models/radar.models';

const P_SZ = 600;
const P_HSZ = 300;

@Component({
  selector: 'app-polar-canvas',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel">
      <div class="panel-title">polar display (PPI)</div>
      <canvas #polarCanvas [width]="600" [height]="600"></canvas>
    </div>
  `,
})
export class PolarCanvasComponent implements AfterViewInit, OnDestroy {
  @ViewChild('polarCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;
  @Input() scanAngle = 0;
  @Input() sigBuf: number[] = [];
  @Input() peakBuf: number[] = [];
  @Input() written: number[] = [];
  @Input() stableMaxV = 0.01;
  @Input() bufN = 720;
  @Input() bufStep = 2;
  @Input() detections: Detection[] = [];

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
    sigBuf: number[],
    peakBuf: number[],
    written: number[],
    stableMaxV: number,
    bufN: number,
    bufStep: number,
    detections: Detection[],
  ): void {
    this.scanAngle = scanAngle;
    this.sigBuf = sigBuf;
    this.peakBuf = peakBuf;
    this.written = written;
    this.stableMaxV = stableMaxV;
    this.bufN = bufN;
    this.bufStep = bufStep;
    this.detections = detections;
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
    const SZ = P_SZ;
    const HSZ = P_HSZ;
    ctx.clearRect(0, 0, SZ, SZ);

    const dark = this.cachedDark;
    const gc = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)';
    const tc = dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.40)';
    const maxV = this.stableMaxV > 0.01 ? this.stableMaxV * 1.15 : 0.01;
    const N = this.sigBuf.length;

    // Grid
    ctx.strokeStyle = gc;
    ctx.lineWidth = 1;
    for (const r of [0.25, 0.5, 0.75, 1]) {
      ctx.beginPath();
      ctx.arc(HSZ, HSZ, r * HSZ * 0.88, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let a = 0; a < 360; a += 30) {
      const r = (a * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(HSZ, HSZ);
      ctx.lineTo(HSZ + Math.cos(r) * HSZ * 0.88, HSZ + Math.sin(r) * HSZ * 0.88);
      ctx.stroke();
    }

    // Sweep trail
    const bRad = (this.scanAngle * Math.PI) / 180;
    for (let i = 0; i < 20; i++) {
      const ta = bRad - i * 0.03;
      ctx.strokeStyle = `rgba(186,117,23,${0.2 - i * 0.01})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(HSZ, HSZ);
      ctx.lineTo(HSZ + Math.cos(ta) * HSZ * 0.87, HSZ + Math.sin(ta) * HSZ * 0.87);
      ctx.stroke();
    }

    // Signal trace
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= N; i++) {
      const ii = i % N;
      if (!this.written[ii]) continue;
      const angle = (ii / N) * 2 * Math.PI;
      const v = Math.min(this.sigBuf[ii] / maxV, 1) * HSZ * 0.86;
      if (!started) {
        ctx.moveTo(HSZ + Math.cos(angle) * v, HSZ + Math.sin(angle) * v);
        started = true;
      } else {
        ctx.lineTo(HSZ + Math.cos(angle) * v, HSZ + Math.sin(angle) * v);
      }
    }
    if (started) {
      ctx.closePath();
      ctx.fillStyle = dark ? 'rgba(55,138,221,0.18)' : 'rgba(55,138,221,0.12)';
      ctx.fill();
      ctx.strokeStyle = '#378ADD';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Peak hold trace
    ctx.beginPath();
    started = false;
    for (let i = 0; i <= N; i++) {
      const ii = i % N;
      if (!this.written[ii]) continue;
      const angle = (ii / N) * 2 * Math.PI;
      const v = Math.min(this.peakBuf[ii] / maxV, 1) * HSZ * 0.86;
      if (!started) {
        ctx.moveTo(HSZ + Math.cos(angle) * v, HSZ + Math.sin(angle) * v);
        started = true;
      } else {
        ctx.lineTo(HSZ + Math.cos(angle) * v, HSZ + Math.sin(angle) * v);
      }
    }
    if (started) {
      ctx.closePath();
      ctx.strokeStyle = dark ? 'rgba(55,138,221,0.3)' : 'rgba(55,138,221,0.2)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Detection markers
    this.detections.forEach((det, i) => {
      const a = (det.angle * Math.PI) / 180;
      const closestIdx = Math.round((det.angle / 360) * N) % N;
      const v = this.written[closestIdx]
        ? Math.min(this.peakBuf[closestIdx] / maxV, 1) * HSZ * 0.86
        : HSZ * 0.4;
      ctx.save();
      ctx.strokeStyle = '#e74c3c';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.arc(HSZ + Math.cos(a) * v, HSZ + Math.sin(a) * v, 6 + det.estSize * 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#e74c3c';
      ctx.font = '10px system-ui,sans-serif';
      ctx.globalAlpha = 1;
      ctx.fillText(
        `D${i + 1} \u2248${det.estSize.toFixed(2)}`,
        HSZ + Math.cos(a) * v + 10,
        HSZ + Math.sin(a) * v - 6
      );
      ctx.restore();
    });

    // Cardinal labels
    ctx.fillStyle = tc;
    ctx.font = '14px system-ui,sans-serif';
    ctx.fillText('0\u00b0', HSZ - 8, 16);
    ctx.fillText('90\u00b0', SZ - 28, HSZ + 5);
    ctx.fillText('180\u00b0', HSZ - 12, SZ - 5);
    ctx.fillText('270\u00b0', 2, HSZ + 5);
  }
}
