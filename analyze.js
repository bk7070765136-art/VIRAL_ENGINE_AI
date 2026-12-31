const {createClient}=require("@supabase/supabase-js");
exports.handler=async(event)=>{
 if(event.httpMethod!=="POST")return out(405,{error:"Method not allowed"});
 try{
  const token=(event.headers.authorization||"").replace(/^Bearer\s+/i,"");if(!token)return out(401,{error:"Sign in required"});
  const body=JSON.parse(event.body||"{}");if(!body.videoId||!body.storagePath)return out(400,{error:"Missing video reference"});
  const sb=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
  const {data:{user},error:ue}=await sb.auth.getUser(token);if(ue||!user)return out(401,{error:"Invalid session"});
  const {data:video,error:ve}=await sb.from("video_projects").select("*").eq("id",body.videoId).eq("user_id",user.id).single();if(ve||!video||video.storage_path!==body.storagePath)return out(404,{error:"Video not found"});
  if(!process.env.GEMINI_API_KEY)return out(503,{error:"Gemini API is not configured. Add GEMINI_API_KEY to Netlify environment variables."});
  const {data:blob,error:dl}=await sb.storage.from("viral-videos").download(video.storage_path);if(dl)throw dl;
  const bytes=Buffer.from(await blob.arrayBuffer());const mime=blob.type||"video/mp4";
  const init=await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${process.env.GEMINI_API_KEY}`,{method:"POST",headers:{"X-Goog-Upload-Protocol":"resumable","X-Goog-Upload-Command":"start","X-Goog-Upload-Header-Content-Length":String(bytes.length),"X-Goog-Upload-Header-Content-Type":mime,"Content-Type":"application/json"},body:JSON.stringify({file:{display_name:video.original_filename}})});
  if(!init.ok)throw Error("Gemini upload initialization failed: "+await init.text());const uploadUrl=init.headers.get("x-goog-upload-url");if(!uploadUrl)throw Error("Gemini did not return an upload URL");
  const sent=await fetch(uploadUrl,{method:"POST",headers:{"Content-Length":String(bytes.length),"X-Goog-Upload-Offset":"0","X-Goog-Upload-Command":"upload, finalize","Content-Type":mime},body:bytes});if(!sent.ok)throw Error("Gemini video upload failed: "+await sent.text());const uploaded=await sent.json();
  let state=uploaded.file;for(let i=0;i<30&&state?.state==="PROCESSING";i++){await new Promise(r=>setTimeout(r,2000));const check=await fetch(`https://generativelanguage.googleapis.com/v1beta/${state.name}?key=${process.env.GEMINI_API_KEY}`);if(!check.ok)throw Error("Could not check Gemini processing status");state=await check.json();}
  if(state?.state!=="ACTIVE")throw Error("Gemini could not finish processing this video. Try a shorter or supported format.");
  const prompt=`Analyze this video carefully. Requested content language: ${body.language||"Hinglish"}. Return valid JSON only with keys: summary, category, detected_language, transcript_or_dialogue, hook, key_moments (array), audience, tone, improvement_suggestions (array), youtube (object with title, description, hashtags array, tags array, thumbnail_text, pinned_comment), facebook (object with caption, description, hashtags array), instagram (object with caption, hashtags array). Platform selection: ${body.platform||"all"}. Be accurate; do not invent scenes or claim trends without evidence.`;
  const gen=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{parts:[{file_data:{mime_type:state.mimeType||mime,file_uri:state.uri}},{text:prompt}]}],generationConfig:{responseMimeType:"application/json"}})});
  if(!gen.ok)throw Error("Gemini analysis error: "+await gen.text());const payload=await gen.json();const raw=payload.candidates?.[0]?.content?.parts?.map(p=>p.text||"").join("");if(!raw)throw Error("AI returned no analysis");let analysis;try{analysis=JSON.parse(raw)}catch{analysis={raw}};
  await sb.from("video_projects").update({analysis,status:"completed",category:analysis.category||null,language:analysis.detected_language||null,transcript:analysis.transcript_or_dialogue||null,updated_at:new Date().toISOString()}).eq("id",video.id);
  for(const p of ["youtube","facebook","instagram"]){if(analysis[p]&&(body.platform==="all"||body.platform===p)){const a=analysis[p];await sb.from("generated_content").insert({user_id:user.id,video_id:video.id,platform:p,title:a.title||null,caption:a.caption||null,description:a.description||null,hashtags:a.hashtags||[],keywords:a.tags||[],thumbnail_text:a.thumbnail_text||null,pinned_comment:a.pinned_comment||null});}}
  return out(200,{analysis});
 }catch(e){return out(500,{error:e.message||"Internal server error"});}
};
function out(statusCode,obj){return{statusCode,headers:{"Content-Type":"application/json","Cache-Control":"no-store"},body:JSON.stringify(obj)}}
