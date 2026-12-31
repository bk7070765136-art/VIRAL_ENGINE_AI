const $ = (s) => document.querySelector(s);

const SUPABASE_URL =
  "https://ltcezhjdhcynsffqeryli.supabase.co";

const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx0Y2V6aGpkaGN5bnNmZnFlcnlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg3MjQyODIsImV4cCI6MjExNDMwMDI4Mn0.OEfT5G10Sk8aQW96MhvXRxv0YELfLYGsDTbCmRC8lu0";

const sb = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY
);

let selected = null;
SERVICE = Deno.env.get("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx0Y2V6aGpkaGN5bnNmZnFlcnlsIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5ODcyNDI4MiwiZXhwIjoyMTE0MzAwMjgyfQ

const drop = $("#dropzone");
const input = $("#video");
const btn = $("#analyze");

$("#browse").onclick = () => input.click();

drop.addEventListener("click", (e) => {
  if (e.target.id !== "browse") input.click();
});

["dragenter", "dragover"].forEach((event) => {
  drop.addEventListener(event, (e) => {
    e.preventDefault();
    drop.style.borderColor = "#9b91ff";
  });
});

["dragleave", "drop"].forEach((event) => {
  drop.addEventListener(event, (e) => {
    e.preventDefault();
    drop.style.borderColor = "#455274";
  });
});

drop.addEventListener("drop", (e) => {
  setFile(e.dataTransfer.files[0]);
});

input.onchange = () => setFile(input.files[0]);

function setFile(file) {
  if (!file) return;

  if (!file.type.startsWith("video/")) {
    say("Please select a valid video.");
    return;
  }

  selected = file;

  $("#file-info").textContent =
    `Selected: ${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;

  btn.disabled = false;
}

function say(message) {
  $("#status").textContent = message;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

function showContent(content) {
  const platforms = [
    ["YouTube", content.youtube],
    ["Facebook", content.facebook],
    ["Instagram", content.instagram]
  ];

  $("#results").innerHTML = platforms.map(([name, item]) => {
    if (!item) return "";

    return `
      <div class="result-card">
        <h3>${name}</h3>

        <b>Caption</b>
        <pre>${esc(item.caption)}</pre>
        <button class="text-btn" data-copy="${esc(item.caption)}">Copy caption</button>

        <br><br>
        <b>Hashtags</b>
        <pre>${esc((item.hashtags || []).join(" "))}</pre>
        <button class="text-btn" data-copy="${esc((item.hashtags || []).join(" "))}">Copy hashtags</button>

        <br><br>
        <b>Description</b>
        <pre>${esc(item.description)}</pre>
        <button class="text-btn" data-copy="${esc(item.description)}">Copy description</button>
      </div>
    `;
  }).join("");

  $("#results").querySelectorAll("[data-copy]").forEach((button) => {
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        say("Copied successfully.");
      } catch {
        say("Copy failed. Please select and copy the text.");
      }
    };
  });
}

async function loadProjects(userId) {
  const { data, error } = await sb
    .from("video_projects")
    .select("id, original_filename, status, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(10);

  if (error) {
    $("#project-list").textContent = error.message;
    return;
  }

  $("#project-list").innerHTML = data.length
    ? data.map((item) => `
        <div class="result-card">
          ${esc(item.original_filename)}
          <span style="float:right">${esc(item.status)}</span>
        </div>
      `).join("")
    : "No projects yet.";
}

async function startApp() {
  const { data, error } = await sb.auth.getSession();

  if (error) {
    say(error.message);
    return;
  }

  if (data.session) {
    await loadProjects(data.session.user.id);
  }
}

btn.onclick = async () => {
  if (!selected) return;

  btn.disabled = true;
  $("#results").innerHTML = "";

  try {
    const { data: sessionData, error: sessionError } =
      await sb.auth.getSession();

    if (sessionError) throw sessionError;

    let session = sessionData.session;

    if (!session) {
      const email = prompt("Enter your email for private sign-in:");

      if (!email) throw new Error("Sign-in cancelled.");

      const { error } = await sb.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: location.href
        }
      });

      if (error) throw error;

      say("Sign-in link sent. Open your email and sign in.");
      return;
    }

    say("Uploading video to private storage...");

    const path =
      `${session.user.id}/${crypto.randomUUID()}-${selected.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;

    const { error: uploadError } = await sb.storage
      .from("viral-videos")
      .upload(path, selected, {
        upsert: false,
        contentType: selected.type
      });

    if (uploadError) throw uploadError;

    const { data: project, error: insertError } = await sb
      .from("video_projects")
      .insert({
        user_id: session.user.id,
        original_filename: selected.name,
        storage_path: path,
        file_size: selected.size,
        status: "queued"
      })
      .select()
      .single();

    if (insertError) throw insertError;

    say("Video uploaded. Generating platform content...");

    const { data: result, error: functionError } =
      await sb.functions.invoke("analyze-video", {
        body: {
          videoId: project.id
        }
      });

    if (functionError) throw functionError;

    if (!result?.success) {
      throw new Error(result?.error || "Content generation failed");
    }

    say("Your platform content is ready.");

    showContent(result.content);

    await loadProjects(session.user.id);

  } catch (error) {
    say(error.message || "Something went wrong.");
  } finally {
    btn.disabled = !selected;
  }
};

sb.auth.onAuthStateChange(async (event, session) => {
  if (session) {
    await loadProjects(session.user.id);
    say("Private workspace connected.");
  }
});

startApp();
