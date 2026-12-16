"""Particle analysis for SEM images (e.g. gold nanoparticles on ITO).

Pipeline (one function per step, so a notebook can show the image after each one):
    1. load_image_array        8-bit grayscale, so the gray-level thresholds mean the same for every image
    2. crop                    remove the SEM information bar and edges that should not be counted
    3. bilateral_filter        reduce noise without blurring the particle edges (optional)
    4. threshold               particles are the pixels in a gray-level range (Au is brighter than ITO)
    5. split_touching_objects  distance-transform watershed to cut touching particles (optional)
    6. measure_particles       label each particle, measure it in micrometers, drop tiny noise specks
    7. summarize               count, coverage, mean and standard deviation of the sizes
analyze() runs all the steps at once (used by the web page).

Only numpy, scipy, scikit-image and Pillow are used, so the same file runs in
Google Colab / Jupyter and in the browser (Pyodide).
"""

import io
import math

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import measure, morphology, segmentation
from skimage.feature import peak_local_max
from skimage.filters import gaussian, sobel

# Pixels per micrometer for the SEM magnifications used so far.
SCALE_PRESETS_PX_PER_UM = {"X5000": 53, "X10000": 106, "X15000": 160}

COLUMNS = [
    "label",
    "area_um2",
    "area_filled_um2",
    "equivalent_diameter_um",
    "feret_diameter_max_um",
    "area_px",
]


# ---------------------------------------------------------------------------
# 1. Loading
# ---------------------------------------------------------------------------
def load_image_array(data):
    """Read image bytes (TIFF, PNG, JPG, BMP...) and return an 8-bit grayscale array.

    Color is converted with the ITU-R 601 luma weights (the usual grayscale conversion),
    16-bit images are divided by 256. Other types (32-bit, float) are stretched to 0-255.
    """
    try:
        im = Image.open(io.BytesIO(bytes(data)))
    except Image.UnidentifiedImageError:
        raise ValueError("this file is not an image that can be read (use TIFF, PNG, JPG or BMP)") from None
    with im:
        im.seek(0)  # first page of multi-page TIFFs
        if im.mode not in ("L", "I;16", "I;16B", "I;16L", "I", "F"):
            im = im.convert("L")
        arr = np.asarray(im)
    note = ""
    if arr.dtype == np.uint8:
        pass
    elif arr.dtype == np.uint16 or arr.dtype.str.endswith("u2"):
        arr = (arr.astype(np.uint16) >> 8).astype(np.uint8)
        note = "16-bit image converted to 8-bit"
    else:
        arr = arr.astype(np.float64)
        lo, hi = float(arr.min()), float(arr.max())
        arr = np.zeros_like(arr) if hi <= lo else (arr - lo) * (255.0 / (hi - lo))
        arr = np.clip(np.rint(arr), 0, 255).astype(np.uint8)
        note = "converted to 8-bit by stretching its gray levels"
    if arr.ndim != 2:
        raise ValueError(f"expected a single grayscale image, got shape {arr.shape}")
    return arr, note


# ---------------------------------------------------------------------------
# 2-5. Image processing
# ---------------------------------------------------------------------------
def crop(img, top, bottom, left, right):
    """Return img[top:bottom, left:right], checking the box is inside the image."""
    h, w = img.shape
    top, bottom, left, right = int(top), int(bottom), int(left), int(right)
    if not (0 <= top < bottom <= h and 0 <= left < right <= w):
        raise ValueError(
            f"crop box must satisfy 0 <= top < bottom <= {h} and 0 <= left < right <= {w}"
        )
    return img[top:bottom, left:right]


def bilateral_filter(img, radius=1.0, range_sigma=50.0):
    """Edge-preserving smoothing: each pixel becomes a weighted mean of its neighbors,
    weighted by distance (spatial sigma = radius, in px) and by gray-level difference
    (range_sigma). Pixels across an edge differ a lot in gray level, so they barely mix:
    noise is smoothed but the particle outlines stay sharp, which gives a cleaner threshold.
    Follows SimpleITK's Bilateral filter (ITK BilateralImageFilter with its defaults).
    """
    radius = float(radius)
    if radius <= 0:
        raise ValueError("filter radius must be positive")
    range_sigma = float(range_sigma)
    half = int(math.ceil(2.5 * radius))     # ITK: kernel radius = 2.5 spatial sigmas
    range_used = 4.0 * range_sigma          # ITK: ignores differences above 4 range sigmas
    samples = 100                           # ITK: lookup table of the range Gaussian
    table = np.exp(-0.5 * (np.arange(samples) * (range_used / samples)) ** 2 / range_sigma**2)

    x = img.astype(np.float64)
    h, w = x.shape
    padded = np.pad(x, half, mode="edge")   # ITK: zero-flux Neumann boundary
    num = np.zeros_like(x)
    den = np.zeros_like(x)
    for dy in range(-half, half + 1):
        for dx in range(-half, half + 1):
            spatial = math.exp(-(dy * dy + dx * dx) / (2.0 * radius * radius))
            neighbor = padded[half + dy:half + dy + h, half + dx:half + dx + w]
            diff = np.abs(neighbor - x)
            index = np.minimum((diff * (samples / range_used)).astype(np.int64), samples - 1)
            weight = np.where(diff < range_used, spatial * table[index], 0.0)
            num += weight * neighbor
            den += weight
    out = num / den  # den > 0: the center pixel always has weight 1
    return np.clip(out, 0, 255).astype(np.uint8)  # truncates, like ITK's cast


def threshold(img, threshold_min, threshold_max):
    """Binary mask (0/255) of pixels with threshold_min <= value <= threshold_max."""
    tmin, tmax = int(threshold_min), int(threshold_max)
    if not (0 <= tmin <= tmax <= 255):
        raise ValueError("thresholds must satisfy 0 <= min <= max <= 255")
    return ((img >= tmin) & (img <= tmax)).astype(np.uint8) * 255


def split_touching_objects(binary, sigma=3.5):
    """Separate touching particles with a distance-transform watershed.

    The distance to the background peaks at each particle center and dips where two
    particles touch; the watershed grows one region per peak and cuts along the dips.
    sigma smooths the distance map: higher values merge nearby peaks (fewer cuts).
    Same algorithm as split_touching_objects in napari-segment-blobs-and-things-with-membranes.
    Returns a boolean mask with thin cuts between touching particles.
    """
    binary = np.asarray(binary) > 0
    distance = ndi.distance_transform_edt(binary)
    blurred_distance = gaussian(distance, sigma=float(sigma))
    footprint = np.ones((3,) * binary.ndim)
    coords = peak_local_max(blurred_distance, footprint=footprint, labels=binary.astype(np.int32))
    mask = np.zeros(distance.shape, dtype=bool)
    mask[tuple(coords.T)] = True
    markers = measure.label(mask)
    labels = segmentation.watershed(-blurred_distance, markers, mask=binary)
    # keep the particle outlines, but cut where two watershed regions meet
    edges = sobel(labels)
    edges2 = sobel(binary.astype(np.float64))
    almost = np.logical_not(np.logical_xor(edges != 0, edges2 != 0)) & binary
    return morphology.opening(almost)  # same result as the deprecated binary_opening


# ---------------------------------------------------------------------------
# 6-7. Measuring
# ---------------------------------------------------------------------------
def _mean_std(values):
    """Mean and sample standard deviation (ddof=1, like pandas). None if undefined."""
    values = np.asarray(values, dtype=np.float64)
    mean = float(values.mean()) if values.size else None
    std = float(values.std(ddof=1)) if values.size > 1 else None
    return mean, std


def measure_particles(selected, px_per_um, min_area_um2=0.0):
    """Label the particles in a binary mask and measure them in micrometers.

    Each connected group of pixels is one particle. Measures: area; equivalent diameter
    (diameter of the circle with the same area); maximum Feret diameter (longest distance
    between two points of the outline, which shows elongated particles). Particles with
    area <= min_area_um2 are dropped: they are usually noise specks, not particles.

    Returns (label_image, rows, kept, kept_labels): rows has every particle, kept only the
    ones above the minimum area. Each row keeps its particle's label, so filtering the
    table and drawing the outlines always refer to the same particles.
    """
    px_per_um = float(px_per_um)
    if px_per_um <= 0:
        raise ValueError("pixels per micrometer must be positive")
    scale = 1.0 / px_per_um  # micrometers per pixel

    label_image = measure.label(np.asarray(selected) > 0)
    rows = []
    for p in measure.regionprops(label_image):
        rows.append(
            {
                "label": int(p.label),
                "area_um2": float(p.area) * scale**2,
                "area_filled_um2": float(p.area_filled) * scale**2,
                "equivalent_diameter_um": float(p.equivalent_diameter_area) * scale,
                "feret_diameter_max_um": float(p.feret_diameter_max) * scale,
                "area_px": int(p.area),
            }
        )
    kept = filter_by_area(rows, min_area_um2)
    kept_labels = np.array([r["label"] for r in kept], dtype=label_image.dtype)
    return label_image, rows, kept, kept_labels


def filter_by_area(rows, min_area_um2):
    """Particles with area > min_area_um2 (smaller ones are usually noise specks)."""
    return [r for r in rows if r["area_um2"] > float(min_area_um2)]


def summarize(kept, n_total, shape, px_per_um):
    """Statistics of the kept particles. Coverage is relative to the analyzed (cropped) area."""
    scale = 1.0 / float(px_per_um)
    image_area_um2 = shape[0] * shape[1] * scale**2
    areas = [r["area_um2"] for r in kept]
    coverage = float(sum(areas))
    mean_area, std_area = _mean_std(areas)
    mean_eq, std_eq = _mean_std([r["equivalent_diameter_um"] for r in kept])
    mean_feret, std_feret = _mean_std([r["feret_diameter_max_um"] for r in kept])
    return {
        "count": len(kept),
        "removed": n_total - len(kept),
        "coverage_um2": coverage,
        "coverage_pct": coverage * 100.0 / image_area_um2,
        "mean_area_um2": mean_area,
        "std_area_um2": std_area,
        "mean_eq_diameter_um": mean_eq,
        "std_eq_diameter_um": std_eq,
        "mean_feret_um": mean_feret,
        "std_feret_um": std_feret,
        "height_px": int(shape[0]),
        "width_px": int(shape[1]),
        "image_area_um2": image_area_um2,
    }


def outline_rgba(gray, label_image, kept_labels, removed_labels=()):
    """RGBA image (flattened uint8) of the gray image with the kept particles outlined in red
    and, if given, the removed ones in yellow."""
    rgba = np.empty(gray.shape + (4,), dtype=np.uint8)
    rgba[..., 0] = gray
    rgba[..., 1] = gray
    rgba[..., 2] = gray
    rgba[..., 3] = 255
    for labels, color in ((removed_labels, (255, 210, 0, 255)), (kept_labels, (255, 0, 0, 255))):
        if len(labels):
            only = np.where(np.isin(label_image, labels), label_image, 0)
            edges = segmentation.find_boundaries(only, mode="thick")  # 2 px: visible when scaled down
            rgba[edges] = color
    return rgba.ravel()


HIST_PARAMS = ("equivalent_diameter_um", "feret_diameter_max_um", "area_um2")


def size_histogram(kept, hist_param="equivalent_diameter_um", bins=20):
    """Histogram of one size measure of the kept particles (the same ones as the statistics)."""
    if hist_param not in HIST_PARAMS:
        raise ValueError(f"unknown histogram parameter: {hist_param}")
    values = [r[hist_param] for r in kept]
    if values:
        counts, edges = np.histogram(values, bins=max(2, int(bins)))
    else:
        counts, edges = np.zeros(1, dtype=int), np.array([0.0, 1.0])
    return {"counts": counts.tolist(), "edges": edges.tolist()}


def gray_histogram(img):
    """Number of pixels at each gray level 0-255 (used to place the threshold limits)."""
    return {"counts": np.bincount(img.ravel(), minlength=256).tolist(), "edges": list(range(257))}


def analyze(
    img,
    top=0,
    bottom=None,
    left=0,
    right=None,
    use_filter=True,
    filter_radius=1.0,
    threshold_min=145,
    threshold_max=255,
    split=True,
    split_sigma=3.5,
    px_per_um=106,
    min_area_um2=0.0001,
    hist_param="equivalent_diameter_um",
    bins=20,
):
    """Run the whole pipeline at once on an 8-bit grayscale array. Returns a dict of plain values
    and the image after each step."""
    bottom = img.shape[0] if bottom is None else bottom
    right = img.shape[1] if right is None else right
    cropped = crop(img, top, bottom, left, right)
    filtered = bilateral_filter(cropped, filter_radius) if use_filter else cropped
    binary = threshold(filtered, threshold_min, threshold_max)
    selected = split_touching_objects(binary, split_sigma) if split else binary > 0

    label_image, rows, kept, kept_labels = measure_particles(selected, px_per_um, min_area_um2)
    return {
        "summary": summarize(kept, len(rows), cropped.shape, px_per_um),
        "columns": COLUMNS,
        "rows": kept,
        "overlay": outline_rgba(cropped, label_image, kept_labels),
        "threshold_hist": gray_histogram(filtered),  # of the image that is actually thresholded
        "size_hist": size_histogram(kept, hist_param, bins),
        "cropped": cropped,
        "filtered": filtered,
        "binary": binary,
        "selected": selected,
        "label_image": label_image,
    }


# ---------------------------------------------------------------------------
# Web page (Pyodide): the page runs the steps one at a time, like the notebook.
# Each step reads the result of the previous one from _state and stores its own.
# ---------------------------------------------------------------------------
STEPS = ("crop", "filter", "threshold", "split", "particles", "area", "histogram")
MAX_WEB_FILTER_RADIUS = 5  # px; the filter time grows with the radius squared
_state = {}


def _to_py(obj):
    return obj.to_py() if hasattr(obj, "to_py") else obj  # JavaScript objects from the page


def _gray(img):
    """An image for the page: flat 8-bit gray pixels and its size."""
    img = np.asarray(img)
    if img.dtype == bool:
        img = img.astype(np.uint8) * 255
    return {"gray": np.ascontiguousarray(img, dtype=np.uint8).ravel(),
            "height": int(img.shape[0]), "width": int(img.shape[1])}


def _outlined(gray, rgba, **extra):
    """An outlined image for the page (flat RGBA pixels and its size), plus other results."""
    return {"rgba": rgba, "height": int(gray.shape[0]), "width": int(gray.shape[1]), **extra}


def load_image(data):
    """Called by the page with the file bytes. Returns the image to show and its size."""
    img, note = load_image_array(_to_py(data))
    _state.clear()
    _state["image"] = img
    out = _gray(img)
    out["note"] = note
    return out


def run_step(step, params):
    """Run one step (one of STEPS) with the values of its box on the page."""
    if step not in STEPS:
        raise ValueError(f"unknown step: {step}")
    p = dict(_to_py(params))
    needs = {"crop": "image", "filter": "cropped", "threshold": "filtered", "split": "binary",
             "particles": "selected", "area": "rows", "histogram": "kept"}[step]
    if needs not in _state:
        raise ValueError("run the previous step first")
    s = _state
    # results of this step and the later ones are recomputed, so drop them first
    outputs = {"crop": ["cropped"], "filter": ["filtered"], "threshold": ["binary"], "split": ["selected"],
               "particles": ["label_image", "rows", "px_per_um"], "area": ["kept"], "histogram": []}
    for later in STEPS[STEPS.index(step):]:
        for key in outputs[later]:
            s.pop(key, None)
    if step == "crop":
        s["cropped"] = crop(s["image"], p["top"], p["bottom"], p["left"], p["right"])
        return _gray(s["cropped"])
    if step == "filter":
        if p["use_filter"] and float(p["filter_radius"]) > MAX_WEB_FILTER_RADIUS:
            raise ValueError(f"use a filter radius up to {MAX_WEB_FILTER_RADIUS} px (larger ones are too slow in the browser)")
        s["filtered"] = bilateral_filter(s["cropped"], p["filter_radius"]) if p["use_filter"] else s["cropped"]
        return _gray(s["filtered"])
    if step == "threshold":
        s["binary"] = threshold(s["filtered"], p["threshold_min"], p["threshold_max"])
        out = _gray(s["binary"])
        out["hist"] = gray_histogram(s["filtered"])
        return out
    if step == "split":
        s["selected"] = split_touching_objects(s["binary"], p["split_sigma"]) if p["split"] else s["binary"] > 0
        return _gray(s["selected"])
    if step == "particles":
        label_image, rows, _, labels = measure_particles(s["selected"], p["px_per_um"], 0)
        s.update(label_image=label_image, rows=rows, px_per_um=float(p["px_per_um"]))
        return _outlined(s["cropped"], outline_rgba(s["cropped"], label_image, labels), count=len(rows))
    if step == "area":
        kept = filter_by_area(s["rows"], p["min_area_um2"])
        kept_set = {r["label"] for r in kept}
        removed = [r["label"] for r in s["rows"] if r["label"] not in kept_set]
        s["kept"] = kept
        return _outlined(
            s["cropped"],
            outline_rgba(s["cropped"], s["label_image"], sorted(kept_set), removed),
            summary=summarize(kept, len(s["rows"]), s["cropped"].shape, s["px_per_um"]),
            columns=COLUMNS,
            rows=kept,
        )
    # step == "histogram"
    return size_histogram(s["kept"], p["hist_param"], p["bins"])
