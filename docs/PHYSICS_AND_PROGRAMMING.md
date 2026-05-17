# Beamforming Simulation: Physics & Programming

A Phased Array Simulator is a powerful tool to understand how multiple independent wave sources can be coordinated to steer energy in specific directions without physically moving the antenna. This document bridges the gap between the theoretical physics governing these waves and the Object-Oriented Programming (OOP) paradigms we used to calculate them incredibly fast.

---

## 1. The Physics: Huygens' Principle & Superposition

At the heart of the simulation lies **Huygens' Principle**: every point on a wavefront can itself be considered a source of secondary spherical waves. In a phased array antenna, we have multiple discrete elements (antennas) that each emit electromagnetic waves. 

### Wave Propagation
When an element emits a wave, it travels outward. The phase of the wave at any point in space depends on its distance $r$ from the element and the wave number $k$ ($k = 2\pi / \lambda$). The instantaneous electric field $E$ at distance $r$ and time $t$ is:
$$E(r, t) \propto \cos(kr - \omega t)$$

### Superposition & Beam Steering
The total field at any point in space is the sum of the fields from all $N$ elements (Superposition). Because the waves travel different distances to reach a target point, they arrive at different times (and thus, different phases).

To "steer" the beam in a desired direction $\theta$, we apply an artificial phase delay $\phi_n$ to each $n$-th antenna element. We delay the elements that are physically closest to the target so that their waves wait for the waves from the further elements to catch up. 
$$\phi_n = -k \cdot x_n \cdot \sin(\theta)$$
By precisely coordinating these initial phase shifts, the crests of all $N$ waves will align perfectly along the $\theta$ direction, causing **Constructive Interference**. In all other directions, the crests and troughs mix randomly and cancel each other out (**Destructive Interference**).

---

## 2. The Programming: OOP Refactoring & Caching

Simulating 2D wave interference over a high-resolution grid involves extremely heavy mathematics. For a 256x256 grid and 8 elements, the backend must calculate the distance $r$ and trigonometric phase for over 520,000 spatial points *per simulation*.

To make the application real-time and responsive, we migrated from procedural code into an **Object-Oriented Programming (OOP)** model. OOP allows us to encapsulate state (physical geometry) and cache immutable computations.

### `AntennaArray` Class
**Physics:** Defines the physical geometry of the emitters array. It calculates where the elements are on the $x$-axis and applies window functions (like Hanning or Hamming) to reduce sidelobe energy (Apodization).
**Programming:** 
```python
class AntennaArray:
    def __init__(self, num_elements, spacing, window_type): ...
```
By encapsulating these properties, we don't need to recalculate the array layout every time the user slightly changes the steering angle.

### `WaveEnvironment` Class
**Physics:** Represents the vacuum/medium properties, encapsulating Frequency, Speed of Light, Wavelength, and wave numbers ($k$).

### `SimulationGrid` Class (The Performance Engine)
**Physics:** Represents the 2D Cartesian plane where we evaluate the interference pattern.
**Programming (Caching):** This class is the core of our performance optimization. Computing the Euclidean distance from every pixel to every antenna element is an $O(N \times \text{Pixels})$ operation.
```python
class SimulationGrid:
    def _precompute_distances(self):
        # Heavy math happens here, but only ONCE per physical layout
```
We use Python's `@lru_cache` on the factory that builds the `SimulationGrid`. 
If a user is dragging the "Steering Angle" slider back and forth, the `frequency`, `spacing`, and `num_elements` do not change. The system recognizes the state matches the cache, bypasses all the spatial matrix math, and instantly retrieves the `SimulationGrid` from RAM. This makes the slider feel highly responsive!

### `Beamformer` Class
**Programming:** This class takes the cached `SimulationGrid`, `AntennaArray`, and `WaveEnvironment`, and executes the dynamic final step: calculating the new phase delays and multiplying them against the pre-calculated geometry to generate the interference Heatmap and the Polar Beam Profile.

### `NoiseGenerator` Class
**Programming:** Encapsulates the signal-to-noise (SNR) mathematics, decoupling the random Gaussian statistical distortion logic from the clean wave physics logic.

---

## 3. Frontend Visualization: Real-Time Interference Simulation

In the Angular frontend, we visualize these physics using an HTML5 `<canvas>`.

Rather than just showing a static colored 2D heatmap envelope, the `HeatmapViewerComponent` implements a high-performance `requestAnimationFrame` loop. 
For every frame (60 times a second), the frontend calculates:
`wave = 0.5 + 0.5 * cos(k * r_n - steering_phases_n - time)`
for all $N$ elements and sums them. This explicitly animates the "secondary spherical waves" from Huygens' principle, allowing the user to literally watch the individual circular waves birth from the antennas and overlap perfectly to squeeze the energy into the steered directional beam!

---
*Created dynamically to track the architectural upgrade to Object-Oriented paradigms and the performance profiling underlying the Phased Array Simulator.*
