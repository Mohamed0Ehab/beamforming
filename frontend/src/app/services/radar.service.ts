import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { RadarState } from '../models/radar.models';

@Injectable({ providedIn: 'root' })
export class RadarService implements OnDestroy {
  private ws: WebSocket | null = null;
  private stateSubject = new BehaviorSubject<RadarState | null>(null);
  public state$: Observable<RadarState | null> = this.stateSubject.asObservable();

  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private shouldReconnect = false;

  /** Pending state from last WS message — coalesced via rAF */
  private pendingState: RadarState | null = null;
  private rafId: number | null = null;

  constructor(private zone: NgZone) {}

  start(): void {
    if (this.shouldReconnect && this.ws) {
      return;
    }

    this.shouldReconnect = true;
    clearTimeout(this.reconnectTimer);
    this.zone.runOutsideAngular(() => this.connect());
  }

  stop(): void {
    this.shouldReconnect = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.pendingState = null;
    this.ws?.close();
    this.ws = null;
  }

  private connect(): void {
    if (!this.shouldReconnect || (this.ws && this.ws.readyState === WebSocket.OPEN)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const host = window.location.host;
    this.ws = new WebSocket(`${protocol}://${host}/ws/radar/`);

    this.ws.onmessage = (event) => {
      try {
        this.pendingState = JSON.parse(event.data);
        this.scheduleFlush();
      } catch (e) {
        console.error('Failed to parse state:', e);
      }
    };

    this.ws.onclose = () => {
      this.ws = null;
      if (!this.shouldReconnect) {
        return;
      }
      console.warn('WebSocket closed, reconnecting in 2s…');
      this.reconnectTimer = setTimeout(() => this.connect(), 2000);
    };

    this.ws.onerror = (err) => {
      console.error('WebSocket error:', err);
      this.ws?.close();
    };
  }

  /**
   * Coalesce rapid WS messages into one change-detection cycle per
   * animation frame.  The rAF callback re-enters NgZone so Angular
   * picks up the new state exactly once.
   */
  private scheduleFlush(): void {
    if (this.rafId !== null) return;           // already scheduled
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      const s = this.pendingState;
      if (s) {
        this.zone.run(() => this.stateSubject.next(s));
      }
    });
  }

  send(msg: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  setMode(mode: string): void {
    this.send({ cmd: 'setMode', mode });
  }

  setParam(key: string, value: number): void {
    this.send({ cmd: 'setParam', key, value });
  }

  addBody(x?: number, y?: number): void {
    this.send({ cmd: 'addBody', x, y });
  }

  deleteBody(bodyId: number): void {
    this.send({ cmd: 'deleteBody', bodyId });
  }

  moveBody(bodyId: number, x: number, y: number): void {
    this.send({ cmd: 'moveBody', bodyId, x, y });
  }

  resizeBody(bodyId: number, size: number): void {
    this.send({ cmd: 'resizeBody', bodyId, size });
  }

  ngOnDestroy(): void {
    this.stop();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }
}
