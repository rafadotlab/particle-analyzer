# Particle analyzer

Counts and measures particles in SEM images (for example, gold nanoparticles on ITO):
number of particles, total and relative coverage, area, equivalent diameter and Feret diameter.

- **Notebook (Google Colab):** [open the notebook](https://colab.research.google.com/github/rafadotlab/particle-analyzer/blob/main/notebook/particle_analyzer.ipynb), step by step, with the image after each treatment.
- **Web page:** https://rafadotlab.github.io/particle-analyzer/, the same step-by-step workflow in boxes: each step has its parameters, an *Apply* button and the treated image. The image is analyzed on your computer (Python running in the browser via [Pyodide](https://pyodide.org)); it is not uploaded anywhere.

Both use the same code, [`analysis.py`](analysis.py), so they give the same results.

This project is listed on the Projects page of rafa.lab: https://rafadotlab.github.io/projects.html

## Repository

```
analysis.py                        the analysis: one function per step (the core)
notebook/particle_analyzer.ipynb   the analysis applied step by step, showing each image
index.html, app.js, style.css      the web page, which runs analysis.py in the browser
examples/ito37f_007_e.tif          example SEM image (Au on ITO, X15,000) for the web page's "Load example"
```

When you change `app.js`, `style.css` or `analysis.py`, raise the version number in `index.html` (`?v=`) and in
`VERSION` in `app.js`, so browsers don't mix a cached old file with a new one.

## How the analysis works (`analysis.py`)

Each step is a function. The output of one step is the input of the next.

| Step | Function | What it does and why | Parameters (default) |
|---|---|---|---|
| 1. Load | `load_image_array` | Reads the file as 8-bit grayscale (color with the ITU-R 601 weights, 16-bit divided by 256), so the gray-level thresholds mean the same for every image. | – |
| 2. Crop | `crop` | Removes the SEM information bar and any region that should not be counted. Coverage is relative to the cropped area. | `top`, `bottom`, `left`, `right` (whole image) |
| 3. Bilateral filter | `bilateral_filter` | Smooths noise **without blurring edges**: neighbors are weighted by distance and by gray-level similarity, so pixels across a particle edge barely mix. Gives a cleaner threshold. | `use_filter` (on), `filter_radius` (1 px; up to 5 px on the web page) |
| 4. Threshold | `threshold` | Particles are the pixels with `threshold_min <= gray <= threshold_max`, because gold particles are brighter than the ITO. | `threshold_min` (145), `threshold_max` (255) |
| 5. Split touching particles | `split_touching_objects` | Distance-transform watershed: the distance to the background peaks at each particle center and dips where two particles touch, so the mask is cut along the dips. `split_sigma` smooths the distance map (higher: fewer cuts). | `split` (on), `split_sigma` (3.5) |
| 6. Measure and filter | `measure_particles` | Labels each connected particle and measures it with scikit-image `regionprops`: area, equivalent diameter (circle with the same area) and maximum Feret diameter (longest distance across, shows elongated particles). Converts pixels to µm with the scale and drops particles below the minimum area (noise specks). | `px_per_um` (106), `min_area_um2` (0.0001) |
| 7. Statistics | `summarize` | Count, total coverage (µm²), relative coverage (% of the cropped area), and mean ± sample standard deviation (n−1) of area, equivalent diameter and Feret diameter. | – |

The notebook calls these functions one by one. The web page does the same through `run_step()`, which keeps each
step's result for the next one. `analyze()` runs all the steps at once, with the same results.

**Scale presets** (`SCALE_PRESETS_PX_PER_UM`): X5000 = 53, X10000 = 106, X15000 = 160 pixels per µm.
For another magnification, set `px_per_um` to your own value (scale bar length in pixels / its length in µm).

Only numpy, scipy, scikit-image and Pillow are used, so the same file runs in Colab, Jupyter and the browser.
The bilateral filter follows SimpleITK's `Bilateral` filter, and the split follows `split_touching_objects`
from napari-segment-blobs-and-things-with-membranes.

## Using the notebook

Each step of `analysis.py` has its own cell, with its parameters and the image it produces:

```
1. Image → 2. Crop → 3. Bilateral filter → 4. Threshold → 5. Split → 6. Particles found
→ 7. Area filter and statistics → 8. Histogram → 9. Save (CSV)
```

- Each cell stores its result in a variable that the next cell uses
  (`img → img_cropped → img_filter → img_binary → img_selected → label_image, rows → kept → data`).
  To change a parameter, edit it in its step and re-run from that step down; earlier steps don't need to run again.
- Step 7 outlines the kept particles in red and the ones removed by the area filter in yellow.
- The first cell downloads `analysis.py` from the `main` branch, so a change to it reaches the notebook once it is on `main`.
- To save changes from Colab: **File → Save a copy in GitHub**, branch `main`, path `notebook/particle_analyzer.ipynb`
  (keep this path). Leave out the cell outputs to keep the file small.

## Using the web page

The page has the same boxes as the notebook, from 1. Image to 9. Save:

- **Load an image** (TIFF, PNG, JPG or BMP) or click **Load example**, which loads
  `examples/ito37f_007_e.tif` and fills every box with parameters that work for it (crop 200–800,
  threshold 145–255, X15,000 scale of 160 px/µm).
- Each box unlocks once the previous one has been applied. **Run all steps** applies every box in order.
  Changing a parameter and pressing *Apply* re-runs that step and clears the results below it.
- **Filter radius is limited to 5 px** on the page: the filter runs much slower in the browser, and 1–2 px is
  usually enough. The notebook has no limit.
- **Save** exports the particle table (CSV), the step 7 outlined image (PNG) and the step 8 histogram (PNG).
- Buttons and the file input stay disabled while Python is loading or a step is running.
  Errors (a file that is not an image, invalid parameters, `analysis.py` not downloaded) are shown in the
  status line, and old results are hidden.

## Notes and limitations

- Results depend strongly on the threshold and the scale. Always check the outline images.
- The scale presets were measured on one SEM. Check them against the scale bar of your own images.
- **Splitting touching particles is limited.** Small touching particles often stay joined: in tests with two
  touching disks of 6–50 px radius, most pairs stayed as one particle, which then counts as one larger particle.
- Statistics, histogram and outlines all use the same particles (after the minimum-area filter).

## License

[MIT](LICENSE)
