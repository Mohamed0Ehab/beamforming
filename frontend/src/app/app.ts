import {
  Component, OnInit, OnDestroy, inject, effect, signal, ViewChild,
  NgZone, ChangeDetectorRef,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subject, debounceTime, switchMap, takeUntil, Subscription } from 'rxjs';

import { StateService } from './core/services/state.service';
import { SimulationService } from './core/services/simulation.service';
import { SimResult, SimParams } from './shared/models/simulation.models';

import { ControlPanelComponent } from './features/control-panel/control-panel.component';
import { HeatmapViewerComponent } from './features/heatmap-viewer/heatmap-viewer.component';
import { PolarPlotComponent } from './features/polar-plot/polar-plot.component';
import { ArrayGeometryComponent } from './features/array-geometry/array-geometry.component';
import { DebugPanelComponent } from './features/debug-panel/debug-panel.component';
import { FivegTowersComponent } from './features/fiveg-towers/fiveg-towers.component';
import { UltrasoundSimComponent } from './features/ultrasound-sim/ultrasound-sim.component';

// --- Radar imports ---
import { RadarService } from './services/radar.service';
import { RadarState } from './models/radar.models';
import { SidebarComponent } from './components/sidebar.component';
import { SceneCanvasComponent } from './components/scene-canvas.component';
import { PolarCanvasComponent } from './components/polar-canvas.component';
import { SignalCanvasComponent } from './components/signal-canvas.component';
import { DetectionPanelComponent } from './components/detection-panel.component';

type AppTab = 'simulator' | '5g-towers' | 'ultrasound-sim' | 'radar';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    ControlPanelComponent,
    HeatmapViewerComponent,
    PolarPlotComponent,
    ArrayGeometryComponent,
    DebugPanelComponent,
    FivegTowersComponent,
    UltrasoundSimComponent,
    // Radar components
    SidebarComponent,
    SceneCanvasComponent,
    PolarCanvasComponent,
    SignalCanvasComponent,
    DetectionPanelComponent,
  ],
  template: `
    <div class="app-shell">
      <header class="top-bar">
        <div class="logo">
          <span class="logo-icon">BS</span>
          <div class="logo-text">
            <span class="logo-title">BeamSim</span>
            <span class="logo-sub">Phased Array Beamforming Simulator</span>
          </div>
        </div>

        <nav class="tab-nav">
          <button class="tab-btn"
                  [class.active]="activeTab() === 'simulator'"
                  (click)="setTab('simulator')">
            <span class="tab-icon">SIM</span>
            Beamforming
          </button>
          <button class="tab-btn"
                  [class.active]="activeTab() === '5g-towers'"
                  (click)="setTab('5g-towers')">
            <span class="tab-icon">5G</span>
            Towers
          </button>
          <button class="tab-btn"
                  [class.active]="activeTab() === 'ultrasound-sim'"
                  (click)="setTab('ultrasound-sim')">
            <span class="tab-icon">US</span>
            Ultrasound
          </button>
          <button class="tab-btn"
                  [class.active]="activeTab() === 'radar'"
                  (click)="setTab('radar')">
            <span class="tab-icon">RDR</span>
            Radar
          </button>
        </nav>

        <div class="header-right">
          <!-- Simulator header -->
          @if (activeTab() === 'simulator') {
            @if (state.isLoading()) {
              <div class="status-chip loading">
                <div class="spinner-tiny"></div>
                Computing...
              </div>
            } @else if (result) {
              <div class="status-chip ok">
                <span class="dot-ok"></span>
                {{ state.isFrozen() ? 'Paused' : 'Running' }}
                · {{ result.debug.computation_time_ms | number:'1.0-0' }} ms
              </div>
            } @else if (apiError) {
              <div class="status-chip error">
                <span>!</span> Backend offline - start Django on :8000
              </div>
            }

            <div class="param-summary">
              <span class="ps-item">
                <span class="ps-key">f</span>
                <span class="ps-val">{{ formatFreq(state.frequency()) }}</span>
              </span>
              <span class="ps-sep">·</span>
              <span class="ps-item">
                <span class="ps-key">N</span>
                <span class="ps-val">{{ state.numElements() }}</span>
              </span>
              <span class="ps-sep">·</span>
              <span class="ps-item">
                <span class="ps-key">steer</span>
                <span class="ps-val">{{ state.steeringAngle() | number:'1.0-0' }} deg</span>
              </span>
              <span class="ps-sep">·</span>
              <span class="ps-item">
                <span class="ps-key">lambda</span>
                <span class="ps-val">{{ state.wavelength_mm() | number:'1.1-1' }} mm</span>
              </span>
            </div>

            <button
              class="hdr-btn"
              [class.active]="state.isFrozen()"
              (click)="state.toggleFreeze()"
              [attr.data-tooltip]="state.isFrozen()
                ? 'Resume wave motion'
                : 'Freeze wave motion'">
              {{ state.isFrozen() ? 'Resume' : 'Freeze' }}
            </button>
          }

          <!-- 5G header -->
          @if (activeTab() === '5g-towers') {
            <div class="status-chip ok">
              <span class="dot-ok"></span>
              3 Towers · 2 Users · Live
            </div>
          }

          <!-- Ultrasound header -->
          @if (activeTab() === 'ultrasound-sim') {
            <div class="status-chip ok">
              <span class="dot-ok"></span>
              Editable Phantom · {{ state.isFrozen() ? 'Frozen' : 'Live' }}
            </div>

            <button
              class="hdr-btn"
              [class.active]="state.isFrozen()"
              (click)="state.toggleFreeze()"
              [attr.data-tooltip]="state.isFrozen()
                ? 'Resume wave motion'
                : 'Freeze wave motion'">
              {{ state.isFrozen() ? 'Resume' : 'Freeze' }}
            </button>
          }

          <!-- Radar header -->
          @if (activeTab() === 'radar') {
            @if (radarState) {
              <div class="status-chip ok">
                <span class="dot-ok"></span>
                360° Radar · {{ radarState.scanMode }} · Live
              </div>
            } @else {
              <div class="status-chip error">
                <span>!</span> Backend offline - start Django on :8000
              </div>
            }
          }
        </div>
      </header>

      <!-- ==================== Simulator Tab ==================== -->
      @if (activeTab() === 'simulator') {
        <main class="main-grid">
          <aside class="panel panel-left glass-panel">
            <app-control-panel />
          </aside>
          <div class="panel panel-heatmap glass-panel">
            <app-heatmap-viewer [result]="result" />
          </div>
          <div class="panel panel-polar glass-panel">
            <app-polar-plot [result]="result" />
          </div>
          <div class="panel panel-geometry glass-panel">
            <app-array-geometry [result]="result" />
          </div>
          <div class="panel panel-debug glass-panel">
            <app-debug-panel [result]="result" />
          </div>
        </main>
      }

      <!-- ==================== 5G Tab ==================== -->
      @if (activeTab() === '5g-towers') {
        <main class="fiveg-main">
          <app-fiveg-towers />
        </main>
      }

      <!-- ==================== Ultrasound Tab ==================== -->
      @if (activeTab() === 'ultrasound-sim') {
        <main class="ultrasound-main">
          <app-ultrasound-sim />
        </main>
      }

      <!-- ==================== Radar Tab ==================== -->
      @if (activeTab() === 'radar') {
        <main class="radar-layout">
          <!-- Left: main radar content -->
          <div class="radar-content">
            @if (radarState) {
              <!-- Canvas row -->
              <div class="radar-canvases">
                <app-scene-canvas #sceneRef
                  (bodyMoved)="onBodyMoved($event)"
                  (bodyAdded)="onBodyAdded($event)">
                </app-scene-canvas>

                <app-polar-canvas #polarRef>
                </app-polar-canvas>
              </div>

              <!-- Signal plot -->
              <app-signal-canvas #signalRef>
              </app-signal-canvas>

              <!-- Detection results -->
              <app-detection-panel
                [detections]="radarState.detections"
                [truth]="radarState.truth"
                [fullSweepDone]="radarState.fullSweepDone"
                [sweepPct]="radarState.sweepPct"
                [scanMode]="radarState.scanMode">
              </app-detection-panel>
            } @else {
              <div class="radar-connecting">
                <div class="radar-spin"></div>
                <p>Connecting to radar engine…</p>
                <p class="radar-hint">
                  Make sure the Django backend is running on port 8000
                </p>
              </div>
            }
          </div>

          <!-- Right: sidebar -->
          <app-sidebar class="radar-sidebar"
            [scanMode]="radarState?.scanMode ?? 'broad'"
            [modeLabel]="radarState?.modeLabel ?? ''"
            [modeDesc]="radarState?.modeDesc ?? ''"
            [M]="radarState?.M ?? 16"
            [beamWidthOverride]="radarState?.beamWidthOverride ?? 0"
            [noise]="radarState?.noise ?? 0.06"
            [scanSpeed]="radarState?.scanSpeed ?? 2"
            [detectionThreshold]="radarState?.detectionThreshold ?? 0.2"
            [bodies]="radarState?.bodies ?? []"
            (modeChange)="onModeChange($event)"
            (paramChange)="onParamChange($event)"
            (addBody)="onBodyAdded()"
            (deleteBody)="onBodyDeleted($event)"
            (resizeBody)="onBodyResized($event)">
          </app-sidebar>
        </main>
      }
    </div>
  `,
  styles: [`
    /* ===== Shell ===== */
    .app-shell {
      display: flex;
      flex-direction: column;
      height: 100vh;
      width: 100vw;
      overflow: hidden;
      background: var(--bg-base);
      background-image:
        linear-gradient(rgba(0,212,255,0.025) 1px, transparent 1px),
        linear-gradient(90deg, rgba(0,212,255,0.025) 1px, transparent 1px);
      background-size: 40px 40px;
    }

    /* ===== Top bar ===== */
    .top-bar {
      flex-shrink: 0;
      min-height: 56px;
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 0 20px;
      background: rgba(8, 12, 24, 0.95);
      border-bottom: 1px solid var(--border);
      backdrop-filter: blur(10px);
      z-index: 10;
    }

    .logo {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }

    .logo-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      border-radius: 10px;
      border: 1px solid rgba(0,212,255,0.3);
      color: var(--cyan);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      background: rgba(0,212,255,0.08);
    }

    .logo-text {
      display: flex;
      flex-direction: column;
      line-height: 1.1;
    }

    .logo-title {
      font-size: 16px;
      font-weight: 700;
      color: var(--cyan);
      letter-spacing: 0.04em;
      text-shadow: 0 0 12px var(--cyan-glow);
    }

    .logo-sub {
      font-size: 9.5px;
      color: var(--text-muted);
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    /* ===== Tab nav ===== */
    .tab-nav {
      display: flex;
      gap: 2px;
      background: rgba(0,0,0,0.3);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: 3px;
      flex-shrink: 0;
    }

    .tab-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 14px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 12px;
      font-weight: 500;
      font-family: var(--font-ui);
      cursor: pointer;
      transition: all var(--transition-fast);
      white-space: nowrap;
    }

    .tab-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 22px;
      height: 18px;
      padding: 0 4px;
      border-radius: 999px;
      background: rgba(255,255,255,0.06);
      font-size: 9px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .tab-btn:hover {
      color: var(--text-secondary);
      background: var(--bg-hover);
    }

    .tab-btn.active {
      background: var(--bg-active);
      color: var(--cyan);
      border: 1px solid var(--border-active);
      box-shadow: 0 0 8px var(--cyan-glow);
    }

    /* ===== Header right ===== */
    .header-right {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-left: auto;
    }

    .status-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 500;
      padding: 4px 12px;
      border-radius: 20px;
      font-family: var(--font-mono);
    }

    .status-chip.loading {
      background: rgba(0,212,255,0.1);
      border: 1px solid rgba(0,212,255,0.3);
      color: var(--cyan);
    }
    .status-chip.ok {
      background: rgba(0,255,157,0.08);
      border: 1px solid rgba(0,255,157,0.25);
      color: var(--green);
    }
    .status-chip.error {
      background: rgba(255,107,53,0.1);
      border: 1px solid rgba(255,107,53,0.3);
      color: var(--orange);
    }

    .dot-ok {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 6px var(--green);
      animation: pulse-glow 2s infinite;
    }

    .spinner-tiny {
      width: 12px;
      height: 12px;
      border: 1.5px solid rgba(0,212,255,0.3);
      border-top-color: var(--cyan);
      border-radius: 50%;
      animation: rotate-slow 0.7s linear infinite;
    }

    .param-summary {
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(0,212,255,0.04);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px 12px;
    }

    .ps-item { display: flex; align-items: center; gap: 4px; }
    .ps-key { font-size: 10px; color: var(--text-muted); font-style: italic; }
    .ps-val {
      font-size: 11px;
      color: var(--cyan);
      font-family: var(--font-mono);
      font-weight: 600;
    }
    .ps-sep { color: var(--text-muted); font-size: 12px; }

    .hdr-btn {
      min-width: 78px;
      height: 32px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: transparent;
      color: var(--text-secondary);
      cursor: pointer;
      font-size: 11px;
      font-weight: 600;
      transition: all var(--transition-fast);
    }

    .hdr-btn:hover {
      border-color: var(--border-hover);
      background: var(--bg-hover);
    }
    .hdr-btn.active {
      border-color: var(--cyan);
      color: var(--cyan);
      background: var(--bg-active);
    }

    /* ===== Simulator grid ===== */
    .main-grid {
      flex: 1;
      display: grid;
      grid-template-columns: 280px minmax(0, 1.35fr) minmax(300px, 0.85fr);
      grid-template-rows: minmax(340px, 1fr) 220px;
      gap: 12px;
      padding: 12px;
      overflow: hidden;
      min-height: 0;
    }

    .panel {
      overflow: hidden;
      min-height: 0;
      animation: fadeIn 0.4s ease both;
      border: 1px solid rgba(0,212,255,0.08);
      box-shadow:
        inset 0 1px 0 rgba(255,255,255,0.02),
        0 10px 24px rgba(0,0,0,0.18);
    }

    .panel-left    { grid-column: 1; grid-row: 1 / span 2; }
    .panel-heatmap { grid-column: 2; grid-row: 1; }
    .panel-polar   { grid-column: 3; grid-row: 1; }
    .panel-geometry{ grid-column: 2; grid-row: 2; }
    .panel-debug   { grid-column: 3; grid-row: 2; }

    /* ===== 5G / Ultrasound ===== */
    .fiveg-main,
    .ultrasound-main {
      flex: 1;
      min-height: 0;
      animation: fadeIn 0.3s ease both;
    }

    .fiveg-main      { overflow-y: auto; }
    .ultrasound-main  { overflow: hidden; }

    /* ===== Radar layout: content left, sidebar right ===== */
    .radar-layout {
      flex: 1;
      display: flex;
      overflow: hidden;
      animation: fadeIn 0.3s ease both;
    }

    .radar-content {
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 20px 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,0.08) transparent;
    }

    .radar-content::-webkit-scrollbar { width: 6px; }
    .radar-content::-webkit-scrollbar-track { background: transparent; }
    .radar-content::-webkit-scrollbar-thumb {
      background: rgba(255,255,255,0.08);
      border-radius: 3px;
    }

    .radar-sidebar {
      flex-shrink: 0;
      order: 1;               /* force right side */
    }

    .radar-canvases {
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
    }

    .radar-canvases app-scene-canvas,
    .radar-canvases app-polar-canvas {
      flex: 1;
      min-width: 300px;
    }

    .radar-connecting {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      color: var(--text-muted);
    }

    .radar-connecting p {
      font-size: 14px;
      margin: 0;
    }

    .radar-connecting .radar-hint {
      font-size: 11px;
      opacity: 0.6;
    }

    .radar-spin {
      width: 28px;
      height: 28px;
      border: 2px solid var(--border, rgba(255,255,255,0.1));
      border-top-color: var(--cyan, #378ADD);
      border-radius: 50%;
      animation: rotate-slow 0.8s linear infinite;
    }

    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(6px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    @keyframes rotate-slow {
      to { transform: rotate(360deg); }
    }

    @keyframes pulse-glow {
      0%, 100% { opacity: 1; }
      50%      { opacity: 0.5; }
    }

    /* ===== Responsive ===== */
    @media (max-width: 1100px) {
      .radar-layout {
        flex-direction: column;
      }

      .radar-sidebar {
        order: 0;              /* sidebar on top when stacked */
      }

      .radar-canvases {
        flex-direction: column;
      }
    }

    @media (max-width: 768px) {
      .radar-content {
        padding: 12px;
        gap: 12px;
      }
    }
  `]
})
export class AppComponent implements OnInit, OnDestroy {
  // --- BeamSim ---
  state = inject(StateService);
  private simSvc = inject(SimulationService);

  activeTab = signal<AppTab>('simulator');
  result: SimResult | null = null;
  apiError = false;

  private trigger$ = new Subject<SimParams>();
  private destroy$ = new Subject<void>();

  // --- Radar ---
  radarState: RadarState | null = null;
  private radarSub!: Subscription;

  @ViewChild('sceneRef') sceneCanvas?: SceneCanvasComponent;
  @ViewChild('polarRef') polarCanvas?: PolarCanvasComponent;
  @ViewChild('signalRef') signalCanvas?: SignalCanvasComponent;

  private zone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);

  constructor(private radar: RadarService) {
    // Re-trigger simulation whenever params change
    effect(() => {
      const params = this.state.params();
      this.trigger$.next(params);
    });

    // Start/stop radar WebSocket based on active tab
    effect(() => {
      if (this.activeTab() === 'radar') {
        this.radar.start();
      } else {
        this.radar.stop();
      }
    });
  }

  ngOnInit(): void {
    // BeamSim simulation pipeline
    this.trigger$.pipe(
      debounceTime(220),
      switchMap(params => {
        this.state.isLoading.set(true);
        this.apiError = false;
        return this.simSvc.simulate(params);
      }),
      takeUntil(this.destroy$),
    ).subscribe({
      next: res => {
        this.result = res;
        this.state.isLoading.set(false);
        this.apiError = false;
      },
      error: () => {
        this.state.isLoading.set(false);
        this.apiError = true;
      },
    });

    this.trigger$.next(this.state.params());

    // Radar state subscription — push canvas updates imperatively,
    // only trigger Angular CD when scalar state changes.
    this.radarSub = this.radar.state$.subscribe(s => {
      if (!s) return;

      const needsCd =
        !this.radarState ||
        this.radarState.scanMode !== s.scanMode ||
        this.radarState.modeLabel !== s.modeLabel ||
        this.radarState.detections.length !== s.detections.length ||
        this.radarState.bodies.length !== s.bodies.length ||
        this.radarState.fullSweepDone !== s.fullSweepDone ||
        this.radarState.M !== s.M ||
        this.radarState.noise !== s.noise ||
        this.radarState.scanSpeed !== s.scanSpeed ||
        this.radarState.detectionThreshold !== s.detectionThreshold ||
        this.radarState.beamWidthOverride !== s.beamWidthOverride;

      this.radarState = s;

      // Push data directly to canvas components (bypasses Angular CD)
      if (this.sceneCanvas) {
        this.sceneCanvas.updateState(
          s.scanAngle, s.beamWidth, s.M, s.bodies,
          s.detections, s.scanMode,
        );
      }
      if (this.polarCanvas) {
        this.polarCanvas.updateState(
          s.scanAngle, s.sigBuf, s.peakBuf, s.written,
          s.stableMaxV, s.bufN, s.bufStep, s.detections,
        );
      }
      if (this.signalCanvas) {
        this.signalCanvas.updateState(
          s.scanAngle, s.beamWidth, s.sigBuf, s.peakBuf,
          s.written, s.stableMaxV, s.detectionThreshold,
          s.bodies, s.detections, s.bufN,
        );
      }

      if (needsCd) {
        this.cdr.markForCheck();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.radarSub?.unsubscribe();
    this.radar.stop();
  }

  setTab(tab: AppTab): void {
    this.activeTab.set(tab);
  }

  formatFreq(hz: number): string {
    if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
    if (hz >= 1e6) return `${(hz / 1e6).toFixed(1)} MHz`;
    return `${hz.toFixed(0)} Hz`;
  }

  // --- Radar event handlers ---
  onModeChange(mode: string): void {
    this.radar.setMode(mode);
  }

  onParamChange(evt: { key: string; value: number }): void {
    this.radar.setParam(evt.key, evt.value);
  }

  onBodyMoved(evt: { bodyId: number; x: number; y: number }): void {
    this.radar.moveBody(evt.bodyId, evt.x, evt.y);
  }

  onBodyAdded(evt?: { x: number; y: number }): void {
    if (evt) {
      this.radar.addBody(evt.x, evt.y);
    } else {
      this.radar.addBody();
    }
  }

  onBodyDeleted(bodyId: number): void {
    this.radar.deleteBody(bodyId);
  }

  onBodyResized(evt: { bodyId: number; size: number }): void {
    this.radar.resizeBody(evt.bodyId, evt.size);
  }
}