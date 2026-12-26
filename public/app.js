(() => {
  "use strict";
  const $ = (selector) => document.querySelector(selector);
  const providers = ["openai", "gemini", "claude", "grok"];

  function escapeText(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  async function readJson(response) {
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { throw new Error(`Server returned non-JSON response (HTTP ${response.status}). Check Pages Functions deployment.`); }
    if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status})`);
    return data;
  }

  async function refreshStatus() {
    try {
      const response = await fetch("/api/status", { cache: "no-store" });
      const data = await readJson(response);
      for (const provider of providers) {
        const configured = Boolean(data.providers?.[provider]?.configured);
        const label = $(`#state-${provider}`);
        const dot = $(`#dot-${provider}`);
        if (label) label.textContent = configured ? "Configured" : "Add API key";
        if (dot) dot.classList.toggle("online", configured);
      }
    } catch (error) {
      for (const provider of providers) {
        const label = $(`#state-${provider}`);
        if (label) label.textContent = "Backend offline";
      }
      console.error("NEXUS status check:", error);
    }
  }

  function addStep(label, done = false) {
    const element = document.createElement("span");
    element.className = `step${done ? " done" : ""}`;
    element.textContent = `${done ? "✓" : "◌"} ${label}`;
    $("#steps").append(element);
  }

  function addAgentCard(provider, status, result) {
    const names = { openai: "ChatGPT", gemini: "Gemini", claude: "Claude", grok: "Grok" };
    const article = document.createElement("article");
    article.className = `agent-card${status === "failed" ? " error-card" : ""}`;
    const title = document.createElement("h3");
    title.textContent = names[provider] || provider || "Agent";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = status || "unknown";
    const paragraph = document.createElement("p");
    paragraph.textContent = result || "No response was returned.";
    article.append(title, tag, paragraph);
    $("#agentResults").append(article);
  }

  async function runTask() {
    const prompt = $("#prompt").value.trim();
    if (!prompt) {
      $("#prompt").focus();
      $("#runStatus").textContent = "Enter a task first";
      $("#results").hidden = false;
      return;
    }
    const button = $("#runBtn");
    button.disabled = true;
    button.textContent = "Working…";
    $("#results").hidden = false;
    $("#steps").replaceChildren();
    $("#agentResults").replaceChildren();
    $("#finalResult").hidden = true;
    $("#runStatus").textContent = "ChatGPT is planning";
    addStep("Plan");
    addStep("Specialist agents");
    addStep("Final review");

    try {
      const response = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt })
      });
      const data = await readJson(response);
      $("#steps").replaceChildren();
      addStep("Plan", true);
      addStep("Specialist agents", true);
      addStep("Final review", Boolean(data.final));
      if (Array.isArray(data.agents)) {
        for (const agent of data.agents) addAgentCard(agent.provider, agent.status, agent.result || agent.error);
      }
      if (data.final) {
        $("#finalText").textContent = data.final;
        $("#finalResult").hidden = false;
      }
      $("#runStatus").textContent = data.final ? "Completed" : "Partially completed";
      if (data.note) {
        const note = document.createElement("p");
        note.className = "privacy-note";
        note.textContent = data.note;
        $("#finalResult").after(note);
      }
    } catch (error) {
      $("#runStatus").textContent = "Task failed";
      addAgentCard("orchestrator", "failed", error.message);
      console.error("NEXUS task error:", error);
    } finally {
      button.disabled = false;
      button.innerHTML = 'Run task <span aria-hidden="true">↗</span>';
      refreshStatus();
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("#runBtn").addEventListener("click", runTask);
    $("#prompt").addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") runTask();
    });
    $("#newTask").addEventListener("click", () => {
      $("#prompt").value = "";
      $("#prompt").focus();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    refreshStatus();
  });
})();