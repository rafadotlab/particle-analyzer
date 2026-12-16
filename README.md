# Particle analyzer

Counts and measures particles in SEM images (for example, gold nanoparticles on ITO):
number of particles, total and relative coverage, area, equivalent diameter and Feret diameter.

- **Use it in the browser:** https://rafadotlab.github.io/particle-analyzer/
  The image is analyzed on your computer (Python running in the browser via [Pyodide](https://pyodide.org)); it is not uploaded anywhere.
- **Use it in Google Colab:** [open the notebook](https://colab.research.google.com/github/rafadotlab/particle-analyzer/blob/main/notebook/particle_analyzer.ipynb)

Both use the same code, [`analysis.py`](analysis.py), so they give the same results.

## How it works

1. **Load** the image as 8-bit grayscale (color is converted with the ITU-R 601 weights; 16-bit images are divided by 256).
2. **Crop**, typically to remove the SEM information bar.
3. **Bilateral filter** (optional): edge-preserving noise reduction.
4. **Threshold**: pixels with `threshold_min <= gray <= threshold_max` are particles.
5. **Split touching particles** (optional): distance-transform watershed.
6. **Measure** each particle and convert pixels to micrometers with the scale (pixels per µm).
7. **Filter** out particles smaller than the minimum area, then compute the statistics.

| Parameter | Default | Meaning |
|---|---|---|
| `top`, `bottom`, `left`, `right` | whole image | crop box in pixels |
| `use_filter`, `filter_radius` | on, 1 | bilateral filter and its spatial sigma (px) |
| `threshold_min`, `threshold_max` | 145, 255 | gray-level range of the particles |
| `split`, `split_sigma` | on, 3.5 | watershed split and the smoothing of the distance map |
| `px_per_um` | 106 | scale: X5000 = 53, X10000 = 106, X15000 = 160 |
| `min_area_um2` | 0.0001 | particles with a smaller area are ignored |

**Outputs:** number of particles; total coverage (µm²) and relative coverage (% of the cropped area);
mean ± standard deviation (sample, n−1) of area, equivalent diameter and maximum Feret diameter;
a table with one row per particle (downloadable as CSV); histograms; and the image with the counted particles outlined.

## Notes and limitations

- Results depend strongly on the threshold and the scale. Always check the outline image.
- The scale presets were measured on one SEM. Check them against the scale bar of your own images.
- The bilateral filter and the particle splitting reimplement the methods of
  `napari-simpleitk-image-processing` (SimpleITK `Bilateral`) and `napari-segment-blobs-and-things-with-membranes`
  (`split_touching_objects`) with numpy, scipy and scikit-image, so they also run in the browser.
  On a test image they give pixel-identical results to those packages.
- **Splitting touching particles is limited.** The split method (kept identical to the original notebook, so results
  stay comparable) often leaves small touching particles joined: in tests with two touching disks of 6–50 px radius,
  most pairs stayed as one particle. Check the outline image; joined pairs count as one larger particle.
- Statistics, histogram and outlines all use the same particles (after the minimum-area filter).

## Changes from the original notebook

- Imports were commented out, so the notebook failed in a fresh session. Fixed.
- Removed the hard-coded personal Google Drive path; images are uploaded or given as a generic path.
- The area filter drew the wrong particles (it compared particle labels, which start at 1, with table indices, which start at 0). Rows now keep their label.
- The size histogram used the unfiltered particles while the statistics used the filtered ones. Both now use the filtered particles.
- The threshold histogram showed the original image instead of the filtered, cropped image that is actually thresholded.
- Outlines were drawn on the uncropped image. They are now drawn on the cropped image.
- The duplicated analysis cell was merged; scale presets replace the hard-coded `1/106`.
- The notebook keeps the original step-by-step workflow (image, crop, filter, threshold, split, particles, area filter, histogram): each step has its own cell, its own parameters and shows the image it produces, so you can re-run from the step you change.

## License

[MIT](LICENSE)
