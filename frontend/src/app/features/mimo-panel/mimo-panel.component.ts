import {
  Component, OnDestroy, ElementRef, ViewChild,
  AfterViewInit, NgZone, inject, ChangeDetectorRef
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import {
  MimoUser, MimoParams, MimoResult, WindowType
} from '../../shared/models/simulation.models';
import { SimulationService } from '../../core/services/simulation.service';

// ── Local display interfaces ──────────────────────────────────────

interface MimoUserRow {
  id: number;
  doa_deg: number;
  sinr_db: number;
  rate_bpHz: number;
}

interface PrecoderCell {
  antIdx: number;
  userIdx: number;
  magnitude: number;   // normalised 0-1
}

// ─────────────────────────────────────────────────────────────────
@Component({
  selector: 'app-mimo-panel',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="mimo-root">

      <!-- ── Header ── -->
      <div class="panel-header">
        <div class="panel-title">
          <span class="icon">⚡</span>
          <span>MU-MIMO Simulator</span>
          <span class="header-badge">ZF Precoding</span>
        </div>
        <div class="header-status" [class.status-active]="result !== null">
          {{ result ? '● RESULT READY' : '○ CONFIGURE & RUN' }}
        </div>
      </div>

      <div class="mimo-body">

        <!-- ── LEFT: Parameters ── -->
        <div class="params-col glass-card">

          <!-- Antenna array config -->
          <div class="section-title">Array Config</div>

          <div class="param-row">
            <span class="param-lbl">Antennas (N)</span>
            <input type="number" class="num-input" [(ngModel)]="params.num_antennas"
              min="2" max="128" (ngModelChange)="validateN()" />
          </div>

          <div class="param-row">
            <span class="param-lbl">Frequency</span>
            <input type="number" class="num-input" [(ngModel)]="params.frequency"
              min="1e9" max="100e9" step="5e8" />
            <span class="param-unit">Hz</span>
          </div>

          <div class="param-row">
            <span class="param-lbl">Element Spacing</span>
            <input type="number" class="num-input" [(ngModel)]="params.spacing"
              min="0.001" max="0.2" step="0.001" />
            <span class="param-unit">m</span>
          </div>

          <div class="param-row">
            <span class="param-lbl">SNR</span>
            <input type="range" min="0" max="60" step="1" [ngModel]="params.snr_db" (input)="params.snr_db = $any($event.target).valueAsNumber" />
            <span class="param-unit mono">{{ params.snr_db }} dB</span>
          </div>

          <div class="param-row">
            <span class="param-lbl">Window</span>
            <select class="sel-input" [(ngModel)]="params.window_type">
              <option value="hanning">Hanning</option>
              <option value="hamming">Hamming</option>
              <option value="blackman">Blackman</option>
            </select>
          </div>

          <!-- Users -->
          <div class="section-title" style="margin-top:12px">
            Users (K={{ params.users.length }})
            <button class="small-btn" (click)="addUser()">+ Add</button>
            <button class="small-btn warn" (click)="removeUser()" [disabled]="params.users.length <= 1">− Remove</button>
          </div>

          @if (params.num_antennas < params.users.length) {
            <div class="warn-box">⚠ N must be ≥ K for ZF to be feasible (N={{ params.num_antennas }}, K={{ params.users.length }})</div>
          }

          @for (u of params.users; track u.id) {
            <div class="user-doa-row">
              <span class="user-badge" [style.background]="userColor(u.id)">U{{ u.id + 1 }}</span>
              <input type="range" min="-90" max="90" step="0.5" [ngModel]="u.doa_deg" (input)="u.doa_deg = $any($event.target).valueAsNumber; onParamChange()" />
              <span class="doa-val mono">{{ u.doa_deg | number:'1.1-1' }}°</span>
            </div>
          }

          <button class="run-btn" (click)="runSimulation()"
            [disabled]="loading || params.num_antennas < params.users.length">
            {{ loading ? 'Running…' : '▶ Run MU-MIMO' }}
          </button>

          @if (errorMsg) {
            <div class="error-box">{{ errorMsg }}</div>
          }
        </div>

        <!-- ── RIGHT: Results ── -->
        <div class="results-col">

          @if (result) {

            <!-- Pipeline equation -->
            <div class="equation-bar glass-card">
              <span class="eq-step eq-h">H<sub>[K×N]</sub></span>
              <span class="eq-arr">→</span>
              <span class="eq-step eq-w">W=H<sup>H</sup>(HH<sup>H</sup>)<sup>-1</sup></span>
              <span class="eq-arr">→</span>
              <span class="eq-step eq-s">s=Wx</span>
              <span class="eq-arr">→</span>
              <span class="eq-step eq-y">y=Hs</span>
              <span class="eq-arr">→</span>
              <span class="eq-step eq-r">SINR/R</span>
            </div>

            <!-- Matrix dimension chips -->
            <div class="chip-row">
              <div class="dim-chip">
                <span class="chip-lbl">H</span>
                <span class="chip-val">{{ result.users.length }}×{{ params.num_antennas }}</span>
                <span class="chip-desc">Channel</span>
              </div>
              <div class="dim-chip">
                <span class="chip-lbl">W</span>
                <span class="chip-val">{{ params.num_antennas }}×{{ result.users.length }}</span>
                <span class="chip-desc">Precoder</span>
              </div>
              <div class="dim-chip">
                <span class="chip-lbl">‖W‖<sub>F</sub></span>
                <span class="chip-val">{{ result.precoder_norm | number:'1.3-3' }}</span>
                <span class="chip-desc">Norm</span>
              </div>
              <div class="dim-chip">
                <span class="chip-lbl">κ(H)</span>
                <span class="chip-val" [class.cond-warn]="result.channel_condition > 20">
                  {{ result.channel_condition | number:'1.1-1' }}
                </span>
                <span class="chip-desc">Condition</span>
              </div>
            </div>

            <!-- Per-user SINR / Rate -->
            <div class="user-cards glass-card">
              <div class="card-title">Per-User Results</div>
              <div class="user-cards-grid">
                @for (u of userRows; track u.id) {
                  <div class="user-card">
                    <div class="uc-header">
                      <span class="uc-badge" [style.background]="userColor(u.id)">U{{ u.id + 1 }}</span>
                      <span class="uc-doa mono">DOA {{ u.doa_deg | number:'1.1-1' }}°</span>
                    </div>
                    <div class="uc-metric">
                      <span class="uc-key">SINR</span>
                      <span class="uc-val mono"
                        [class.text-green]="u.sinr_db > 15"
                        [class.text-orange]="u.sinr_db >= 5 && u.sinr_db <= 15"
                        [class.text-red]="u.sinr_db < 5">
                        {{ u.sinr_db | number:'1.1-1' }} dB
                      </span>
                    </div>
                    <div class="uc-metric">
                      <span class="uc-key">Rate</span>
                      <span class="uc-val mono text-cyan">{{ u.rate_bpHz | number:'1.2-2' }} b/s/Hz</span>
                    </div>
                    <div class="uc-bar-track">
                      <div class="uc-bar"
                        [style.width.%]="rateBarPct(u.rate_bpHz)"
                        [style.background]="u.sinr_db > 15 ? 'var(--green)' : u.sinr_db > 5 ? 'var(--cyan)' : 'var(--orange)'">
                      </div>
                    </div>
                  </div>
                }
              </div>
            </div>

            <!-- Aggregate row -->
            <div class="agg-row glass-card">
              <div class="agg-cell">
                <span class="agg-lbl">Total Rate</span>
                <span class="agg-val text-green">
                  {{ result.total_rate_bpHz | number:'1.2-2' }}
                  <span class="agg-unit">b/s/Hz</span>
                </span>
              </div>
              <div class="agg-div"></div>
              <div class="agg-cell">
                <span class="agg-lbl">Spectral Eff.</span>
                <span class="agg-val text-cyan">
                  {{ result.spectral_eff_bpHz | number:'1.2-2' }}
                  <span class="agg-unit">b/s/Hz/user</span>
                </span>
              </div>
              <div class="agg-div"></div>
              <div class="agg-cell">
                <span class="agg-lbl">Users (K)</span>
                <span class="agg-val text-orange">{{ result.users.length }}</span>
              </div>
            </div>

            <!-- Beam pattern canvas -->
            <div class="beam-card glass-card">
              <div class="card-title">ZF Beam Patterns (per user)</div>
              <canvas #beamCanvas class="beam-canvas"></canvas>
            </div>

          } @else {
            <div class="idle-state glass-card">
              <span class="idle-icon">🔌</span>
              <span>Configure users and click <strong>Run MU-MIMO</strong> to compute ZF precoding</span>
            </div>
          }

        </div>
      </div>
    </div>
  `,
  styles: [`
    .mimo-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      padding: 10px;
      gap: 8px;
      min-height: 0;
    }

    .panel-header {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 14px;
      background: var(--bg-glass);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
    }

    .panel-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .icon { font-size: 16px; }

    .header-badge {
      font-size: 8px;
      font-weight: 700;
      letter-spacing: 0.07em;
      padding: 2px 6px;
      border-radius: 3px;
      color: var(--cyan);
      background: rgba(0,212,255,0.1);
      border: 1px solid rgba(0,212,255,0.25);
    }

    .header-status {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      padding: 2px 8px;
      border-radius: 3px;
      border: 1px solid var(--border);
      color: var(--text-muted);
    }

    .header-status.status-active {
      color: var(--green);
      border-color: rgba(0,255,157,0.4);
      background: rgba(0,255,157,0.07);
    }

    .mimo-body {
      flex: 1;
      display: flex;
      gap: 10px;
      min-height: 0;
      overflow: hidden;
    }

    .glass-card {
      background: var(--bg-glass);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: 12px;
    }

    /* ── Params column ── */
    .params-col {
      width: 260px;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
      overflow-y: auto;
    }

    .section-title {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .param-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .param-lbl {
      font-size: 10px;
      color: var(--text-secondary);
      width: 110px;
      flex-shrink: 0;
    }

    .param-unit {
      font-size: 9px;
      color: var(--text-muted);
    }

    .num-input {
      flex: 1;
      padding: 3px 6px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-card);
      color: var(--text-primary);
      font-size: 10px;
      font-family: var(--font-mono);
      min-width: 0;
    }

    .sel-input {
      flex: 1;
      padding: 3px 6px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-card);
      color: var(--text-primary);
      font-size: 10px;
      font-family: var(--font-ui);
      min-width: 0;
    }

    .small-btn {
      padding: 2px 7px;
      border: 1px solid var(--border);
      border-radius: 3px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 9px;
      cursor: pointer;
      font-family: var(--font-ui);
      &:hover { border-color: var(--border-hover); color: var(--text-primary); }
      &.warn { color: var(--orange); border-color: rgba(255,107,53,0.3); }
      &:disabled { opacity: 0.4; pointer-events: none; }
    }

    .warn-box {
      font-size: 9px;
      color: var(--orange);
      background: rgba(255,107,53,0.08);
      border: 1px solid rgba(255,107,53,0.25);
      border-radius: var(--radius-sm);
      padding: 5px 8px;
    }

    .error-box {
      font-size: 9px;
      color: #ff4444;
      background: rgba(255,68,68,0.08);
      border: 1px solid rgba(255,68,68,0.25);
      border-radius: var(--radius-sm);
      padding: 5px 8px;
    }

    .user-doa-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .user-badge {
      width: 22px;
      height: 18px;
      border-radius: 3px;
      font-size: 8px;
      font-weight: 700;
      color: #000;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .doa-val {
      font-size: 9px;
      color: var(--cyan);
      width: 44px;
      text-align: right;
      flex-shrink: 0;
    }

    .run-btn {
      margin-top: 8px;
      padding: 8px 0;
      border: 1px solid var(--cyan);
      border-radius: var(--radius-sm);
      background: rgba(0,212,255,0.1);
      color: var(--cyan);
      font-size: 11px;
      font-weight: 600;
      font-family: var(--font-ui);
      cursor: pointer;
      transition: all 0.15s;
      width: 100%;
      &:hover { background: rgba(0,212,255,0.2); }
      &:disabled { opacity: 0.4; pointer-events: none; }
    }

    /* ── Results column ── */
    .results-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow-y: auto;
      min-width: 0;
    }

    .equation-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      flex-wrap: wrap;
    }

    .eq-step {
      padding: 2px 6px;
      border-radius: 3px;
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      sub, sup { font-size: 7px; }
    }

    .eq-h { color: #00d4ff; background: rgba(0,212,255,0.1); }
    .eq-w { color: #a855f7; background: rgba(168,85,247,0.1); }
    .eq-s { color: #fbbf24; background: rgba(251,191,36,0.1); }
    .eq-y { color: #ff6b35; background: rgba(255,107,53,0.1); }
    .eq-r { color: #00ff9d; background: rgba(0,255,157,0.1); }
    .eq-arr { color: var(--text-muted); font-size: 10px; }

    .chip-row {
      display: flex;
      gap: 6px;
    }

    .dim-chip {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 6px 4px;
      background: var(--bg-glass);
      border: 1px solid rgba(0,212,255,0.14);
      border-radius: var(--radius-sm);
    }

    .chip-lbl {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      color: var(--cyan);
      sub { font-size: 7px; }
    }

    .chip-val {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 700;
      color: var(--text-primary);
      &.cond-warn { color: var(--orange); }
    }

    .chip-desc {
      font-size: 8px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }

    .user-cards { display: flex; flex-direction: column; gap: 8px; }

    .card-title {
      font-size: 10px;
      font-weight: 600;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.07em;
      margin-bottom: 6px;
      sub, sup { font-size: 7px; }
    }

    .user-cards-grid {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .user-card {
      flex: 1;
      min-width: 120px;
      background: rgba(0,0,0,0.3);
      border: 1px solid rgba(0,212,255,0.1);
      border-radius: var(--radius-sm);
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .uc-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 2px;
    }

    .uc-badge {
      font-size: 8px;
      font-weight: 700;
      color: #000;
      padding: 1px 5px;
      border-radius: 3px;
    }

    .uc-doa {
      font-size: 9px;
      color: var(--text-muted);
    }

    .uc-metric {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .uc-key {
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .uc-val {
      font-size: 10px;
      font-weight: 600;
    }

    .uc-bar-track {
      height: 3px;
      background: rgba(255,255,255,0.06);
      border-radius: 2px;
      overflow: hidden;
      margin-top: 2px;
    }

    .uc-bar { height: 100%; border-radius: 2px; transition: width 0.3s; }

    .agg-row {
      display: flex;
      align-items: stretch;
      overflow: hidden;
    }

    .agg-cell {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 8px 4px;
      gap: 2px;
    }

    .agg-div { width: 1px; background: var(--border); }

    .agg-lbl {
      font-size: 9px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }

    .agg-val {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 700;
    }

    .agg-unit { font-size: 8px; font-weight: 400; color: var(--text-muted); }

    /* ── Precoder heatmap ── */
    .precoder-grid { display: flex; gap: 3px; }

    .pc-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .pc-col-lbl {
      font-family: var(--font-mono);
      font-size: 8px;
      color: var(--cyan);
      text-align: center;
      sub { font-size: 6px; }
    }

    .pc-cell {
      font-family: var(--font-mono);
      font-size: 7px;
      color: var(--text-primary);
      text-align: center;
      padding: 2px 1px;
      border-radius: 2px;
      border: 1px solid rgba(0,212,255,0.07);
    }

    /* ── Beam canvas ── */
    .beam-canvas {
      width: 100%;
      height: 180px;
      display: block;
      border-radius: var(--radius-sm);
      background: rgba(0,0,0,0.4);
    }

    .idle-state {
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--text-muted);
      font-size: 11px;
      padding: 20px;
    }

    .idle-icon { font-size: 20px; }

    /* ── Utilities ── */
    .mono { font-family: var(--font-mono); }
    .text-cyan { color: var(--cyan); }
    .text-green { color: var(--green); }
    .text-orange { color: var(--orange); }
    .text-red { color: #ff4444; }
  `]
})
export class MimoPanelComponent implements AfterViewInit, OnDestroy {
  @ViewChild('beamCanvas') beamCanvasRef?: ElementRef<HTMLCanvasElement>;

  private simSvc = inject(SimulationService);
  private zone   = inject(NgZone);
  private cdr    = inject(ChangeDetectorRef);
  private destroy$ = new Subject<void>();

  loading  = false;
  errorMsg = '';
  result: MimoResult | null = null;

  // Derived display data
  userRows: MimoUserRow[] = [];
  precoderCols: number[][] = [];   // [numUsers][numRows] — magnitudes for heatmap

  readonly USER_COLORS = ['#00d4ff', '#ff6b35', '#a855f7', '#22c55e', '#fbbf24', '#f43f5e'];

  params: MimoParams = {
    users: [
      { id: 0, doa_deg: -30 },
      { id: 1, doa_deg:  30 },
    ],
    num_antennas: 32,
    frequency:    3.5e9,
    spacing:      0.043,
    snr_db:       30,
    window_type:  'hanning',
  };

  ngAfterViewInit(): void {
    // initial beam canvas placeholder
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  addUser(): void {
    const id = this.params.users.length;
    this.params.users = [...this.params.users, { id, doa_deg: id * 20 - 30 }];
  }

  removeUser(): void {
    if (this.params.users.length <= 1) return;
    this.params.users = this.params.users.slice(0, -1);
  }

  validateN(): void {
    this.params.num_antennas = Math.max(this.params.users.length,
      Math.min(128, Math.round(this.params.num_antennas)));
  }

  onParamChange(): void { /* reactive — template drives params */ }

  userColor(id: number): string {
    return this.USER_COLORS[id % this.USER_COLORS.length];
  }

  rateBarPct(rate: number): number {
    return Math.min(100, (rate / 15) * 100);
  }

  runSimulation(): void {
    this.loading  = true;
    this.errorMsg = '';
    this.result   = null;

    this.simSvc.mimoSimulate(this.params)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: MimoResult) => {
          this.result = res;
          this.buildDerivedData(res);
          this.loading = false;
          this.cdr.detectChanges();
          // Render beam canvas after view updates
          requestAnimationFrame(() => this.drawBeamPatterns(res));
        },
        error: (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.errorMsg = `Simulation failed: ${msg}`;
          this.loading  = false;
          this.cdr.detectChanges();
        }
      });
  }

  private buildDerivedData(res: MimoResult): void {
    // Build per-user rows
    this.userRows = res.users.map(u => ({
      id:       u.user_id,
      doa_deg:  this.params.users[u.user_id]?.doa_deg ?? 0,
      sinr_db:  u.sinr_db,
      rate_bpHz: u.rate_bpHz,
    }));

    // Build precoder heatmap columns (first 12 antennas)
    const ROWS = Math.min(res.W_real.length, 12);
    const K    = res.W_real[0]?.length ?? 0;
    const maxVal = Math.max(
      ...res.W_real.slice(0, ROWS).flatMap((row: number[]) => row.map((v: number) => Math.abs(v))),
      1e-12
    );
    this.precoderCols = Array.from({ length: K }, (_, col) =>
      Array.from({ length: ROWS }, (_, row) =>
        Math.abs(res.W_real[row][col]) / maxVal
      )
    );
  }

  private drawBeamPatterns(res: MimoResult): void {
    const canvas = this.beamCanvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.offsetWidth;
    const H = 180;
    canvas.width  = W;
    canvas.height = H;

    ctx.fillStyle = 'rgba(8,12,24,0.8)';
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.strokeStyle = 'rgba(0,212,255,0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,H); ctx.stroke(); }

    // Axis labels
    ctx.font = '8px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(200,210,255,0.4)';
    ctx.textAlign = 'center';
    ['-90°','-45°','0°','45°','90°'].forEach((lbl, i) => {
      ctx.fillText(lbl, W * i / 4, H - 2);
    });

    // Draw each user's beam pattern
    res.beam_patterns.forEach((pattern: { angles_deg: number[]; magnitudes: number[] }, ui: number) => {
      const color = this.USER_COLORS[ui % this.USER_COLORS.length];
      const maxMag = Math.max(...pattern.magnitudes, 1e-12);

      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;

      pattern.angles_deg.forEach((deg: number, i: number) => {
        const x  = ((deg + 90) / 180) * W;
        const y  = H - 20 - (pattern.magnitudes[i] / maxMag) * (H - 30);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.stroke();

      // SINR label at peak angle
      const peakIdx = pattern.magnitudes.indexOf(Math.max(...pattern.magnitudes));
      const px = ((pattern.angles_deg[peakIdx] + 90) / 180) * W;
      const py = H - 20 - (H - 30) - 8;
      ctx.font = 'bold 8px JetBrains Mono, monospace';
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.fillText(`U${ui+1}: ${res.sinr_db[ui]?.toFixed(1)}dB`, px, Math.max(10, py));
    });
  }
}
