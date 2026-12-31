
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed" }, 405);
  }

  try {
    const URL = Deno.env.get("SUPABASE_URL")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const GEMINI = Deno.env.get("GEMINI_API_KEY")!;

    if (!URL || !ANON || !SERVICE || !GEMINI) {
      throw new Error("Backend secrets are not configured");
    }

    const auth = req.headers.get("Authorization");
    if (!auth) return reply({ error: "Login required" }, 401);

    const userClient = createClient(URL, ANON, {
      global: { headers: { Authorization: auth } },
    });

    const { data: userData, error: authError } =
      await userClient.auth.getUser();

    if (authError || !userData.user) {
      return reply({ error: "Invalid session" }, 401);
    }

    const user = userData.user;
    const admin = createClient(URL, SERVICE);

    const body = await req.json();
    if (!body.videoId) {
      return reply({ error: "Video ID required" }, 400);
    }

    const { data: video, error: videoError } = await admin
      .from("video_projects")
      .select("*")
      .eq("id", body.videoId)
      .eq("user_id", user.id)
      .single();

    if (videoError || !video) {
      return reply({ error: "Video not found" }, 404);
    }

    const storagePath = video.storage_path || video.file_path;
    if (!storagePath) {
      throw new Error("Video storage path is missing");
    }

    await admin
      .from("video_projects")
      .update({ status: "processing" })
      .eq("id", video.id);

    const { data: file, error: downloadError } = await admin.storage
      .from("viral-videos")
      .download(storagePath);

    if (downloadError || !file) {
      throw new Error("Could not download video from storage");
    }

    const mimeType = video.mime_type || file.type || "video/mp4";
    const bytes = new Uint8Array(await file.arrayBuffer());

    // Upload video to Gemini Files API
    const uploadStart = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${GEMINI}`,
      {
        method: "POST",
        headers: {
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(bytes.length),
          "X-Goog-Upload-Header-Content-Type": mimeType,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          file: { display_name: video.title || "Viral Engine Video" },
        }),
      },
    );

    if (!uploadStart.ok) {
      throw new Error("Gemini upload initialization failed: " +
        await uploadStart.text());
    }

    const uploadUrl = uploadStart.headers.get("x-goog-upload-url");
    if (!uploadUrl) throw new Error("Gemini upload URL missing");

    const uploadResult = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.length),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize",
      },
      body: bytes,
    });

    if (!uploadResult.ok) {
      throw new Error("Gemini video upload failed: " +
        await uploadResult.text());
    }

    const uploaded = await uploadResult.json();
    let geminiFile = uploaded.file;

    if (!geminiFile?.uri) {
      throw new Error("Gemini did not return a file URI");
    }

    // Wait until Gemini finishes processing the video
    for (let i = 0; i < 60; i++) {
      if (geminiFile.state === "ACTIVE") break;

      if (geminiFile.state === "FAILED") {
        throw new Error("Gemini video processing failed");
      }

      await new Promise((resolve) => setTimeout(resolve, 3000));

      const statusResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${geminiFile.name}?key=${GEMINI}`,
      );

      if (!statusResponse.ok) {
        throw new Error("Could not check Gemini processing status");
      }

      geminiFile = await statusResponse.json();
    }

    if (geminiFile.state !== "ACTIVE") {
      throw new Error("Video processing timed out");
    }

    const prompt = `
You are VIRAL ENGINE AI, a professional video content analyst.

Analyze the complete uploaded video. Do not invent dialogue,
events, facts, trends, or timestamps. If something is unclear,
say so.

Return ONLY valid JSON with these fields:

{
  "summary": "Detailed video summary",
  "category": "Content category",
  "language": "Detected language",
  "transcript": "Dialogue or speech transcript; mark unclear parts",
  "hook": "Best opening hook",
  "key_moments": [
    {"time": "timestamp if available", "event": "What happens"}
  ],
  "audience": "Likely target audience",
  "tone": "Emotional tone",
  "suggestions": ["Practical improvement suggestions"],
  "youtube": {
    "title": "SEO title",
    "description": "YouTube description",
    "caption": "YouTube caption",
    "hashtags": ["hashtags"],
    "tags": ["search tags"],
    "thumbnail_text": "Thumbnail text",
    "pinned_comment": "Pinned comment"
  },
  "facebook": {
    "title": "Facebook title",
    "description": "Facebook description",
    "caption": "Facebook-specific caption",
    "hashtags": ["hashtags"]
  },
  "instagram": {
    "caption": "Instagram-specific caption",
    "hashtags": ["hashtags"],
    "reel_title": "Short reel title"
  }
}

Make each platform's content different and appropriate to its audience.
Use Hindi when the video is Hindi; otherwise use the detected language.
`;

    const analysisResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              {
                file_data: {
                  mime_type: geminiFile.mimeType || mimeType,
                  file_uri: geminiFile.uri,
                },
              },
            ],
          }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.4,
          },
        }),
      },
    );

    if (!analysisResponse.ok) {
      throw new Error("Gemini analysis failed: " +
        await analysisResponse.text());
    }

    const result = await analysisResponse.json();
    const rawText =
      result.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) throw new Error("Gemini returned an empty response");

    const analysis = JSON.parse(rawText);

    const { error: saveError } = await admin
      .from("video_projects")
      .update({
        status: "completed",
        analysis: analysis,
      })
      .eq("id", video.id)
      .eq("user_id", user.id);

    if (saveError) {
      throw new Error("Could not save analysis: " + saveError.message);
    }

    return reply({
      success: true,
      videoId: video.id,
      analysis,
    });

  } catch (error) {
    console.error("VIRAL ENGINE AI:", error);

    return reply({
      success: false,
      error: error instanceof Error ? error.message : "Analysis failed",
    }, 500);
  }
});
