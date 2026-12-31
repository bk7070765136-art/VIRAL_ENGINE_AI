# VIRAL ENGINE AI

Private, dark-mode video content intelligence workspace.

## Included
- Responsive dashboard UI
- Private Supabase Storage upload
- Email magic-link authentication
- Gemini video analysis endpoint
- Platform-specific YouTube, Facebook and Instagram content generation
- Supabase persistence for video analysis and generated assets

## Required setup
1. Run the SQL schema previously provided in Supabase SQL Editor.
2. In Supabase Storage, confirm the private `viral-videos` bucket and user-folder policies exist.
3. In Supabase Authentication > URL Configuration, add your deployed site URL and local URL to redirect allow list.
4. Deploy this folder to Netlify.
5. Add these Netlify environment variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`.
6. Redeploy after setting variables.

Never expose the service role key or Gemini key in browser code.

## Important limits
Large uploads are direct-to-Supabase and are subject to Supabase plan/storage limits. The current function downloads the uploaded object into memory and sends it to Gemini; very large files may exceed Netlify function execution/memory limits. For robust 2h+ production processing, replace this synchronous function with a durable queue/worker (Cloud Run, Railway, or similar) and resumable multipart uploads. This repository does not claim that every 2h+ file will process on the Netlify function path.

## AI and trends
Gemini is wired for video understanding and content drafting. OpenAI credentials are not yet consumed in this first integrated release. Trend Intelligence intentionally shows no fabricated feeds; connect licensed/official platform and news APIs before showing live trend data.
