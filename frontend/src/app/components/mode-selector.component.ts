import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-mode-selector',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mode-group">
      <div class="mode-buttons">
        <button class="mode-btn" [class.active]="currentMode === 'broad'"
                (click)="modeChange.emit('broad')">
          <span class="mode-icon">🔍</span> Broad
        </button>
        <button class="mode-btn" [class.active]="currentMode === 'narrow'"
                (click)="modeChange.emit('narrow')">
          <span class="mode-icon">🎯</span> Narrow
        </button>
      </div>
      <div class="mode-info">
        <div class="mode-label">{{ modeLabel }}</div>
        <div class="mode-desc">{{ modeDesc }}</div>
      </div>
    </div>
  `,
  styles: [`
    .mode-group {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mode-buttons {
      display: flex;
      gap: 4px;
      background: var(--btn-group-bg, rgba(255,255,255,0.03));
      border-radius: 8px;
      padding: 3px;
    }

    .mode-btn {
      flex: 1;
      padding: 7px 4px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--text-muted, #888);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
    }

    .mode-btn:hover {
      background: var(--btn-hover, rgba(255,255,255,0.06));
      color: var(--text-secondary, #bbb);
    }

    .mode-btn.active {
      background: var(--accent, #378ADD);
      color: #fff;
      box-shadow: 0 2px 8px rgba(55, 138, 221, 0.3);
    }

    .mode-icon {
      font-size: 12px;
    }

    .mode-info {
      padding: 8px 10px;
      background: var(--info-bg, rgba(255,255,255,0.02));
      border-radius: 6px;
      border-left: 2px solid var(--accent, #378ADD);
    }

    .mode-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary, #eee);
      margin-bottom: 2px;
    }

    .mode-desc {
      font-size: 11px;
      color: var(--text-muted, #888);
      line-height: 1.4;
    }
  `],
})
export class ModeSelectorComponent {
  @Input() currentMode = 'broad';
  @Input() modeLabel = '';
  @Input() modeDesc = '';
  @Output() modeChange = new EventEmitter<string>();
}
