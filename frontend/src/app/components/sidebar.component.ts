import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ControlsComponent } from './controls.component';
import { BodyManagerComponent } from './body-manager.component';
import { ModeSelectorComponent } from './mode-selector.component';
import { Body } from '../models/radar.models';

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [CommonModule, FormsModule, ControlsComponent, BodyManagerComponent, ModeSelectorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside class="sidebar" [class.collapsed]="collapsed">
      <!-- Toggle button -->
      <button class="sidebar-toggle" (click)="collapsed = !collapsed"
              [title]="collapsed ? 'Open panel' : 'Close panel'">
        <span class="toggle-icon">{{ collapsed ? '&#9656;' : '&#9666;' }}</span>
      </button>

      <div class="sidebar-content" *ngIf="!collapsed">
        <!-- Header -->
        <div class="sidebar-header">
          <h2 class="sidebar-title">&#128225; Radar Control</h2>
        </div>

        <!-- Mode selector -->
        <div class="sidebar-section">
          <div class="section-label">Scan Mode</div>
          <app-mode-selector
            [currentMode]="scanMode"
            [modeLabel]="modeLabel"
            [modeDesc]="modeDesc"
            (modeChange)="modeChange.emit($event)">
          </app-mode-selector>
        </div>

        <div class="sidebar-divider"></div>

        <!-- Controls -->
        <div class="sidebar-section">
          <div class="section-label">Parameters</div>
          <app-controls
            [M]="M"
            [beamWidthOverride]="beamWidthOverride"
            [noise]="noise"
            [scanSpeed]="scanSpeed"
            [detectionThreshold]="detectionThreshold"
            (paramChange)="paramChange.emit($event)">
          </app-controls>
        </div>

        <div class="sidebar-divider"></div>

        <!-- Body manager -->
        <div class="sidebar-section">
          <div class="section-label">Scene Objects</div>
          <app-body-manager
            [bodies]="bodies"
            (addBody)="addBody.emit()"
            (deleteBody)="deleteBody.emit($event)"
            (resizeBody)="resizeBody.emit($event)">
          </app-body-manager>
        </div>
      </div>
    </aside>
  `,
  styles: [`
    .sidebar {
      position: relative;
      width: 320px;
      min-width: 320px;
      height: 100%;
      background: var(--sidebar-bg, #141820);
      border-right: 1px solid var(--border, rgba(255,255,255,0.08));
      display: flex;
      flex-direction: column;
      overflow: hidden;
      transition: width 0.25s ease, min-width 0.25s ease;
      z-index: 10;
    }

    .sidebar.collapsed {
      width: 44px;
      min-width: 44px;
    }

    .sidebar-toggle {
      position: absolute;
      top: 12px;
      right: 8px;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border, rgba(255,255,255,0.1));
      background: var(--toggle-bg, rgba(255,255,255,0.05));
      color: var(--text-muted, #888);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      transition: background 0.2s, color 0.2s;
      z-index: 2;
    }

    .sidebar.collapsed .sidebar-toggle {
      right: 8px;
      left: 8px;
    }

    .sidebar-toggle:hover {
      background: var(--toggle-hover, rgba(255,255,255,0.1));
      color: var(--text-primary, #eee);
    }

    .sidebar-content {
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 52px 16px 16px 16px;
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,0.1) transparent;
    }

    .sidebar-content::-webkit-scrollbar {
      width: 5px;
    }
    .sidebar-content::-webkit-scrollbar-track {
      background: transparent;
    }
    .sidebar-content::-webkit-scrollbar-thumb {
      background: rgba(255,255,255,0.1);
      border-radius: 3px;
    }

    .sidebar-header {
      margin-bottom: 16px;
    }

    .sidebar-title {
      font-size: 16px;
      font-weight: 700;
      color: var(--text-primary, #eee);
      margin: 0;
      letter-spacing: 0.3px;
    }

    .sidebar-section {
      margin-bottom: 4px;
    }

    .section-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: var(--text-muted, #666);
      margin-bottom: 8px;
      padding-left: 2px;
    }

    .sidebar-divider {
      height: 1px;
      background: var(--border, rgba(255,255,255,0.06));
      margin: 12px 0;
    }
  `],
})
export class SidebarComponent {
  @Input() scanMode = 'broad';
  @Input() modeLabel = '';
  @Input() modeDesc = '';
  @Input() M = 16;
  @Input() beamWidthOverride = 0;
  @Input() noise = 0.06;
  @Input() scanSpeed = 2;
  @Input() detectionThreshold = 0.2;
  @Input() bodies: Body[] = [];

  @Output() modeChange = new EventEmitter<string>();
  @Output() paramChange = new EventEmitter<{ key: string; value: number }>();
  @Output() addBody = new EventEmitter<void>();
  @Output() deleteBody = new EventEmitter<number>();
  @Output() resizeBody = new EventEmitter<{ bodyId: number; size: number }>();

  collapsed = false;
}
