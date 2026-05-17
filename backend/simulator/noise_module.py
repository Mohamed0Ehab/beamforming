"""
Noise Module
Adds Gaussian noise to simulation outputs based on SNR parameter.
SNR = 0    → maximum noise (completely random)
SNR = 1000 → near-zero noise (clean signal)
"""
import numpy as np

class NoiseGenerator:
    """
    Applies Gaussian noise to simulation outputs based on SNR parameter.
    SNR = 0    → maximum noise (completely random)
    SNR = 1000 → near-zero noise (clean signal)
    """
    def __init__(self, snr: float, seed: int = None):
        self.snr = 0.001 if snr <= 0 else snr
        self.seed = seed

    def _get_noise_sigma(self, signal: np.ndarray) -> float:
        signal_power = np.mean(signal ** 2)
        if signal_power == 0:
            signal_power = 1.0
        return np.sqrt(signal_power / self.snr)

    def add_to_heatmap(self, heatmap: np.ndarray) -> np.ndarray:
        noise_sigma = self._get_noise_sigma(heatmap)
        rng = np.random.RandomState(self.seed) if self.seed is not None else np.random
        noise = rng.normal(0, noise_sigma, heatmap.shape)
        return np.clip(heatmap + noise, 0, 1)

    def add_to_beam_profile(self, magnitudes: np.ndarray) -> np.ndarray:
        noise_sigma = self._get_noise_sigma(magnitudes)
        rng = np.random.RandomState(self.seed + 1 if self.seed is not None else None) if self.seed is not None else np.random
        noise = rng.normal(0, noise_sigma, magnitudes.shape)
        return np.clip(magnitudes + noise, 0, 1)
