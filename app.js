// Particle analyzer page: loads Python (Pyodide) in the browser and runs analysis.py.
// Nothing is uploaded anywhere: the image is read and analyzed on the visitor's computer.

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const form = $("params");
const runButton = $("run");

let analysis = null;   // the analysis.py module, once Python is ready
let lastRows = [];     // particle table of the last analysis, for the CSV download
let imageName = "image";

// Lets the browser repaint (e.g. show "Analyzing...") before Python blocks the page.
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
    const code = await (await fetch("analysis.py")).text();
    pyodide.FS.writeFile("analysis.py", code);
    analysis = pyodide.pyimport("analysis");
    window.pyodide = pyodide;
    $("file").disabled = false;
    setStatus("Ready. Choose an image to start.", "ok");
  } catch (err) {
    console.error(err);
    setStatus("Could not load the Python environment: " + shortError(err), "error");
  }
}

// ---------- 1. Image ----------
$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) return;
  imageName = file.name.replace(/\.[^.]+$/, "");
  setStatus("Reading the image...");
  await nextFrame();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = toJs(analysis.load_image(bytes));
    const set = (name, value, max) => {
      form.elements[name].value = value;
      form.elements[name].max = max;
    };
    set("top", 0, info.height - 1);
    set("bottom", info.height, info.height);
    set("left", 0, info.width - 1);
    set("right", info.width, info.width);
    $("image-info").textContent = `${file.name}: ${info.width} x ${info.height} px` +
      (info.note ? ` (${info.note})` : "");
    runButton.disabled = false;
    setStatus("Image loaded. Adjust the parameters and click Analyze.", "ok");
  } catch (err) {
    console.error(err);
    runButton.disabled = true;
    setStatus("Could not read this image: " + shortError(err), "error");
  }
});

// ---------- 2. Parameters ----------
form.elements.preset.addEventListener("change", () => {
  const value = form.elements.preset.value;
  if (value !== "custom") form.elements.px_per_um.value = value;
});
form.elements.px_per_um.addEventListener("input", () => {
  const match = [...form.elements.preset.options].find((o) => o.value === form.elements.px_per_um.value);
  form.elements.preset.value = match ? match.value : "custom";
});

function readParams() {
  const f = form.elements;
  const num = (name) => Number(f[name].value);
  return {
    top: num("top"), bottom: num("bottom"), left: num("left"), right: num("right"),
    use_filter: f.use_filter.checked, filter_radius: num("filter_radius"),
    threshold_min: num("threshold_min"), threshold_max: num("threshold_max"),
    split: f.split.checked, split_sigma: num("split_sigma"),
    px_per_um: num("px_per_um"), min_area_um2: num("min_area_um2"),
    hist_param: f.hist_param.value, bins: num("bins"),
  };
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!analysis) return;
  const params = readParams();
  runButton.disabled = true;
  setStatus("Analyzing... (large images can take a few seconds)");
  await nextFrame();
  try {
    const result = toJs(analysis.analyze_loaded(window.pyodide.toPy(params)));
    render(result, params);
    setStatus(`Done: ${result.summary.count} particles.`, "ok");
  } catch (err) {
    console.error(err);
    setStatus("Analysis failed: " + shortError(err), "error");
  } finally {
    runButton.disabled = false;
  }
});

// ---------- 3. Results ----------
const fmt = (x, digits) => (x === null || Number.isNaN(x) ? "–" : x.toFixed(digits));
const pm = (mean, std, digits) => `${fmt(mean, digits)} ± ${fmt(std, digits)}`;

const PARAM_LABELS = {
  equivalent_diameter_um: "Equivalent diameter (µm)",
  feret_diameter_max_um: "Feret diameter (µm)",
  area_um2: "Area (µm²)",
};

function render(result, params) {
  const s = result.summary;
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
  $("summary").innerHTML = "";
  for (const [label, value] of items) {
    $("summary").insertAdjacentHTML("beforeend", "<dt></dt><dd></dd>");
    $("summary").lastElementChild.previousElementSibling.textContent = label;
    $("summary").lastElementChild.textContent = value;
  }

  // image after each step; the last step (outlines) is shown first
  lastImages = { ...result.steps, overlay: result.overlay, width: s.width_px, height: s.height_px };
  lastParams = params;
  showStep(selectedStep);

  // charts
  const t = result.threshold_hist;
  // log scale: the background peak would otherwise hide the particles' gray levels
  drawBars($("hist-threshold"), t.counts, t.edges, "Gray level (count in log scale)",
    [params.threshold_min, params.threshold_max], true);
  const h = result.size_hist;
  $("hist-size-title").textContent = `Particle size distribution: ${PARAM_LABELS[params.hist_param]}`;
  drawBars($("hist-size"), h.counts, h.edges, PARAM_LABELS[params.hist_param]);

  // table
  lastRows = result.rows;
  const cols = result.columns;
  const head = "<tr>" + cols.map((c) => `<th>${c}</th>`).join("") + "</tr>";
  const body = lastRows.map((r) =>
    "<tr>" + cols.map((c) => `<td>${Number.isInteger(r[c]) ? r[c] : r[c].toPrecision(5)}</td>`).join("") + "</tr>"
  ).join("");
  $("table").innerHTML = head + body;
  $("table").dataset.columns = cols.join(",");

  $("results").hidden = false;
}

// ---------- Image after each step ----------
let lastImages = null;       // gray images of each step + the RGBA outline image
let lastParams = null;
let selectedStep = "overlay";

const STEP_HINTS = {
  cropped: () => "Cropped image: the region that is analyzed.",
  filtered: (p) => p.use_filter
    ? `Bilateral filter (radius ${p.filter_radius} px): noise smoothed, particle edges kept.`
    : "Filter off: the cropped image is thresholded directly.",
  binary: (p) => `Threshold: white pixels have gray levels from ${p.threshold_min} to ${p.threshold_max}.`,
  selected: (p) => p.split
    ? `Touching particles split (sigma ${p.split_sigma}): look for thin black cuts between particles.`
    : "Split off: the threshold mask is used as it is.",
  overlay: (p) => `Red outlines: particles kept after the minimum-area filter (> ${p.min_area_um2} µm²), drawn on the cropped image.`,
};

function showStep(step) {
  selectedStep = step;
  for (const b of document.querySelectorAll(".steps button")) {
    b.setAttribute("aria-pressed", String(b.dataset.step === step));
  }
  if (!lastImages) return;
  const { width, height } = lastImages;
  const src = lastImages[step];
  let rgba;
  if (step === "overlay") {
    rgba = new Uint8ClampedArray(src.buffer, src.byteOffset, src.byteLength);
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0; i < src.length; i++, j += 4) {
      rgba[j] = rgba[j + 1] = rgba[j + 2] = src[i];
      rgba[j + 3] = 255;
    }
  }
  const canvas = $("step-image");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
  $("step-hint").textContent = STEP_HINTS[step](lastParams);
}

for (const b of document.querySelectorAll(".steps button")) {
  b.addEventListener("click", () => showStep(b.dataset.step));
}

// Simple bar chart. counts: n values, edges: n+1 bin edges, markers: x positions drawn as red lines.
function drawBars(canvas, counts, edges, xLabel, markers = [], logScale = false) {
  const raw = counts;
  if (logScale) counts = counts.map((c) => Math.log10(1 + c));
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  const pad = { left: 44, right: 12, top: 10, bottom: 36 };
  const plotW = W - pad.left - pad.right, plotH = H - pad.top - pad.bottom;
  ctx.clearRect(0, 0, W, H);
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
  for (const v of [xMin, (xMin + xMax) / 2, xMax]) ctx.fillText(tick(v), x(v), pad.top + plotH + 14);
  ctx.fillText(xLabel, pad.left + plotW / 2, H - 6);
  ctx.textAlign = "right";
  ctx.fillText(String(Math.max(...raw)), pad.left - 4, pad.top + 8);
  ctx.fillText("0", pad.left - 4, pad.top + plotH);
}

$("download").addEventListener("click", () => {
  const cols = $("table").dataset.columns.split(",");
  const csv = [cols.join(",")].concat(lastRows.map((r) => cols.map((c) => r[c]).join(","))).join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  link.download = `${imageName}_particles.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

init();
