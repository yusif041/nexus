const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store" }
});
const PROVIDERS = ["openai","gemini","claude","grok"];
export default {
 async fetch(request, env) {
  const url = new URL(request.url);
  if (request.method==="OPTIONS") return new Response(null,{headers:cors()});
  if (url.pathname==="/api/status" && request.method==="GET") {
   const out={}; for (const p of PROVIDERS) out[p]={configured:!!env[keyName(p)]};
   return withCors(json({providers:out}));
  }
  if (url.pathname==="/api/run" && request.method==="POST") {
   try {
    const body=await request.json(); const prompt=String(body.prompt||"").trim();
    if (!prompt || prompt.length>12000) return withCors(json({error:"Prompt must be between 1 and 12,000 characters."},400));
    if (!env.OPENAI_API_KEY) return withCors(json({error:"ChatGPT manager is not configured. Add OPENAI_API_KEY as a Cloudflare Worker secret first."},503));
    const plan=await makePlan(prompt,env);
    const tasks=(plan.tasks||[]).filter(t=>PROVIDERS.includes(t.provider)&&t.provider!=="openai").slice(0,3);
    const agents=await Promise.all(tasks.map(async t=>{
      if(!env[keyName(t.provider)]) return {provider:t.provider,status:"not configured",error:`${t.provider} API key is not configured. No request was sent.`};
      try{return {provider:t.provider,status:"completed",result:await callProvider(t.provider,env[keyName(t.provider)],t.model,prompt,t.task)}}
      catch(e){return {provider:t.provider,status:"failed",error:safeError(e)}}
    }));
    const final=await synthesize(prompt,agents,env);
    const missing=PROVIDERS.filter(p=>!env[keyName(p)]);
    return withCors(json({plan:plan.tasks,agents,final,note:missing.length?`Not configured: ${missing.join(", ")}. Add keys in Worker secrets to enable them.`:"All configured providers were attempted."}));
   } catch(e) { return withCors(json({error:safeError(e)},500)); }
  }
  if (url.pathname.startsWith("/api/")) return withCors(json({error:"Not found"},404));
  return env.ASSETS.fetch(request);
 }
};
function keyName(p){return ({openai:"OPENAI_API_KEY",gemini:"GEMINI_API_KEY",claude:"ANTHROPIC_API_KEY",grok:"XAI_API_KEY"})[p]}
function cors(){return {"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"Content-Type"}}
function withCors(r){const h=new Headers(r.headers);for(const [k,v] of Object.entries(cors()))h.set(k,v);return new Response(r.body,{status:r.status,headers:h})}
async function makePlan(prompt,env){
 const system=`You are the manager of a multi-agent AI team. Break the user's goal into at most three independent, useful specialist tasks. Assign only Gemini, Claude, or Grok. Return ONLY valid JSON: {"tasks":[{"provider":"gemini","task":"specific instruction","model":"optional model id"}]}. Use different specialists where useful. Do not assign unavailable providers; you do not know availability, so choose the best three. Keep tasks focused and give each enough context.`;
 const res=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{authorization:`Bearer ${env.OPENAI_API_KEY}`,"content-type":"application/json"},body:JSON.stringify({model:env.OPENAI_MODEL||"gpt-4.1-mini",instructions:system,input:prompt})});
 const data=await res.json();if(!res.ok)throw new Error(data.error?.message||"OpenAI planning request failed");
 const raw=data.output_text||extractOutput(data);const parsed=JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0]||raw);
 if(!Array.isArray(parsed.tasks))throw new Error("Manager returned an invalid task plan");
 return parsed;
}
function extractOutput(d){return (d.output||[]).flatMap(x=>x.content||[]).filter(x=>x.type==="output_text").map(x=>x.text).join("\n")}
async function callProvider(p,key,model,original,task){
 const user=`Original user goal:\n${original}\n\nYour assigned task:\n${task}\n\nReturn a useful, specific result. State assumptions and uncertainties.`;
 let url,headers,body;
 if(p==="gemini"){
  const m=model||"gemini-2.5-flash";url=`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(key)}`;
  headers={"content-type":"application/json"};body={systemInstruction:{parts:[{text:"You are a specialist agent in a coordinated AI team. Be accurate and concise."}]},contents:[{parts:[{text:user}]}]};
 } else if(p==="claude"){
  url="https://api.anthropic.com/v1/messages";headers={"content-type":"application/json","x-api-key":key,"anthropic-version":"2023-06-01"};
  body={model:model||"claude-3-5-haiku-latest",max_tokens:1800,system:"You are a specialist agent in a coordinated AI team. Be accurate and concise.",messages:[{role:"user",content:user}]};
 } else {
  url="https://api.x.ai/v1/chat/completions";headers={"content-type":"application/json",authorization:`Bearer ${key}`};
  body={model:model||"grok-3-mini",messages:[{role:"system",content:"You are a specialist agent in a coordinated AI team. Be accurate and concise."},{role:"user",content:user}]};
 }
 const res=await fetch(url,{method:"POST",headers,body:JSON.stringify(body)});const d=await res.json();
 if(!res.ok)throw new Error(d.error?.message||d.message||`Provider returned HTTP ${res.status}`);
 if(p==="gemini")return d.candidates?.[0]?.content?.parts?.map(x=>x.text||"").join("\n")||"No text returned";
 if(p==="claude")return d.content?.map(x=>x.text||"").join("\n")||"No text returned";
 return d.choices?.[0]?.message?.content||"No text returned";
}
async function synthesize(prompt,agents,env){
 const context=agents.map(a=>`### ${a.provider} (${a.status})\n${a.result||a.error||"No response"}`).join("\n\n");
 const input=`User's original request:\n${prompt}\n\nSpecialist reports:\n${context}\n\nCreate one coherent, useful final deliverable. Do not pretend missing or failed agents contributed. Identify important gaps or assumptions.`;
 const res=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{authorization:`Bearer ${env.OPENAI_API_KEY}`,"content-type":"application/json"},body:JSON.stringify({model:env.OPENAI_MODEL||"gpt-4.1-mini",instructions:"You are the lead orchestrator. Review specialist reports critically, resolve contradictions where possible, and deliver the best final answer. Never claim to have performed actions that were not performed.",input})});
 const d=await res.json();if(!res.ok)throw new Error(d.error?.message||"Final synthesis failed");return d.output_text||extractOutput(d)||"No final text returned.";
}
function safeError(e){return String(e?.message||e).slice(0,700)}
