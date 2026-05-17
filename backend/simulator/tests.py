import numpy as np
from django.test import TestCase
from rest_framework.test import APIClient


class UltrasoundApiTests(TestCase):
	def setUp(self) -> None:
		self.client = APIClient()
		self.url = "/api/ultrasound/simulate/"
		self.phantom_url = "/api/ultrasound/phantom/"

		self.base_payload = {
			"mode": "A",
			"frequency_mhz": 5.0,
			"snr": 220.0,
			"window_type": "hanning",
			"steering_angle_deg": 0.0,
			"probe_angle_deg": 270.0,
			"pulse_amplitude": 1.0,
			"pulse_cycles": 2,
			"max_depth_mm": 160.0,
			"num_samples": 640,
			"sector_width_deg": 60.0,
			"num_angles": 32,
			"dynamic_range_db": 45.0,
			"gate_depth_mm": 80.0,
			"gate_width_mm": 12.0,
			"vessel_velocity_mps": 0.55,
			"velocity_scale_mps": 1.5,
			"wall_motion_filter": False,
			"tissue_overrides": {},
		}

	def _simulate(self, **overrides):
		payload = dict(self.base_payload)
		payload.update(overrides)
		response = self.client.post(self.url, payload, format="json")
		self.assertEqual(response.status_code, 200, response.data)
		return response.json()

	def test_phantom_endpoint_exposes_ultrasound_defaults(self):
		response = self.client.get(self.phantom_url)
		self.assertEqual(response.status_code, 200)

		data = response.json()
		self.assertIn("phantom", data)
		self.assertIn("defaults", data)
		self.assertEqual(data["defaults"]["frequency_mhz"], 5.0)
		self.assertEqual(data["defaults"]["window_type"], "hanning")
		self.assertEqual(data["defaults"]["max_depth_mm"], 160.0)

	def test_invalid_mode_returns_400(self):
		payload = dict(self.base_payload)
		payload["mode"] = "X"
		response = self.client.post(self.url, payload, format="json")
		self.assertEqual(response.status_code, 400)
		self.assertIn("Unsupported ultrasound mode", response.json()["error"])

	def test_a_mode_shape_and_clamping(self):
		result = self._simulate(
			mode="A",
			frequency_mhz=100.0,
			steering_angle_deg=999.0,
			pulse_cycles=99,
			max_depth_mm=5.0,
			num_samples=8,
		)

		a_mode = result["a_mode"]
		debug = result["debug"]

		self.assertEqual(len(a_mode["depth_mm"]), 256)
		self.assertEqual(len(a_mode["amplitude"]), 256)
		self.assertAlmostEqual(a_mode["depth_mm"][-1], 40.0, places=5)

		self.assertEqual(debug["frequency_mhz"], 15.0)
		self.assertEqual(result["probe"]["steering_angle_deg"], 75.0)
		self.assertEqual(debug["pulse_cycles"], 8)
		self.assertEqual(debug["max_depth_mm"], 40.0)
		self.assertEqual(debug["num_samples"], 256)

	def test_b_mode_uses_sector_and_angle_controls(self):
		result = self._simulate(mode="B", sector_width_deg=100.0, num_angles=72, dynamic_range_db=70.0)
		b_mode = result["b_mode"]
		meta = b_mode["metadata"]

		self.assertEqual(meta["num_angles"], 72)
		self.assertEqual(len(b_mode["lateral_deg"]), 72)
		self.assertAlmostEqual(meta["sector_width_deg"], 100.0, places=5)
		self.assertAlmostEqual(meta["dynamic_range_db"], 70.0, places=5)

	def test_doppler_frequency_scales_with_frequency(self):
		low = self._simulate(mode="D", frequency_mhz=5.0)
		high = self._simulate(mode="D", frequency_mhz=10.0)

		low_max = low["d_mode"]["metadata"]["max_freq_shift_hz"]
		high_max = high["d_mode"]["metadata"]["max_freq_shift_hz"]
		self.assertAlmostEqual(high_max / low_max, 2.0, places=2)

	def test_doppler_velocity_sign_flips_with_flow_direction(self):
		forward = self._simulate(mode="D", vessel_velocity_mps=0.3)
		reverse = self._simulate(mode="D", vessel_velocity_mps=-0.3)

		v_forward = np.asarray(forward["d_mode"]["velocity_mps"], dtype=float).mean()
		v_reverse = np.asarray(reverse["d_mode"]["velocity_mps"], dtype=float).mean()
		self.assertGreater(v_forward, 0.0)
		self.assertLess(v_reverse, 0.0)

	def test_velocity_scale_changes_color_velocity_magnitude(self):
		small_scale = self._simulate(mode="D", velocity_scale_mps=0.5)
		large_scale = self._simulate(mode="D", velocity_scale_mps=3.0)

		c_small = np.abs(np.asarray(small_scale["d_mode"]["color_velocity"], dtype=float)).mean()
		c_large = np.abs(np.asarray(large_scale["d_mode"]["color_velocity"], dtype=float)).mean()
		self.assertGreater(c_small, c_large)

	def test_wall_filter_reduces_average_confidence(self):
		off = self._simulate(mode="D", wall_motion_filter=False)
		on = self._simulate(mode="D", wall_motion_filter=True)

		c_off = np.asarray(off["d_mode"]["confidence"], dtype=float).mean()
		c_on = np.asarray(on["d_mode"]["confidence"], dtype=float).mean()
		self.assertGreater(c_off, c_on)

	def test_tissue_override_on_intersecting_region_changes_a_mode(self):
		baseline = self._simulate(mode="A")
		overridden = self._simulate(
			mode="A",
			tissue_overrides={
				"body": {
					"sound_speed": 2000.0,
					"echogenicity": 1.0,
					"impedance": 8.0e6,
					"attenuation_db_cm_mhz": 2.5,
				}
			},
		)

		rf_base = np.asarray(baseline["a_mode"]["rf"], dtype=float)
		rf_override = np.asarray(overridden["a_mode"]["rf"], dtype=float)
		self.assertGreater(float(np.linalg.norm(rf_override - rf_base)), 0.1)

	def test_gate_depth_controls_confidence_peak_location(self):
		gate_result = self._simulate(mode="D", gate_depth_mm=30.0)
		d_mode = gate_result["d_mode"]

		conf_depth_profile = np.asarray(d_mode["confidence"], dtype=float).mean(axis=1)
		peak_idx = int(np.argmax(conf_depth_profile))
		peak_depth = d_mode["depth_mm"][peak_idx]
		self.assertAlmostEqual(peak_depth, 30.0, delta=5.0)
