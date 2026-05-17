import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

@Component({
  selector: 'app-controls',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ctrl-group">
      <div class="ctrl">
        <div class="ctrl-header">
          <label>Array Elements (M)</label>
          <span class="ctrl-value">{{ M }}</span>
        </div>
        <input type="range" [min]="4" [max]="64" [step]="1"
               [ngModel]="M"
               (input)="paramChange.emit({key:'M', value: $any($event.target).valueAsNumber})">
      </div>

      <div class="ctrl">
        <div class="ctrl-header">
          <label>Beam Width Override</label>
          <span class="ctrl-value">{{ beamWidthOverride === 0 ? 'auto' : beamWidthOverride + '\u00b0' }}</span>
        </div>
        <input type="range" [min]="0" [max]="60" [step]="1"
               [ngModel]="beamWidthOverride"
               (input)="paramChange.emit({key:'beamWidthOverride', value: $any($event.target).valueAsNumber})">
      </div>

      <div class="ctrl">
        <div class="ctrl-header">
          <label>Noise Floor</label>
          <span class="ctrl-value">{{ noise.toFixed(2) }}</span>
        </div>
        <input type="range" [min]="0.01" [max]="0.25" [step]="0.01"
               [ngModel]="noise"
               (input)="paramChange.emit({key:'noise', value: $any($event.target).valueAsNumber})">
      </div>

      <div class="ctrl">
        <div class="ctrl-header">
          <label>Scan Speed (\u00b0/pulse)</label>
          <span class="ctrl-value">{{ scanSpeed.toFixed(1) }}</span>
        </div>
        <input type="range" [min]="0.5" [max]="15" [step]="0.5"
               [ngModel]="scanSpeed"
               (input)="paramChange.emit({key:'scanSpeed', value: $any($event.target).valueAsNumber})">
      </div>

      <div class="ctrl">
        <div class="ctrl-header">
          <label>Detection Threshold</label>
          <span class="ctrl-value">{{ detectionThreshold.toFixed(2) }}</span>
        </div>
        <input type="range" [min]="0.05" [max]="0.90" [step]="0.01"
               [ngModel]="detectionThreshold"
               (input)="paramChange.emit({key:'detectionThreshold', value: $any($event.target).valueAsNumber})">
      </div>
    </div>
  `,
  styles: [`
    .ctrl-group {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .ctrl {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .ctrl-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .ctrl-header label {
      font-size: 12px;
      color: var(--text-secondary, #aaa);
      font-weight: 500;
    }

    .ctrl-value {
      font-size: 12px;
      font-weight: 600;
      color: var(--accent, #378ADD);
      min-width: 40px;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    input[type="range"] {
      width: 100%;
      height: 4px;
      -webkit-appearance: none;
      appearance: none;
      background: var(--slider-track, rgba(255,255,255,0.08));
      border-radius: 2px;
      outline: none;
      cursor: pointer;
    }

    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--accent, #378ADD);
      border: 2px solid var(--sidebar-bg, #141820);
      cursor: pointer;
      transition: transform 0.15s;
    }

    input[type="range"]::-webkit-slider-thumb:hover {
      transform: scale(1.2);
    }

    input[type="range"]::-moz-range-thumb {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--accent, #378ADD);
      border: 2px solid var(--sidebar-bg, #141820);
      cursor: pointer;
    }
  `],
})
export class ControlsComponent {
  @Input() M = 16;
  @Input() beamWidthOverride = 0;
  @Input() noise = 0.06;
  @Input() scanSpeed = 2;
  @Input() detectionThreshold = 0.2;
  @Output() paramChange = new EventEmitter<{ key: string; value: number }>();
}
