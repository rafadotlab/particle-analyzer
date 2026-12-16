// Particle analyzer page: loads Python (Pyodide) in the browser and runs analysis.py one step at a time,
// like the notebook. Nothing is uploaded anywhere: the image is read and analyzed on the visitor's computer.

// Version of the tool's files: keep it equal to the ?v= in index.html (see the note there).
const VERSION = "8";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const stepBoxes = [...document.querySelectorAll("section.step[data-step]")];
const steps = stepBoxes.map((box) => box.dataset.step);   // same names as analysis.STEPS

let analysis = null;      // the analysis.py module, once Python is ready
let pythonReady = false;
let imageLoaded = false;
let busy = false;
const done = new Set();   // steps whose result is shown and up to date
let keptRows = [], columns = [];
let lastHist = null;      // arguments of the step 8 chart, to draw it again at a higher resolution for saving
let imageName = "image";

// Lets the browser repaint (e.g. show "Running...") before Python blocks the page.
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.className = "status " + kind;
}

// Python errors arrive with a full traceback; the last line is the useful message.
function shortError(err) {
  const lines = String(err && err.message ? err.message : err).trim().split("\n");
  return lines[lines.length - 1].replace(/^\w*Error: /, "");
}

const toJs = (proxy) => {
  const value = proxy.toJs({ dict_converter: Object.fromEntries });
  proxy.destroy();
  return value;
};

// ---------- Start-up ----------
async function init() {
  try {
    const pyodide = await loadPyodide();
    await pyodide.loadPackage(["numpy", "scipy", "scikit-image", "pillow"]);
    const response = await fetch(`analysis.py?v=${VERSION}`);
    if (!response.ok) throw new Error(`could not download analysis.py (HTTP ${response.status})`);
    const code = await response.text();
    pyodide.FS.writeFile("analysis.py", code);
    analysis = pyodide.pyimport("analysis");
    if (!analysis.run_step) throw new Error("old version of analysis.py: reload the page");
    window.pyodide = pyodide;
    pythonReady = true;
    updateBoxes();
    setStatus("Ready. Choose an image to start.", "ok");
  } catch (err) {
    console.error(err);
    setStatus("Could not load the Python environment: " + shortError(err), "error");
  }
}

// ---------- Boxes: which ones are open ----------
function updateBoxes() {
  stepBoxes.forEach((box, i) => {
    const open = i === 0 ? imageLoaded : done.has(steps[i - 1]);
    box.classList.toggle("locked", !open);
    box.classList.toggle("done", done.has(steps[i]));
    box.querySelector(".apply").disabled = !open || busy;
  });
  $("box-save").classList.toggle("locked", !done.has("area"));
  $("download").disabled = !done.has("area") || busy;
  $("download-image").disabled = !done.has("area") || busy;
  $("download-hist").disabled = !done.has("histogram") || busy;
  $("run-all").disabled = !imageLoaded || busy;
  // no new image while steps are running (the next step would find the new image's empty state)
  $("file").disabled = !pythonReady || busy;
  $("load-example").disabled = !pythonReady || busy;
}

function readParams(box) {
  const params = {};
  for (const el of box.querySelectorAll("input[name], select[name]")) {
    if (el.name === "preset") continue;
    params[el.name] = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : el.value;
  }
  return params;
}

// Runs step `index`, then the later steps that were already shown (all of them with all = true),
// so every image on the page stays consistent with the boxes above it.
async function runFrom(index, all = false) {
  busy = true;
  updateBoxes();
  try {
    for (let j = index; j < steps.length; j++) {
      if (j !== index && !all && !done.has(steps[j])) break;
      const box = stepBoxes[j];
      const params = readParams(box);
      setStatus(`Running: ${box.querySelector("h2").textContent}...`);
      await nextFrame();
      try {
        const pyParams = window.pyodide.toPy(params);
        let out;
        try {
          out = toJs(analysis.run_step(steps[j], pyParams));
        } finally {
          pyParams.destroy();   // free the Python copy of the parameters
        }
        render(steps[j], box, out, params);
        done.add(steps[j]);
      } catch (err) {
        console.error(err);
        for (let k = j; k < steps.length; k++) {   // this step and the later ones are no longer valid
          done.delete(steps[k]);
          stepBoxes[k].querySelector(".output").hidden = true;
        }
        setStatus(`${box.querySelector("h2").textContent} failed: ${shortError(err)}`, "error");
        return;
      }
    }
    const next = stepBoxes.find((b) => !done.has(b.dataset.step));
    setStatus(next ? `Done. Next: ${next.querySelector("h2").textContent}.` : "Done: all steps applied.", "ok");
  } finally {
    busy = false;
    updateBoxes();
  }
}

stepBoxes.forEach((box, i) => box.querySelector(".apply").addEventListener("click", () => runFrom(i)));
$("run-all").addEventListener("click", () => runFrom(0, true));

// ---------- 1. Image ----------
// Reads the image bytes in Python, shows the image and resets the steps. Returns true if it worked.
async function loadImage(bytes, name) {
  imageName = name.replace(/\.[^.]+$/, "");
  setStatus("Reading the image...");
  await nextFrame();
  try {
    const out = toJs(analysis.load_image(bytes));
    const crop = stepBoxes[0];
    const set = (field, value, max) => {
      crop.querySelector(`[name=${field}]`).value = value;
      crop.querySelector(`[name=${field}]`).max = max;
    };
    set("top", 0, out.height - 1);
    set("bottom", out.height, out.height);
    set("left", 0, out.width - 1);
    set("right", out.width, out.width);
    $("image-info").textContent = `${name}: ${out.width} x ${out.height} px` + (out.note ? ` (${out.note})` : "");
    drawImage($("box-image").querySelector("canvas"), out);
    $("box-image").querySelector(".output").hidden = false;
    done.clear();
    for (const box of stepBoxes) box.querySelector(".output").hidden = true;
    imageLoaded = true;
    setStatus("Image loaded. Next: 2. Crop (Bottom cuts off the SEM information bar).", "ok");
  } catch (err) {
    console.error(err);
    imageLoaded = false;
    done.clear();
    // hide the previous image and its results, which no longer match the boxes
    $("box-image").querySelector(".output").hidden = true;
    for (const box of stepBoxes) box.querySelector(".output").hidden = true;
    setStatus("Could not read this image: " + shortError(err), "error");
  }
  updateBoxes();
  return imageLoaded;
}

$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (file) await loadImage(new Uint8Array(await file.arrayBuffer()), file.name);
});

// Example: an SEM image of gold nanoparticles on ITO at X15,000 and the parameters of each box that work
// well for it (the notebook's values; scale from the 1 µm scale bar, 160 px long).
const EXAMPLE = {
  file: "examples/ito37f_007_e.tif",
  params: {
    crop: { top: 200, bottom: 800, left: 200, right: 800 },
    filter: { use_filter: true, filter_radius: 1 },
    threshold: { threshold_min: 145, threshold_max: 255 },
    split: { split: true, split_sigma: 3.5 },
    particles: { px_per_um: 160 },
    area: { min_area_um2: 0.0001 },
    histogram: { hist_param: "equivalent_diameter_um", bins: 20 },
  },
};

$("load-example").addEventListener("click", async () => {
  busy = true;   // the example's download takes a moment: keep the other buttons off meanwhile
  updateBoxes();
  setStatus("Downloading the example image...");
  let bytes;
  try {
    const response = await fetch(`${EXAMPLE.file}?v=${VERSION}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    console.error(err);
    setStatus("Could not download the example image: " + shortError(err), "error");
    return;
  } finally {
    busy = false;
    updateBoxes();
  }
  if (!(await loadImage(bytes, EXAMPLE.file.split("/").pop()))) return;
  $("file").value = "";
  for (const box of stepBoxes) {
    for (const [field, value] of Object.entries(EXAMPLE.params[box.dataset.step] || {})) {
      const el = box.querySelector(`[name=${field}]`);
      if (el.type === "checkbox") el.checked = value;
      else el.value = value;
      el.dispatchEvent(new Event("input"));   // e.g. selects the matching magnification
    }
  }
  setStatus("Example loaded, with its parameters in every box. Apply the steps one by one, or click Apply all steps.", "ok");
});

// ---------- 6. Scale presets ----------
{
  const box = stepBoxes[steps.indexOf("particles")];
  const preset = box.querySelector("[name=preset]"), px = box.querySelector("[name=px_per_um]");
  preset.addEventListener("change", () => { if (preset.value !== "custom") px.value = preset.value; });
  px.addEventListener("input", () => {
    const match = [...preset.options].find((o) => o.value === px.value);
    preset.value = match ? match.value : "custom";
  });
}

// ---------- Results of each step ----------
const fmt = (x, digits) => (x == null || Number.isNaN(x) ? "–" : x.toFixed(digits));  // == null: None arrives as undefined
const pm = (mean, std, digits) => `${fmt(mean, digits)} ± ${fmt(std, digits)}`;

const PARAM_LABELS = {
  equivalent_diameter_um: "Equivalent diameter (µm)",
  feret_diameter_max_um: "Feret diameter (µm)",
  area_um2: "Area (µm²)",
};

function render(step, box, out, params) {
  const result = box.querySelector(".result");
  if (out.gray || out.rgba) drawImage(box.querySelector("canvas.image"), out);
  if (step === "crop") result.textContent = `Cropped size: ${out.width} x ${out.height} px`;
  if (step === "threshold") {
    // log scale: the background peak would otherwise hide the particles' gray levels
    drawBars(box.querySelector("canvas.hist"), out.hist.counts, out.hist.edges, "Gray level (count in log scale)",
      [params.threshold_min, params.threshold_max], true);
  }
  if (step === "particles") result.textContent = `Particles found: ${out.count}`;
  if (step === "area") renderStatistics(box, out, params);
  if (step === "histogram") {
    lastHist = { counts: out.counts, edges: out.edges, label: PARAM_LABELS[params.hist_param], param: params.hist_param };
    drawBars(box.querySelector("canvas.hist"), out.counts, out.edges, lastHist.label);
  }
  box.querySelector(".output").hidden = false;
}

function renderStatistics(box, out, params) {
  const s = out.summary;
  const items = [
    ["Number of particles", `${s.count}` +
      (s.removed ? ` (${s.removed} smaller than ${params.min_area_um2} µm² removed)` : "")],
    ["Total area coverage", `${fmt(s.coverage_um2, 2)} µm²`],
    ["Relative coverage", `${fmt(s.coverage_pct, 2)} %`],
    ["Average area", `${pm(s.mean_area_um2, s.std_area_um2, 4)} µm²`],
    ["Average equivalent diameter", `${pm(s.mean_eq_diameter_um, s.std_eq_diameter_um, 4)} µm`],
    ["Average Feret diameter", `${pm(s.mean_feret_um, s.std_feret_um, 4)} µm`],
    ["Analyzed region", `${s.width_px} x ${s.height_px} px = ${fmt(s.image_area_um2, 2)} µm²`],
  ];
  const dl = box.querySelector(".summary");
  dl.innerHTML = "";
  for (const [label, value] of items) {
    dl.append(Object.assign(document.createElement("dt"), { textContent: label }));
    dl.append(Object.assign(document.createElement("dd"), { textContent: value }));
  }

  keptRows = out.rows;
  columns = out.columns;
  const head = "<tr>" + columns.map((c) => `<th>${c}</th>`).join("") + "</tr>";
  const body = keptRows.map((r) =>
    "<tr>" + columns.map((c) => `<td>${Number.isInteger(r[c]) ? r[c] : r[c].toPrecision(5)}</td>`).join("") + "</tr>"
  ).join("");
  box.querySelector("table").innerHTML = head + body;
}

// Draws a step image: out.rgba (outlines) if present, otherwise the gray pixels in out.gray.
function drawImage(canvas, out) {
  const { width, height } = out;
  let rgba;
  if (out.rgba) {
    rgba = new Uint8ClampedArray(out.rgba.buffer, out.rgba.byteOffset, out.rgba.byteLength);
  } else {
    const gray = out.gray;
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      rgba[j] = rgba[j + 1] = rgba[j + 2] = gray[i];
      rgba[j + 3] = 255;
    }
  }
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
}

// Simple bar chart. counts: n values, edges: n+1 bin edges, markers: x positions drawn as red lines.
// scale > 1 draws the same chart on a canvas that many times larger (sharper when saved); background
// fills it (e.g. white) instead of leaving it transparent.
function drawBars(canvas, counts, edges, xLabel, markers = [], logScale = false, scale = 1, background = null) {
  const raw = counts;
  if (logScale) counts = counts.map((c) => Math.log10(1 + c));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const W = canvas.width / scale, H = canvas.height / scale;
  const pad = { left: 44, right: 12, top: 10, bottom: 36 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  ctx.clearRect(0, 0, W, H);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillStyle = "#555";

  const xMin = edges[0], xMax = edges[edges.length - 1];
  const yMax = Math.max(1, ...counts);
  const x = (v) => pad.left + ((v - xMin) / (xMax - xMin || 1)) * plotW;
  const y = (v) => pad.top + plotH - (v / yMax) * plotH;

  ctx.fillStyle = "#4a7fc1";
  counts.forEach((c, i) => {
    const x0 = x(edges[i]), x1 = x(edges[i + 1]);
    ctx.fillRect(x0, y(c), Math.max(1, x1 - x0 - (counts.length > 64 ? 0 : 1)), pad.top + plotH - y(c));
  });

  ctx.strokeStyle = "#999";
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, pad.top + plotH);
  ctx.lineTo(pad.left + plotW, pad.top + plotH);
  ctx.stroke();

  ctx.strokeStyle = "#c62828";
  ctx.lineWidth = 1.5;
  for (const m of markers) {
    ctx.beginPath();
    ctx.moveTo(x(m), pad.top);
    ctx.lineTo(x(m), pad.top + plotH);
    ctx.stroke();
  }
  ctx.lineWidth = 1;

  ctx.fillStyle = "#555";
  const tick = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Number(v.toPrecision(3)).toString());
  ctx.textAlign = "center";
  for (const v of [xMin, (xMin + xMax) / 2]) ctx.fillText(tick(v), x(v), pad.top + plotH + 14);
  ctx.textAlign = "right";   // the last value ends at the axis end instead of past the canvas edge
  ctx.fillText(tick(xMax), x(xMax), pad.top + plotH + 14);
  ctx.textAlign = "center";
  ctx.fillText(xLabel, pad.left + plotW / 2, H - 6);
  ctx.textAlign = "right";
  ctx.fillText(String(Math.max(...raw)), pad.left - 4, pad.top + 8);
  ctx.fillText("0", pad.left - 4, pad.top + plotH);
}

// ---------- 9. Save ----------
function saveBlob(blob, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

$("download").addEventListener("click", () => {
  const csv = [columns.join(",")].concat(keptRows.map((r) => columns.map((c) => r[c]).join(","))).join("\n");
  saveBlob(new Blob([csv], { type: "text/csv" }), `${imageName}_particles.csv`);
});

// the step 7 canvas already holds the outlined image at full resolution
$("download-image").addEventListener("click", () => {
  const canvas = stepBoxes[steps.indexOf("area")].querySelector("canvas.image");
  canvas.toBlob((blob) => saveBlob(blob, `${imageName}_particles.png`), "image/png");
});

// the chart is drawn again 3x larger on a white background, so it stays sharp in documents
$("download-hist").addEventListener("click", () => {
  const shown = stepBoxes[steps.indexOf("histogram")].querySelector("canvas.hist");
  const scale = 3;
  const canvas = Object.assign(document.createElement("canvas"), { width: shown.width * scale, height: shown.height * scale });
  drawBars(canvas, lastHist.counts, lastHist.edges, lastHist.label, [], false, scale, "#fff");
  canvas.toBlob((blob) => saveBlob(blob, `${imageName}_histogram_${lastHist.param}.png`), "image/png");
});

updateBoxes();
init();
