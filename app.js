const $=s=>document.querySelector(s);let selected=null;
const drop=$("#dropzone"),input=$("#video"),btn=$("#analyze");
$("#browse").onclick=()=>input.click();
drop.addEventListener("click",e=>{if(e.target.id!=="browse")input.click()});
["dragenter","dragover"].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.style.borderColor="#9b91ff"}));
["dragleave","drop"].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.style.borderColor="#455274"}));
drop.addEventListener("drop",e=>setFile(e.dataTransfer.files[0]));
input.onchange=()=>setFile(input.files[0]);
function setFile(f){if(!f)return;if(!f.type.startsWith("video/"))return say("Please choose a valid video file.");selected=f;$("#file-info").textContent=`Selected: ${f.name} · ${(f.size/1024/1024).toFixed(1)} MB`;btn.disabled=false;}
function say(t){$("#status").textContent=t}
function esc(s){return String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
btn.onclick=async()=>{if(!selected)return;btn.disabled=true;$("#results").innerHTML="";try{
 const cfg=await fetch("/.netlify/functions/config").then(r=>r.json());if(!cfg.supabaseUrl||!cfg.supabaseAnonKey)throw Error("Backend is not configured. Add Supabase environment variables in Netlify.");
 const {createClient}=supabase;const sb=createClient(cfg.supabaseUrl,cfg.supabaseAnonKey);let {data:{session},error:ae}=await sb.auth.getSession();if(ae)throw ae;
 if(!session){const email=prompt("Enter your email for a private sign-in link:");if(!email)throw Error("Sign-in cancelled.");let {error}=await sb.auth.signInWithOtp({email,options:{emailRedirectTo:location.origin}});if(error)throw error;say("Magic sign-in link sent. Open your email, sign in, then click Analyze again.");return;}
 say("Uploading video securely to your private storage…");const path=`${session.user.id}/${crypto.randomUUID()}-${selected.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;
 const {error:up}=await sb.storage.from("viral-videos").upload(path,selected,{upsert:false,contentType:selected.type});if(up)throw up;
 const {data:row,error:dbErr}=await sb.from("video_projects").insert({user_id:session.user.id,original_filename:selected.name,storage_path:path,file_size:selected.size,status:"queued"}).select().single();if(dbErr)throw dbErr;
 say("Video uploaded. AI analysis is starting…");const response=await fetch("/.netlify/functions/analyze",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.access_token}`},body:JSON.stringify({videoId:row.id,storagePath:path,language:$("#language").value,platform:$("#platform").value})});const data=await response.json();if(!response.ok)throw Error(data.error||"Analysis failed");
 say("Analysis complete.");$("#results").innerHTML=`<div class="result-card"><h3>AI analysis</h3><pre>${esc(JSON.stringify(data.analysis,null,2))}</pre></div>`;await loadProjects(sb,session.user.id);
 }catch(e){say(e.message||"Something went wrong.");}finally{btn.disabled=!selected;}};
async function loadProjects(sb,uid){const {data,error}=await sb.from("video_projects").select("id,original_filename,status,created_at").eq("user_id",uid).order("created_at",{ascending:false}).limit(10);if(error)return;$("#project-list").innerHTML=data.length?data.map(x=>`<div class="result-card">${esc(x.original_filename)} <span style="float:right">${esc(x.status)}</span></div>`).join(""):"No projects yet."}
