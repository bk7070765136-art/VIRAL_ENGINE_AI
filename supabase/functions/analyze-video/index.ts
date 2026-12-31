
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json"
};

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: cors
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  try {
    if (req.method !== "POST") {
      return response({ error: "Method not allowed" }, 405);
    }

    const URL = Deno.env.get("SUPABASE_URL")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const GEMINI = Deno.env.get("GEMINI_API_KEY")!;

    if (!URL || !ANON || !SERVICE || !GEMINI) {
      throw new Error("Backend secrets are not configured");
    }

    // Authenticate user
    const auth = req.headers.get("Authorization");

    if (!auth) {
      return response({ error: "Login required" }, 401);
    }

    const userClient = createClient(URL, ANON, {
      global: { headers: { Authorization: auth } }
    });

    const { data: userData, error: authError } =
      await userClient.auth.getUser();

    if (authError || !userData.user) {
      return response({ error: "Invalid session" }, 401);
    }

    const user = userData.user;

    const admin = createClient(URL, SERVICE);

    const body = await req.json();

    if (!body.videoId) {
      return response({ error: "Video ID required" }, 400);
    }

    // Verify video ownership
    const { data: video, error: videoError } =
      await admin
        .from("video_projects")
        .select("*")
        .eq("id", body.videoId)
        .eq("user_id", user.id)
        .single();

    if (videoError || !video) {
      return response({ error: "Video not found" }, 404);
    }

    await admin
      .from("video_projects")
      .update({ status: "processing" })
      .eq("id", video.id);

    // Download private video
    const { data: file, error: downloadError } =
      await admin.storage
        .from("viral-videos")
        .download(video.storage_path);

    if (downloadError || !file) {
      throw new Error("Unable to download uploaded video");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());

    // Upload video to Gemini Files API
    const mime = file.type || "video/mp4";

    const start = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${GEMINI}`,
      {
        method: "POST",
        headers: {
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(bytes.length),
          "X-Goog-Upload-Header-Content-Type": mime,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          file: { display_name: video.original_filename }
        })
      }
    );

    if (!start.ok) {
      throw new Error("Gemini upload initialization failed");
    }

    const uploadUrl = start.headers.get("x-goog-upload-url");

    if (!uploadUrl) {
      throw new Error("Gemini upload URL missing");
    }

    const uploaded = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.length),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize",
        "Content-Type": mime
      },
      body: bytes
    });

    if (!uploaded.ok) {
      throw new Error("Gemini video upload failed");
    }

    const uploadResult = await uploaded.json();
    let geminiFile = uploadResult.file;

    // Wait for video processing
    for (let i = 0; i < 30; i++) {
      if (geminiFile.state === "ACTIVE") break;

      if (geminiFile.state === "FAILED") {
        throw new Error("Gemini video processing failed");
      }

      await new Promise(resolve => setTimeout(resolve, 2000));

      const check = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${geminiFile.name}?key=${GEMINI}`
      );

      if (!check.ok) throw new Error("Gemini status check failed");

      geminiFile = await check.json();
    }

    if (geminiFile.state !== "ACTIVE") {
      throw new Error("Video processing timeout. Try again later.");
    }

    const prompt = `
Analyze this video in detail.

Language: ${body.language || "Hindi + English"}

Return valid JSON only with these keys:

summary
category
detected_language
transcript_or_dialogue
hook
key_moments
audience
tone
improvement_suggestions

youtube:
title, description, hashtags, tags,
thumbnail_text, pinned_comment

facebook:
caption, description, hashtags

instagram:
caption, hashtags

Instructions:
- Understand the actual video.
- Generate different content for each platform.
- Make titles attractive and SEO relevant.
- Use relevant hashtags, not random trending hashtags.
- Never invent scenes, dialogue or facts.
- Never promise viral results.
`;

    const ai = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              {
                file_data: {
                  mime_type: geminiFile.mimeType || mime,
                  file_uri: geminiFile.uri
                }
              },
              { text: prompt }
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json"
          }
        })
      }
    );

    if (!ai.ok) {
      throw new Error("Gemini analysis request failed");
    }

    const aiData = await ai.json();

    const raw = aiData.candidates?.[0]?.content?.parts
      ?.map((part: { text?: string }) => part.text || "")
      .join("");

    if (!raw) throw new Error("AI returned empty response");

    const analysis = JSON.parse(raw);

    // Optional OpenAI content improvement
    const OPENAI = Deno.env.get("OPENAI_API_KEY");

    if (OPENAI) {
      const polish = await fetch(
        "https://api.openai.com/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENAI}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: "gpt-4.1-mini",
            messages: [
              {
                role: "system",
                content:
                  "Improve SEO and social media copy without inventing facts. Return the same JSON structure."
              },
              {
                role: "user",
                content: JSON.stringify(analysis)
              }
            ],
            response_format: { type: "json_object" }
          })
        }
      );

      if (polish.ok) {
        const result = await polish.json();
        const improved =
          result.choices?.[0]?.message?.content;

        if (improved) Object.assign(analysis, JSON.parse(improved));
      }
    }

    // Save analysis
    await admin
      .from("video_projects")
      .update({
        analysis,
        transcript: analysis.transcript_or_dialogue || null,
        category: analysis.category || null,
        language: analysis.detected_language || null,
        status: "completed",
        updated_at: new Date().toISOString()
      })
      .eq("id", video.id);

    // Save platform content
    const rows = [];

    for (const platform of [
      "youtube",
      "facebook",
      "instagram"
    ]) {
      if (
        analysis[platform] &&
        (body.platform === "all" || body.platform === platform)
      ) {
        const item = analysis[platform];

        rows.push({
          user_id: user.id,
          video_id: video.id,
          platform,
          title: item.title || null,
          caption: item.caption || null,
          description: item.description || null,
          hashtags: item.hashtags || [],
          keywords: item.tags || [],
          thumbnail_text: item.thumbnail_text || null,
          pinned_comment: item.pinned_comment || null
        });
      }
    }

    if (rows.length) {
      const { error } = await admin
        .from("generated_content")
        .insert(rows);

      if (error) throw error;
    }

    return response({
      success: true,
      analysis
    });

  } catch (error) {
    return response({
      success: false,
      error: error.message
    }, 500);
  }
});
