import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Body } from '../models/radar.models';

const BODY_COLORS = ['#D85A30', '#1D9E75', '#9b59b6', '#e67e22', '#2980b9'];

@Component({
  selector: 'app-body-manager',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="body-group">
      <div class="body-list">
        <div class="body-card" *ngFor="let b of bodies; let i = index">
          <div class="body-header">
            <span class="body-label">
              <span class="body-dot" [style.background]="getColor(i)"></span>
              Body {{ b.id }}
            </span>
            <button class="delete-btn" (click)="deleteBody.emit(b.id)"
                    title="Remove body">&#x2715;</button>
          </div>

          <div class="body-slider">
            <label>Size</label>
            <input type="range"
                   [min]="0.1" [max]="2.0" [step]="0.05"
                   [ngModel]="b.size"
                   (ngModelChange)="resizeBody.emit({bodyId: b.id, size: $event})">
            <span class="slider-val">{{ b.size.toFixed(2) }}</span>
          </div>

          <div class="body-meta">
            <span>d={{ getDist(b) }}</span>
            <span>\u03b8={{ getAngle(b) }}\u00b0</span>
          </div>
        </div>
      </div>

      <button class="add-btn"
              [disabled]="bodies.length >= 5"
              (click)="addBody.emit()">
        <span>+</span> Add Body
      </button>
    </div>
  `,
  styles: [`
    .body-group {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .body-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .body-card {
      background: var(--card-bg, rgba(255,255,255,0.03));
      border-radius: 8px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      border: 1px solid var(--border, rgba(255,255,255,0.05));
      transition: border-color 0.2s;
    }

    .body-card:hover {
      border-color: rgba(255,255,255,0.1);
    }

    .body-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .body-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary, #eee);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .body-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      display: inline-block;
    }

    .delete-btn {
      width: 22px;
      height: 22px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--text-muted, #666);
      cursor: pointer;
      font-size: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s;
    }

    .delete-btn:hover {
      background: rgba(231, 76, 60, 0.15);
      color: #e74c3c;
    }

    .body-slider {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .body-slider label {
      font-size: 11px;
      color: var(--text-muted, #888);
      min-width: 28px;
    }

    .body-slider input[type="range"] {
      flex: 1;
      height: 3px;
      -webkit-appearance: none;
      appearance: none;
      background: rgba(255,255,255,0.08);
      border-radius: 2px;
      outline: none;
    }

    .body-slider input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--accent, #378ADD);
      border: 2px solid var(--sidebar-bg, #141820);
      cursor: pointer;
    }

    .body-slider input[type="range"]::-moz-range-thumb {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--accent, #378ADD);
      border: 2px solid var(--sidebar-bg, #141820);
      cursor: pointer;
    }

    .slider-val {
      font-size: 11px;
      font-weight: 600;
      color: var(--accent, #378ADD);
      min-width: 32px;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    .body-meta {
      display: flex;
      gap: 12px;
      font-size: 10px;
      color: var(--text-muted, #666);
      font-variant-numeric: tabular-nums;
    }

    .add-btn {
      width: 100%;
      padding: 8px;
      border: 1px dashed var(--border, rgba(255,255,255,0.1));
      border-radius: 8px;
      background: transparent;
      color: var(--text-muted, #888);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      transition: all 0.2s;
    }

    .add-btn:hover:not(:disabled) {
      border-color: var(--accent, #378ADD);
      color: var(--accent, #378ADD);
      background: rgba(55,138,221,0.05);
    }

    .add-btn:disabled {
      opacity: 0.3;
      cursor: not-allowed;
    }

    .add-btn span {
      font-size: 16px;
      line-height: 1;
    }
  `],
})
export class BodyManagerComponent {
  @Input() bodies: Body[] = [];
  @Output() addBody = new EventEmitter<void>();
  @Output() deleteBody = new EventEmitter<number>();
  @Output() resizeBody = new EventEmitter<{ bodyId: number; size: number }>();

  getColor(i: number): string {
    return BODY_COLORS[i % BODY_COLORS.length];
  }

  getDist(b: Body): string {
    return Math.hypot(b.x, b.y).toFixed(2);
  }

  getAngle(b: Body): string {
    return (((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360).toFixed(1);
  }
}
