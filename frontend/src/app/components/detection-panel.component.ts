import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Detection, TruthEntry } from '../models/radar.models';

const BODY_COLORS = ['#D85A30', '#1D9E75', '#9b59b6', '#e67e22', '#2980b9'];

@Component({
  selector: 'app-detection-panel',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel det-panel">
      <div class="panel-title">\ud83c\udfaf Detection Results (live \u2014 all modes)</div>
      <div class="det-grid">
        <!-- Scanning message -->
        <span *ngIf="!fullSweepDone"
              style="color:var(--text-muted);font-size:12px">
          Scanning\u2026 {{ sweepPct }}% of sweep complete
        </span>

        <!-- No detections -->
        <span *ngIf="fullSweepDone && detections.length === 0"
              style="color:var(--text-muted);font-size:12px">
          No targets detected above threshold.
        </span>

        <!-- Detection cards -->
        <div class="det-row" *ngFor="let det of detections; let i = index">
          <div style="font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px">
            <span [style.color]="getDetColor(i)">\u25cf Detection {{ i + 1 }}</span>
            <span style="font-size:11px;color:var(--text-muted);margin-left:auto">
              {{ det.resolved ? '\u2713 resolved' : '~ unresolved' }}
            </span>
          </div>
          <div style="color:var(--text-secondary);font-size:11px">
            Angle: <b>{{ det.angle.toFixed(1) }}\u00b0</b> \u00b7 Peak: {{ det.peakVal.toFixed(3) }}
            \u00b7 Measured width: {{ det.measuredWidth.toFixed(1) }}\u00b0 (beam: {{ det.beamWidth.toFixed(1) }}\u00b0)
          </div>
          <div style="color:var(--text-secondary);font-size:11px">
            Est. size: <b [style.color]="getDetColor(i)">{{ det.estSize.toFixed(2) }}</b>
            \u00b7 Est. dist: <b>{{ det.estDist.toFixed(2) }}</b>%
          </div>
          <div style="height:6px;border-radius:3px;background:rgba(255,255,255,0.06);margin-top:2px;overflow:hidden">
            <div [style.width.%]="clamp(det.estSize / 2.5 * 100, 2, 100)"
                 [style.background]="getDetColor(i)"
                 style="height:100%;border-radius:3px;transition:width .3s"></div>
          </div>
        </div>
      </div>

      <!-- Truth table -->
      <div class="truth-table" *ngIf="truth.length > 0 && detections.length > 0">
        <b>Ground Truth Comparison:</b>
        <table>
          <tr>
            <th>Body</th><th>True Size</th><th>True Dist</th>
            <th>True Angle</th><th>Matched Det.</th>
            <th>Est. Size</th><th>Size Error</th>
          </tr>
          <tr *ngFor="let t of truth">
            <td [style.color]="t.color">Body {{ t.bodyId }}</td>
            <td>{{ t.trueSize.toFixed(2) }}</td>
            <td>{{ t.trueDist.toFixed(2) }}</td>
            <td>{{ t.trueAngle.toFixed(1) }}\u00b0</td>
            <td>{{ t.matchedIdx !== null ? 'D' + (t.matchedIdx + 1) + ' (\u0394' + t.angleDiff?.toFixed(1) + '\u00b0)' : '\u2014' }}</td>
            <td>{{ t.estSize !== null ? t.estSize.toFixed(2) : '\u2014' }}</td>
            <td>{{ t.sizeError !== null ? t.sizeError.toFixed(2) : '\u2014' }}</td>
          </tr>
        </table>
      </div>
    </div>
  `,
})
export class DetectionPanelComponent {
  @Input() detections: Detection[] = [];
  @Input() truth: TruthEntry[] = [];
  @Input() fullSweepDone = false;
  @Input() sweepPct = 0;
  @Input() scanMode = 'broad';

  getDetColor(i: number): string {
    return BODY_COLORS[i % BODY_COLORS.length];
  }

  clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
  }
}
