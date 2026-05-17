import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { SimParams, SimResult, Preset, MimoParams, MimoResult } from '../../shared/models/simulation.models';

const API_BASE = 'http://localhost:8000/api';

@Injectable({ providedIn: 'root' })
export class SimulationService {
  private http = inject(HttpClient);

  simulate(params: SimParams): Observable<SimResult> {
    return this.http.post<SimResult>(`${API_BASE}/simulate/`, params).pipe(
      catchError(err => {
        console.error('Simulation API error:', err);
        throw err;
      })
    );
  }

  getPresets(): Observable<{ presets: Preset[] }> {
    return this.http.get<{ presets: Preset[] }>(`${API_BASE}/presets/`).pipe(
      catchError(err => {
        console.error('Presets API error:', err);
        return of({ presets: [] });
      })
    );
  }

  /**
   * MU-MIMO simulation endpoint.
   * Sends MimoParams to the backend and returns a MimoResult with
   * per-user SINR, rates, ZF precoder matrix W, and beam patterns.
   */
  mimoSimulate(params: MimoParams): Observable<MimoResult> {
    return this.http.post<MimoResult>(`${API_BASE}/mimo_simulate/`, params).pipe(
      catchError(err => {
        console.error('MIMO simulation API error:', err);
        throw err;
      })
    );
  }
}
