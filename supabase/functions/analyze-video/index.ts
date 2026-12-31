
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(data: unknown, status = 200) {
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
    return response({ error: "Method not allowed" }, 405);
  }

  try {
    const URL = Deno.env.get("SUPABASE_URL");
    const ANON = Deno.env.get("SUPABASE_ANON_KEY");
    const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const GEMINI = Deno.env.get("GEMINI_API_KEY");

    if (!URL || !ANON || !SERVICE || !GEMINI) {
      throw new Error("Backend secrets are missing");
    }

    const auth = req.headers.get("Authorization");
    if (!auth) return response({ error: "Login required" }, 401);

    const userClient = createClient(URL, ANON, {
      global: { headers: { Authorization: auth } },
    });

    const { data: userData, error: authError } =
      await userClient.auth.getUser();

    if (authError || !userData.user) {
      return response({ error: "Invalid login session" }, 401);
    }

    const admin = createClient(URL, SERVICE);
    const body = await req.json();

    if (!body.videoId) {
      return response({ error: "Video ID is required" }, 400);
    }

    const { data: video, error: videoError } = await admin
      .from("video_projects")
      .select("*")
      .eq("id", body.videoId)
      .eq("user_id", userData.user.id)
      .single();

    if (videoError || !video) {
      return response({ error: "Video not found" }, 404);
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
      throw new Error("Unable to access uploaded video");
    }

    const mimeType = video.mime_type || file.type || "video/mp4";
    const bytes = new Uint8Array(await file.arrayBuffer());

    // Upload video to Gemini
    const startUpload = await fetch(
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
          file: {
            display_name: video.title || "Viral Engine Video",
          },
        }),
      },
    );

    if (!startUpload.ok) {
      throw new Error("Gemini upload could not start: " +
        await startUpload.text());
    }

    const uploadUrl = startUpload.headers.get("x-goog-upload-url");
    if (!uploadUrl) throw new Error("Gemini upload URL not received");

    const uploadResponse = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.length),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize",
      },
      body: bytes,
    });

    if (!uploadResponse.ok) {
      throw new Error("Gemini video upload failed: " +
        await uploadResponse.text());
    }

    const uploaded = await uploadResponse.json();
    let geminiFile = uploaded.file;

    if (!geminiFile?.uri) {
      throw new Error("Gemini file URI not received");
    }

    // Wait for Gemini video processing
    for (let i = 0; i < 60; i++) {
      if (geminiFile.state === "ACTIVE") break;

      if (geminiFile.state === "FAILED") {
        throw new Error("Gemini could not process this video");
      }

      await new Promise((resolve) => setTimeout(resolve, 3000));

      const statusResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${geminiFile.name}?key=${GEMINI}`,
      );

      if (!statusResponse.ok) {
        throw new Error("Gemini processing status check failed");
      }

      geminiFile = await statusResponse.json();
    }

    if (geminiFile.state !== "ACTIVE") {
      throw new Error("Video processing timed out");
    }

    const prompt = `
You are VIRAL ENGINE AI, a professional social media SEO content writer.

Watch and understand the uploaded video.

IMPORTANT:
- Do not create or edit a video.
- Do not write a script or transcript.
- Do not invent events, dialogue, facts or trends.
- Understand the actual video topic, language and emotion.
- Generate separate content for YouTube, Facebook and Instagram.
- Captions, hashtags and descriptions must match the video.
- Use natural language and relevant SEO keywords.
- Do not use irrelevant or misleading hashtags.
- If the video is Hindi, write natural Hindi/Hinglish content.

Return ONLY valid JSON in this exact structure:

{
  "video_topic": "Short explanation of the video topic",
  "language": "Detected video language",
  "youtube": {
    "caption": "YouTube caption",
    "hashtags": ["#example", "#example2"],
    "description": "YouTube description"
  },
  "facebook": {
    "caption": "Facebook caption",
    "hashtags": ["#example", "#example2"],
    "description": "Facebook description"
  },
  "instagram": {
    "caption": "Instagram caption",
    "hashtags": ["#example", "#example2"],
    "description": "Instagram description"
  }
}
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
            temperature: 0.5,
          },
        }),
      },
    );

    if (!analysisResponse.ok) {
      throw new Error("Gemini content generation failed: " +
        await analysisResponse.text());
    }

    const result = await analysisResponse.json();
    const rawText =
      result.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) {
      throw new Error("Gemini returned no content");
    }

    const content = JSON.parse(rawText);

    const { error: saveError } = await admin
      .from("video_projects")
      .update({
        status: "completed",
        analysis: content,
      })
      .eq("id", video.id)
      .eq("user_id", userData.user.id);

    if (saveError) {
      throw new Error("Could not save generated content: " +
        saveError.message);
    }

    return response({
      success: true,
      videoId: video.id,
      content,
    });

  } catch (error) {
    console.error("VIRAL ENGINE AI:", error);

    return response({
      success: false,
      error: error instanceof Error
        ? error.message
        : "Something went wrong",
    }, 500);
  }
});
