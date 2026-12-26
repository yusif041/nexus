const $=s=>document.querySelector(s);
const names={openai:"ChatGPT",gemini:"Gemini",claude:"Claude",grok:"Grok"};
async function refreshStatus(){try{const r=await fetch("/api/status");const d=await r.json();for(const [k,v] of Object.entries(d.providers||{})){const el=$("#state-"+k),dot=$("#dot-"+k);if(el)el.textContent=v.configured?"Connected":"Not configured";if(dot)dot.classList.toggle("on",!!v.configured)}}catch(e){for(const k of Object.keys(names))$("#state-"+k).textContent="Backend offline"}}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function setStep(label,done=false){const el=document.createElement("span");el.className="step"+(done?" done":"");el.textContent=(done?"✓ ":"◌ ")+label;$("#steps").append(el)}
function card(title,status,body){const el=document.createElement("article");el.className="agent-card";el.innerHTML=`<h3>${esc(title)}</h3><span class="tag">${esc(status)}</span><p>${esc(body||"Waiting for result…")}</p>`;$("#agentResults").append(el)}
$("#runBtn").addEventListener("click",async()=>{
 const prompt=$("#prompt").value.trim();if(!prompt){$("#prompt").focus();return}
 const btn=$("#runBtn");btn.disabled=true;btn.textContent="Working…";
 $("#results").hidden=false;$("#steps").innerHTML="";$("#agentResults").innerHTML="";$("#finalResult").hidden=true;$("#runStatus").textContent="Planning task";
 setStep("Plan");setStep("Specialist agents");setStep("Synthesis");
 try{
  const r=await fetch("/api/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({prompt})});
  const data=await r.json();if(!r.ok)throw new Error(data.error||"Request failed");
  $("#steps").innerHTML="";setStep("Plan",true);setStep("Specialist agents",true);setStep("Synthesis",!!data.final);
  for(const a of data.agents||[])card(names[a.provider]||a.provider,a.status,a.result||a.error||"No result");
  $("#runStatus").textContent=data.final?"Completed":"Partially completed";
  if(data.final){$("#finalText").textContent=data.final;$("#finalResult").hidden=false}
  if(data.note){const n=document.createElement("p");n.className="notice";n.textContent=data.note;$("#finalResult").after(n)}
 }catch(e){$("#runStatus").textContent="Could not complete";card("Orchestrator","Error",e.message)}
 finally{btn.disabled=false;btn.innerHTML='Run task <span>↗</span>';refreshStatus()}
});
$("#newTask").onclick=()=>{$("#prompt").value="";$("#prompt").focus();window.scrollTo({top:0,behavior:"smooth"})};
refreshStatus();