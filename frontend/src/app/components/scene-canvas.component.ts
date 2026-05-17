import {
  Component,
  ElementRef,
  Input,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  Output,
  EventEmitter,
  ChangeDetectionStrategy,
  NgZone,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Body, Detection } from '../models/radar.models';

const S_SZ = 600;
const S_HSZ = 300;
const ARRAY_R = 0.12;
const BODY_COLORS = ['#D85A30', '#1D9E75', '#9b59b6', '#e67e22', '#2980b9'];

@Component({
  selector: 'app-scene-canvas',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel">
      <div class="panel-title">scene — drag bodies · right-click to add</div>
      <canvas #sceneCanvas
              [width]="600" [height]="600"
              (mousedown)="onMouseDown($event)"
              (mousemove)="onMouseMove($event)"
              (mouseup)="onMouseUp()"
              (mouseleave)="onMouseUp()"
              (contextmenu)="onContextMenu($event)"
              (touchstart)="onTouchStart($event)"
              (touchmove)="onTouchMove($event)"
              (touchend)="onTouchEnd()">
      </canvas>
    </div>
  `,
})
export class SceneCanvasComponent implements AfterViewInit, OnDestroy {
  @ViewChild('sceneCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;
  @Input() scanAngle = 0;
  @Input() beamWidth = 45;
  @Input() M = 16;
  @Input() bodies: Body[] = [];
  @Input() detections: Detection[] = [];
  @Input() scanMode = 'broad';


  @Output() bodyMoved = new EventEmitter<{ bodyId: number; x: number; y: number }>();
  @Output() bodyAdded = new EventEmitter<{ x: number; y: number }>();

  private ctx!: CanvasRenderingContext2D;
  private dragging: number | null = null;
  private dragOff = { x: 0, y: 0 };
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;
  private dirty = false;
  private cachedDark = true;

  constructor(private zone: NgZone) {}

  ngAfterViewInit(): void {
    this.ctx = this.canvasRef.nativeElement.getContext('2d')!;
    this.cachedDark = window.matchMedia('(prefers-color-scheme:dark)').matches;
    // Start a render loop outside Angular to avoid triggering change detection
    this.zone.runOutsideAngular(() => this.renderLoop());
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }

  /** Called by parent to schedule a repaint */
  markDirty(): void {
    this.dirty = true;
  }

  /** Lightweight setter – parent calls this directly instead of @Input binding */
  updateState(
    scanAngle: number,
    beamWidth: number,
    M: number,
    bodies: Body[],
    detections: Detection[],
    scanMode: string,
  ): void {
    this.scanAngle = scanAngle;
    this.beamWidth = beamWidth;
    this.M = M;
    this.bodies = bodies;
    this.detections = detections;
    this.scanMode = scanMode;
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

  private w2p(wx: number, wy: number): { x: number; y: number } {
    return { x: S_HSZ + wx * S_HSZ * 0.93, y: S_HSZ + wy * S_HSZ * 0.93 };
  }

  private p2w(px: number, py: number): { x: number; y: number } {
    return { x: (px - S_HSZ) / (S_HSZ * 0.93), y: (py - S_HSZ) / (S_HSZ * 0.93) };
  }

  private scaleXY(e: MouseEvent): { x: number; y: number } {
    const r = this.canvasRef.nativeElement.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (S_SZ / r.width), y: (e.clientY - r.top) * (S_SZ / r.height) };
  }

  private scaleTouchXY(t: Touch): { x: number; y: number } {
    const r = this.canvasRef.nativeElement.getBoundingClientRect();
    return { x: (t.clientX - r.left) * (S_SZ / r.width), y: (t.clientY - r.top) * (S_SZ / r.height) };
  }

  private bodyDotR(b: Body): number {
    return 5 + b.size * 14;
  }

  private angleDiff(a: number, b: number): number {
    const d = a - b;
    return ((d % 360) + 540) % 360 - 180;
  }

  // ── pointer events ──

  onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    const p = this.scaleXY(e);
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const bp = this.w2p(this.bodies[i].x, this.bodies[i].y);
      if (Math.hypot(p.x - bp.x, p.y - bp.y) < this.bodyDotR(this.bodies[i]) + 14) {
        this.dragging = this.bodies[i].id;
        this.dragOff = { x: p.x - bp.x, y: p.y - bp.y };
        return;
      }
    }
  }

  onMouseMove(e: MouseEvent): void {
    if (this.dragging === null) return;
    const p = this.scaleXY(e);
    const w = this.p2w(p.x - this.dragOff.x, p.y - this.dragOff.y);
    this.bodyMoved.emit({
      bodyId: this.dragging,
      x: Math.max(-0.97, Math.min(0.97, w.x)),
      y: Math.max(-0.97, Math.min(0.97, w.y)),
    });
  }

  onMouseUp(): void {
    this.dragging = null;
  }

  onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const scaled = this.scaleXY(e);
    const w = this.p2w(scaled.x, scaled.y);
    this.bodyAdded.emit({ x: w.x, y: w.y });
  }

  onTouchStart(e: TouchEvent): void {
    e.preventDefault();
    const p = this.scaleTouchXY(e.touches[0]);
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const bp = this.w2p(this.bodies[i].x, this.bodies[i].y);
      if (Math.hypot(p.x - bp.x, p.y - bp.y) < this.bodyDotR(this.bodies[i]) + 14) {
        this.dragging = this.bodies[i].id;
        this.dragOff = { x: p.x - bp.x, y: p.y - bp.y };
        break;
      }
    }
    this.longPressTimer = setTimeout(() => {
      if (this.dragging === null) {
        const w = this.p2w(p.x, p.y);
        this.bodyAdded.emit({ x: w.x, y: w.y });
      }
      this.longPressTimer = null;
    }, 600);
  }

  onTouchMove(e: TouchEvent): void {
    e.preventDefault();
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    if (this.dragging === null) return;
    const p = this.scaleTouchXY(e.touches[0]);
    const w = this.p2w(p.x - this.dragOff.x, p.y - this.dragOff.y);
    this.bodyMoved.emit({
      bodyId: this.dragging,
      x: Math.max(-0.97, Math.min(0.97, w.x)),
      y: Math.max(-0.97, Math.min(0.97, w.y)),
    });
  }

  onTouchEnd(): void {
    this.dragging = null;
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  // ── drawing ──

  draw(): void {
    const ctx = this.ctx;
    const HSZ = S_HSZ;
    const SZ = S_SZ;
    ctx.clearRect(0, 0, SZ, SZ);

    const dark = this.cachedDark;
    const gc = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)';
    const tc = dark ? 'rgba(255,255,255,0.50)' : 'rgba(0,0,0,0.45)';

    // Grid circles
    ctx.strokeStyle = gc;
    ctx.lineWidth = 1;
    for (const r of [0.25, 0.5, 0.75, 1]) {
      ctx.beginPath();
      ctx.arc(HSZ, HSZ, r * HSZ * 0.93, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let a = 0; a < 360; a += 45) {
      const r = (a * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(HSZ, HSZ);
      ctx.lineTo(HSZ + Math.cos(r) * HSZ * 0.93, HSZ + Math.sin(r) * HSZ * 0.93);
      ctx.stroke();
    }

    // Beam
    const bRad = (this.scanAngle * Math.PI) / 180;
    const halfBW = ((this.beamWidth / 2) * Math.PI) / 180;
    ctx.save();
    ctx.fillStyle = 'rgba(186,117,23,0.10)';
    ctx.beginPath();
    ctx.moveTo(HSZ, HSZ);
    ctx.arc(HSZ, HSZ, HSZ * 0.92, bRad - halfBW, bRad + halfBW);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#BA7517';
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.moveTo(HSZ, HSZ);
    ctx.lineTo(HSZ + Math.cos(bRad) * HSZ * 0.92, HSZ + Math.sin(bRad) * HSZ * 0.92);
    ctx.stroke();

    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.moveTo(HSZ, HSZ);
    ctx.lineTo(HSZ + Math.cos(bRad - halfBW) * HSZ * 0.92, HSZ + Math.sin(bRad - halfBW) * HSZ * 0.92);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(HSZ, HSZ);
    ctx.lineTo(HSZ + Math.cos(bRad + halfBW) * HSZ * 0.92, HSZ + Math.sin(bRad + halfBW) * HSZ * 0.92);
    ctx.stroke();
    ctx.restore();

    // Array elements
    for (let i = 0; i < this.M; i++) {
      const a = (2 * Math.PI * i) / this.M;
      const eDeg = ((a * 180) / Math.PI + 360) % 360;
      const diff = Math.abs(this.angleDiff(eDeg, this.scanAngle));
      const active = diff < this.beamWidth;
      ctx.fillStyle = active ? '#2a6fb5' : '#378ADD';
      ctx.globalAlpha = active ? 1 : 0.35;
      ctx.beginPath();
      ctx.arc(
        HSZ + Math.cos(a) * ARRAY_R * HSZ * 0.93,
        HSZ + Math.sin(a) * ARRAY_R * HSZ * 0.93,
        active ? 6 : 4,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Bodies
    ctx.save();
    this.bodies.forEach((b, i) => {
      const p = this.w2p(b.x, b.y);
      const dotR = this.bodyDotR(b);
      const col = BODY_COLORS[i % BODY_COLORS.length];

      ctx.globalAlpha = 0.2;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(HSZ, HSZ);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      ctx.globalAlpha = 0.85;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotR + 3, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = 1;
      ctx.fillStyle = tc;
      ctx.font = '11px system-ui,sans-serif';
      ctx.fillText(`Body ${b.id} s=${b.size.toFixed(2)}`, p.x + dotR + 4, p.y + 4);
    });
    ctx.restore();

    // Detection markers
    ctx.save();
    this.detections.forEach((det, i) => {
      const a = (det.angle * Math.PI) / 180;
      const rEst = Math.max(0.05, Math.min(1, det.estDist)) * HSZ * 0.93;
      const cx = HSZ + Math.cos(a) * rEst;
      const cy = HSZ + Math.sin(a) * rEst;
      ctx.strokeStyle = '#e74c3c';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.7;
      const circR = 6 + det.estSize * 8;
      ctx.beginPath();
      ctx.arc(cx, cy, circR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy);
      ctx.lineTo(cx + 4, cy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 4);
      ctx.lineTo(cx, cy + 4);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#e74c3c';
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillText(`D${i + 1} s\u2248${det.estSize.toFixed(2)}`, cx + circR + 4, cy - 2);
    });
    ctx.restore();



    // Cardinal labels
    ctx.fillStyle = tc;
    ctx.font = '14px system-ui,sans-serif';
    ctx.fillText('0\u00b0', HSZ - 8, 16);
    ctx.fillText('90\u00b0', SZ - 28, HSZ + 5);
    ctx.fillText('180\u00b0', HSZ - 12, SZ - 5);
    ctx.fillText('270\u00b0', 2, HSZ + 5);
  }
}
