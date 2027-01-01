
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
    : "Choose a video.";
});

button.addEventListener("click", async () => {
  if (!selectedFile) return;

  button.disabled = true;
  outputs.replaceChildren();

  let ffmpeg;

  try {
    // Read the selected file BEFORE loading FFmpeg.
    status.textContent = "Reading selected video...";
    const file = selectedFile;
    const videoBytes = new Uint8Array(await file.arrayBuffer());
    const duration = await readDuration(file);

    if (!Number.isFinite(duration) || duration <= 1) {
      throw new Error("Could not detect video duration.");
    }

    status.textContent = "Loading FFmpeg...";
    ffmpeg = new FFmpeg();

    ffmpeg.on("progress", ({ progress }) => {
      status.textContent =
        `Processing: ${Math.round(progress * 100)}%`;
    });

    const baseURL =
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";

    await ffmpeg.load({
      classWorkerURL: new URL("./Worker.js", import.meta.url).href,
      coreURL: await toBlobURL(
        `${baseURL}/ffmpeg-core.js`,
        "text/javascript"
      ),
      wasmURL: await toBlobURL(
        `${baseURL}/ffmpeg-core.wasm`,
        "application/wasm"
      )
    });

    const source = "input.mp4";

    status.textContent = "Preparing video...";
    await ffmpeg.writeFile(source, videoBytes);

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

    status.textContent = "Success! Both video parts are ready.";

  } catch (error) {
    status.textContent =
      "Split failed: " + (error.message || String(error));

  } finally {
    button.disabled = !selectedFile;
    if (ffmpeg) ffmpeg.terminate();
  }
});

function readDuration(file) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);

    video.preload = "metadata";

    video.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(video.duration);
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Cannot read video metadata."));
    };

    video.src = url;
  });
}
