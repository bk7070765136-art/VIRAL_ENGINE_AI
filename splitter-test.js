
import { FFmpeg } from "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js";
import { toBlobURL } from "https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/dist/esm/index.js";

const input = document.querySelector("#video");
const button = document.querySelector("#split");
const status = document.querySelector("#status");
const outputs = document.querySelector("#outputs");

let selectedFile = null;

input.addEventListener("change", () => {
  selectedFile = input.files?.[0] || null;
  outputs.replaceChildren();

  button.disabled = !selectedFile;

  status.textContent = selectedFile
    ? `Selected: ${selectedFile.name} (${(selectedFile.size / 1048576).toFixed(1)} MB)`
    : "Choose a video to begin.";
});

button.addEventListener("click", async () => {
  if (!selectedFile) return;

  button.disabled = true;
  outputs.replaceChildren();

  let ffmpeg;

  try {
    status.textContent = "Loading video processing engine...";

    ffmpeg = new FFmpeg();

    ffmpeg.on("progress", ({ progress }) => {
      status.textContent =
        `Processing video: ${Math.round(progress * 100)}%`;
    });

     const baseURL =
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";

await ffmpeg.load({
  classWorkerURL: await toBlobURL(
    "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/worker.js",
    "text/javascript"
  ),
  coreURL: await toBlobURL(
    `${baseURL}/ffmpeg-core.js`,
    "text/javascript"
  ),
  wasmURL: await toBlobURL(
    `${baseURL}/ffmpeg-core.wasm`,
    "application/wasm"
  )
});


    status.textContent = "Reading video information...";

    const duration = await readDuration(selectedFile);

    if (!Number.isFinite(duration) || duration <= 1) {
      throw new Error("Video duration could not be detected.");
    }

    const extension =
      selectedFile.name.split(".").pop().replace(/[^a-z0-9]/gi, "") || "mp4";

    const source = `input.${extension.toLowerCase()}`;

    status.textContent = "Loading video into local processor...";

    await ffmpeg.writeFile(
      source,
      new Uint8Array(await selectedFile.arrayBuffer())
    );

    const half = duration / 2;

    status.textContent = "Creating Part 1...";

    await ffmpeg.exec([
      "-i", source,
      "-t", String(half),
      "-map", "0:v:0",
      "-map", "0:a?",
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-c:a", "aac",
      "-movflags", "+faststart",
      "part-1.mp4"
    ]);

    status.textContent = "Creating Part 2...";

    await ffmpeg.exec([
      "-ss", String(half),
      "-i", source,
      "-map", "0:v:0",
      "-map", "0:a?",
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-c:a", "aac",
      "-movflags", "+faststart",
      "part-2.mp4"
    ]);

    status.textContent = "Preparing split video files...";

    for (const name of ["part-1.mp4", "part-2.mp4"]) {
      const data = await ffmpeg.readFile(name);
      const blob = new Blob([data], { type: "video/mp4" });
      const url = URL.createObjectURL(blob);

      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.textContent =
        `Download ${name} (${(blob.size / 1048576).toFixed(1)} MB)`;

      outputs.appendChild(link);
    }

    status.textContent =
      "Success! Video split into two playable MP4 files. Check both files.";

  } catch (error) {
    status.textContent =
      "Split failed: " + (error.message || String(error));

  } finally {
    button.disabled = !selectedFile;

    if (ffmpeg) {
      ffmpeg.terminate();
    }
  }
});

function readDuration(file) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);

    video.preload = "metadata";

    video.onloadedmetadata = () => {
      const duration = video.duration;
      URL.revokeObjectURL(url);
      resolve(duration);
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Browser cannot read this video."));
    };

    video.src = url;
  });
}
