(function () {
  "use strict";

  const state = {
    conversations: [],
    currentConversationId: null,
    messages: [],
    settings: null,
    generating: false,
    statusPollTimer: null,
  };

  // ------------------------------------------------------------------ dom

  const el = {
    conversationList: document.getElementById("conversation-list"),
    newChatBtn: document.getElementById("new-chat-btn"),
    searchInput: document.getElementById("search-input"),
    conversationTitle: document.getElementById("conversation-title"),
    modelBadge: document.getElementById("model-badge"),
    statusPill: document.getElementById("status-pill"),
    statusDot: document.getElementById("status-dot"),
    statusText: document.getElementById("status-text"),
    banner: document.getElementById("banner"),
    messagesContainer: document.getElementById("messages-container"),
    emptyState: document.getElementById("empty-state"),
    messages: document.getElementById("messages"),
    messageInput: document.getElementById("message-input"),
    sendBtn: document.getElementById("send-btn"),
    stopBtn: document.getElementById("stop-btn"),
    memoryNavBtn: document.getElementById("memory-nav-btn"),
    settingsNavBtn: document.getElementById("settings-nav-btn"),
    memoryModal: document.getElementById("memory-modal"),
    memoryInput: document.getElementById("memory-input"),
    memoryAddBtn: document.getElementById("memory-add-btn"),
    memoryList: document.getElementById("memory-list"),
    memoryClearBtn: document.getElementById("memory-clear-btn"),
    settingsModal: document.getElementById("settings-modal"),
    settingsModel: document.getElementById("settings-model"),
    settingsBaseUrl: document.getElementById("settings-base-url"),
    settingsNumCtx: document.getElementById("settings-num-ctx"),
    settingsTemperature: document.getElementById("settings-temperature"),
    temperatureValue: document.getElementById("temperature-value"),
    settingsKeepAlive: document.getElementById("settings-keep-alive"),
    settingsSaveBtn: document.getElementById("settings-save-btn"),
  };

  // ------------------------------------------------------------------- api

  async function apiRequest(path, options) {
    let resp;
    try {
      resp = await fetch(path, options);
    } catch (e) {
      throw new Error("Cannot reach the local server. Is it running?");
    }
    if (!resp.ok) {
      let detail = "Request failed (" + resp.status + ").";
      try {
        const data = await resp.json();
        if (data && data.detail) detail = data.detail;
      } catch (e) {
        /* ignore */
      }
      throw new Error(detail);
    }
    return resp;
  }

  async function apiGet(path) {
    const resp = await apiRequest(path);
    return resp.json();
  }

  async function apiPost(path, body) {
    const resp = await apiRequest(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return resp.json();
  }

  async function apiPatch(path, body) {
    const resp = await apiRequest(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return resp.json();
  }

  async function apiDelete(path) {
    const resp = await apiRequest(path, { method: "DELETE" });
    return resp.json();
  }

  // ---------------------------------------------------------------- banner

  let bannerTimeout = null;
  let bannerSource = null;

  function showBanner(message, opts) {
    opts = opts || {};
    bannerSource = opts.source || "error";
    el.banner.textContent = message;
    el.banner.classList.remove("hidden");
    if (bannerTimeout) clearTimeout(bannerTimeout);
    if (opts.autoHide !== false) {
      bannerTimeout = setTimeout(hideBanner, opts.duration || 6000);
    }
  }

  function hideBanner() {
    el.banner.classList.add("hidden");
    bannerSource = null;
  }

  // Only clears a banner that the status poller itself put up - a chat/
  // generation error banner should not be dismissed just because the next
  // 15s health check happens to succeed.
  function hideStatusBanner() {
    if (bannerSource === "status") hideBanner();
  }

  // --------------------------------------------------------------- status

  function setStatusUI(dotClass, text) {
    el.statusDot.className = "status-dot " + dotClass;
    el.statusText.textContent = text;
  }

  async function refreshStatus() {
    if (state.generating) {
      setStatusUI("generating", "Generating");
      return;
    }
    setStatusUI("loading", "Checking...");
    try {
      const status = await apiGet("/api/model/status");
      if (!status.ollama_online) {
        setStatusUI("offline", "Ollama offline");
        showBanner(status.error || "Ollama is offline. Start Ollama and try again.", {
          autoHide: false,
          source: "status",
        });
      } else if (!status.model_installed) {
        setStatusUI("offline", "Model missing");
        showBanner(
          status.model + " is not installed. Run: ollama pull " + status.model,
          { autoHide: false, source: "status" }
        );
      } else {
        setStatusUI("online", "Online");
        hideStatusBanner();
      }
    } catch (e) {
      setStatusUI("offline", "Unreachable");
      showBanner(e.message, { autoHide: false, source: "status" });
    }
  }

  // ---------------------------------------------------------- conversations

  async function loadConversations(search) {
    try {
      const query = search ? "?search=" + encodeURIComponent(search) : "";
      state.conversations = await apiGet("/api/conversations" + query);
      renderConversationList();
    } catch (e) {
      showBanner(e.message);
    }
  }

  function renderConversationList() {
    el.conversationList.innerHTML = "";
    if (state.conversations.length === 0) {
      const empty = document.createElement("div");
      empty.className = "conversation-empty";
      empty.textContent = "No conversations yet";
      el.conversationList.appendChild(empty);
      return;
    }
    state.conversations.forEach(function (conv) {
      el.conversationList.appendChild(buildConversationItem(conv));
    });
  }

  function buildConversationItem(conv) {
    const item = document.createElement("div");
    item.className = "conversation-item" + (conv.id === state.currentConversationId ? " active" : "");
    item.dataset.id = conv.id;

    const title = document.createElement("span");
    title.className = "conv-title";
    title.textContent = conv.title;
    item.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "conv-actions";

    const renameBtn = document.createElement("button");
    renameBtn.className = "conv-action-btn";
    renameBtn.textContent = "Rename";
    renameBtn.title = "Rename conversation";
    renameBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      startRename(item, conv);
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "conv-action-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.title = "Delete conversation";
    deleteBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      handleDeleteConversation(conv);
    });

    actions.appendChild(renameBtn);
    actions.appendChild(deleteBtn);
    item.appendChild(actions);

    item.addEventListener("click", function () {
      selectConversation(conv.id);
    });

    return item;
  }

  function startRename(item, conv) {
    const titleEl = item.querySelector(".conv-title");
    const input = document.createElement("input");
    input.className = "conv-title-input";
    input.value = conv.title;
    item.replaceChild(input, titleEl);
    input.focus();
    input.select();

    let done = false;
    function commit() {
      if (done) return;
      done = true;
      const newTitle = input.value.trim();
      if (newTitle && newTitle !== conv.title) {
        renameConversation(conv.id, newTitle);
      } else {
        renderConversationList();
      }
    }

    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        commit();
      } else if (ev.key === "Escape") {
        done = true;
        renderConversationList();
      }
    });
    input.addEventListener("blur", commit);
  }

  async function renameConversation(id, title) {
    try {
      await apiPatch("/api/conversations/" + id, { title: title });
      if (id === state.currentConversationId) {
        el.conversationTitle.textContent = title;
      }
      await loadConversations(el.searchInput.value.trim());
    } catch (e) {
      showBanner(e.message);
    }
  }

  function handleDeleteConversation(conv) {
    const confirmed = window.confirm('Delete "' + conv.title + '"? This cannot be undone.');
    if (!confirmed) return;
    deleteConversation(conv.id);
  }

  async function deleteConversation(id) {
    try {
      await apiDelete("/api/conversations/" + id);
      if (id === state.currentConversationId) {
        showEmptyChat();
      }
      await loadConversations(el.searchInput.value.trim());
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function selectConversation(id) {
    if (state.generating) return;
    try {
      const conv = await apiGet("/api/conversations/" + id);
      state.currentConversationId = id;
      state.messages = await apiGet("/api/conversations/" + id + "/messages");
      el.conversationTitle.textContent = conv.title;
      renderConversationList();
      renderAllMessages();
      setEmptyState(state.messages.length === 0);
    } catch (e) {
      showBanner(e.message);
    }
  }

  function showEmptyChat() {
    state.currentConversationId = null;
    state.messages = [];
    el.conversationTitle.textContent = "Local Mistral";
    renderConversationList();
    renderAllMessages();
    setEmptyState(true);
  }

  function setEmptyState(isEmpty) {
    el.emptyState.classList.toggle("hidden", !isEmpty);
    el.messages.classList.toggle("hidden", isEmpty);
  }

  // -------------------------------------------------------------- messages

  function formatStats(stats) {
    if (!stats) return "";
    const parts = [];
    if (stats.eval_tokens) parts.push(stats.eval_tokens + " tokens");
    let tps = stats.tokens_per_sec;
    if (!tps && stats.eval_tokens && stats.eval_duration_ns) {
      tps = stats.eval_tokens / (stats.eval_duration_ns / 1e9);
    }
    if (tps) parts.push(tps.toFixed(1) + " tok/s");
    if (stats.prompt_tokens) parts.push(stats.prompt_tokens + " prompt tokens");
    return parts.join(" · ");
  }

  function renderAllMessages() {
    el.messages.innerHTML = "";
    state.messages.forEach(function (msg, idx) {
      const isLastAssistant =
        msg.role === "assistant" &&
        idx === state.messages.length - 1;
      el.messages.appendChild(buildMessageNode(msg, isLastAssistant));
    });
    scrollToBottom();
  }

  function buildMessageNode(msg, isLastAssistant) {
    const wrap = document.createElement("div");
    wrap.className = "message " + msg.role;
    wrap.dataset.id = msg.id || "";

    const roleLabel = document.createElement("div");
    roleLabel.className = "message-role";
    roleLabel.textContent = msg.role === "user" ? "You" : "Assistant";
    wrap.appendChild(roleLabel);

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    if (msg.role === "assistant") {
      bubble.classList.add("md");
      bubble.innerHTML = renderMarkdown(msg.content);
    } else {
      bubble.textContent = msg.content;
    }
    wrap.appendChild(bubble);

    if (msg.role === "assistant" && (msg.eval_tokens || msg.prompt_tokens)) {
      const meta = document.createElement("div");
      meta.className = "message-meta";
      meta.textContent = formatStats(msg);
      wrap.appendChild(meta);
    }

    const actions = document.createElement("div");
    actions.className = "message-actions";

    if (msg.role === "user" && msg.id) {
      const editBtn = document.createElement("button");
      editBtn.className = "msg-action-btn";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", function () {
        startEditMessage(wrap, msg);
      });
      actions.appendChild(editBtn);
    }

    if (msg.role === "assistant" && msg.id) {
      const copyBtn = document.createElement("button");
      copyBtn.className = "msg-action-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", function () {
        copyText(msg.content, copyBtn);
      });
      actions.appendChild(copyBtn);

      if (isLastAssistant) {
        const regenBtn = document.createElement("button");
        regenBtn.className = "msg-action-btn";
        regenBtn.textContent = "Regenerate";
        regenBtn.addEventListener("click", function () {
          regenerateLast();
        });
        actions.appendChild(regenBtn);
      }
    }

    if (actions.children.length) wrap.appendChild(actions);

    return wrap;
  }

  function copyText(text, btn) {
    navigator.clipboard
      .writeText(text)
      .then(function () {
        const original = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(function () {
          btn.textContent = original;
        }, 1500);
      })
      .catch(function () {
        showBanner("Could not copy to clipboard.");
      });
  }

  function startEditMessage(wrap, msg) {
    const bubble = wrap.querySelector(".message-bubble");
    const actions = wrap.querySelector(".message-actions");
    const textarea = document.createElement("textarea");
    textarea.className = "message-edit-textarea";
    textarea.value = msg.content;
    bubble.replaceWith(textarea);
    if (actions) actions.classList.add("hidden");
    textarea.focus();

    const controls = document.createElement("div");
    controls.className = "message-actions";
    const saveBtn = document.createElement("button");
    saveBtn.className = "msg-action-btn";
    saveBtn.textContent = "Save & Resend";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "msg-action-btn";
    cancelBtn.textContent = "Cancel";
    controls.appendChild(saveBtn);
    controls.appendChild(cancelBtn);
    wrap.appendChild(controls);

    cancelBtn.addEventListener("click", function () {
      renderAllMessages();
    });

    saveBtn.addEventListener("click", function () {
      const newContent = textarea.value.trim();
      if (!newContent) return;
      submitEditedMessage(msg.id, newContent);
    });
  }

  async function submitEditedMessage(messageId, newContent) {
    if (state.generating) return;
    try {
      await apiPatch("/api/messages/" + messageId, { content: newContent });
      state.messages = await apiGet(
        "/api/conversations/" + state.currentConversationId + "/messages"
      );
      renderAllMessages();
      await runGeneration("/api/chat/regenerate", { conversation_id: state.currentConversationId });
    } catch (e) {
      showBanner(e.message);
    }
  }

  function scrollToBottom() {
    el.messagesContainer.scrollTop = el.messagesContainer.scrollHeight;
  }

  // ------------------------------------------------------------ generation

  function setGeneratingUI(isGenerating) {
    state.generating = isGenerating;
    el.sendBtn.classList.toggle("hidden", isGenerating);
    el.stopBtn.classList.toggle("hidden", !isGenerating);
    el.messageInput.disabled = isGenerating;
    if (isGenerating) {
      setStatusUI("generating", "Generating");
    } else {
      refreshStatus();
    }
  }

  async function sendMessage() {
    if (state.generating) return;
    const content = el.messageInput.value.trim();
    if (!content) return;

    el.messageInput.value = "";
    autoResizeInput();

    const optimisticUserMsg = { role: "user", content: content, id: null };
    state.messages.push(optimisticUserMsg);
    setEmptyState(false);
    renderAllMessages();

    await runGeneration("/api/chat", {
      conversation_id: state.currentConversationId,
      content: content,
    });
  }

  async function regenerateLast() {
    if (state.generating || !state.currentConversationId) return;
    if (state.messages.length && state.messages[state.messages.length - 1].role === "assistant") {
      state.messages.pop();
      renderAllMessages();
    }
    await runGeneration("/api/chat/regenerate", { conversation_id: state.currentConversationId });
  }

  async function runGeneration(path, body) {
    setGeneratingUI(true);

    let response;
    try {
      response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (e) {
      setGeneratingUI(false);
      showBanner("Cannot reach the local server. Is it running?");
      return;
    }

    if (!response.ok) {
      setGeneratingUI(false);
      let detail = "Request failed (" + response.status + ").";
      try {
        const data = await response.json();
        if (data && data.detail) detail = data.detail;
      } catch (e) {
        /* ignore */
      }
      showBanner(detail);
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    let assistantMsg = { role: "assistant", id: null, content: "" };
    let assistantWrap = null;
    let assistantBubble = null;
    let placed = false;

    function ensurePlaced() {
      if (placed) return;
      state.messages.push(assistantMsg);
      renderAllMessages();
      assistantWrap = el.messages.lastElementChild;
      assistantBubble = assistantWrap.querySelector(".message-bubble");
      assistantBubble.classList.add("cursor-blink");
      placed = true;
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.trim()) continue;
          let event;
          try {
            event = JSON.parse(line);
          } catch (e) {
            continue;
          }
          await handleEvent(event);
        }
      }
    } catch (e) {
      showBanner("Connection to the server was interrupted.");
    }

    async function handleEvent(event) {
      if (event.type === "start") {
        if (event.conversation_id && !state.currentConversationId) {
          state.currentConversationId = event.conversation_id;
        }
        if (event.title) {
          el.conversationTitle.textContent = event.title;
        }
        loadConversations(el.searchInput.value.trim());
      } else if (event.type === "chunk") {
        ensurePlaced();
        assistantMsg.content += event.content;
        assistantBubble.innerHTML = renderMarkdown(assistantMsg.content);
        scrollToBottom();
      } else if (event.type === "done") {
        ensurePlaced();
        assistantMsg.id = event.message_id;
        Object.assign(assistantMsg, event.stats || {});
        await finalizeStream();
      } else if (event.type === "cancelled") {
        ensurePlaced();
        assistantMsg.id = event.message_id;
        await finalizeStream();
      } else if (event.type === "error") {
        if (event.message_id) {
          ensurePlaced();
          assistantMsg.id = event.message_id;
        }
        showBanner(event.message, { autoHide: false });
        await finalizeStream();
      }
    }

    async function finalizeStream() {
      if (state.currentConversationId) {
        try {
          state.messages = await apiGet(
            "/api/conversations/" + state.currentConversationId + "/messages"
          );
        } catch (e) {
          /* keep client-side state as a fallback */
        }
      }
      renderAllMessages();
      loadConversations(el.searchInput.value.trim());
    }

    setGeneratingUI(false);
  }

  async function stopGeneration() {
    try {
      await apiPost("/api/chat/stop", {});
    } catch (e) {
      /* the stream loop will still resolve on its own */
    }
  }

  // ---------------------------------------------------------------- input

  function autoResizeInput() {
    el.messageInput.style.height = "auto";
    el.messageInput.style.height = Math.min(el.messageInput.scrollHeight, 200) + "px";
  }

  // --------------------------------------------------------------- memory

  async function loadMemories() {
    try {
      const memories = await apiGet("/api/memories");
      renderMemories(memories);
    } catch (e) {
      showBanner(e.message);
    }
  }

  function renderMemories(memories) {
    el.memoryList.innerHTML = "";
    if (memories.length === 0) {
      const empty = document.createElement("div");
      empty.className = "memory-empty";
      empty.textContent = "No memories saved yet.";
      el.memoryList.appendChild(empty);
      return;
    }
    memories.forEach(function (mem) {
      el.memoryList.appendChild(buildMemoryItem(mem));
    });
  }

  function buildMemoryItem(mem) {
    const item = document.createElement("div");
    item.className = "memory-item" + (mem.enabled ? "" : " disabled");

    const toggle = document.createElement("button");
    toggle.className = "toggle" + (mem.enabled ? " on" : "");
    toggle.title = mem.enabled ? "Disable" : "Enable";
    toggle.addEventListener("click", function () {
      toggleMemory(mem.id, !mem.enabled);
    });
    item.appendChild(toggle);

    const content = document.createElement("div");
    content.className = "memory-content";
    content.textContent = mem.content;
    item.appendChild(content);

    const actions = document.createElement("div");
    actions.className = "memory-item-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "conv-action-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", function () {
      const updated = window.prompt("Edit memory:", mem.content);
      if (updated !== null && updated.trim()) {
        updateMemoryContent(mem.id, updated.trim());
      }
    });
    actions.appendChild(editBtn);

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "conv-action-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", function () {
      if (window.confirm("Delete this memory?")) {
        deleteMemory(mem.id);
      }
    });
    actions.appendChild(deleteBtn);

    item.appendChild(actions);
    return item;
  }

  async function addMemory() {
    const content = el.memoryInput.value.trim();
    if (!content) return;
    try {
      await apiPost("/api/memories", { content: content, enabled: true });
      el.memoryInput.value = "";
      await loadMemories();
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function toggleMemory(id, enabled) {
    try {
      await apiPatch("/api/memories/" + id, { enabled: enabled });
      await loadMemories();
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function updateMemoryContent(id, content) {
    try {
      await apiPatch("/api/memories/" + id, { content: content });
      await loadMemories();
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function deleteMemory(id) {
    try {
      await apiDelete("/api/memories/" + id);
      await loadMemories();
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function clearAllMemories() {
    if (!window.confirm("Delete ALL saved memories? This cannot be undone.")) return;
    try {
      await apiPost("/api/memories/clear", {});
      await loadMemories();
    } catch (e) {
      showBanner(e.message);
    }
  }

  // ------------------------------------------------------------- settings

  async function loadSettings() {
    try {
      state.settings = await apiGet("/api/settings");
      el.settingsModel.textContent = state.settings.model;
      el.settingsBaseUrl.textContent = state.settings.base_url;
      el.modelBadge.textContent = state.settings.model;
      el.settingsNumCtx.value = String(state.settings.num_ctx);
      el.settingsTemperature.value = state.settings.temperature;
      el.temperatureValue.textContent = state.settings.temperature;
      el.settingsKeepAlive.value = state.settings.keep_alive;
    } catch (e) {
      showBanner(e.message);
    }
  }

  async function saveSettings() {
    try {
      state.settings = await apiPatch("/api/settings", {
        num_ctx: parseInt(el.settingsNumCtx.value, 10),
        temperature: parseFloat(el.settingsTemperature.value),
        keep_alive: el.settingsKeepAlive.value.trim() || "5m",
      });
      closeModal("settings-modal");
    } catch (e) {
      showBanner(e.message);
    }
  }

  // --------------------------------------------------------------- modals

  function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
  }

  function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
  }

  // ----------------------------------------------------------- event wire

  function wireEvents() {
    el.newChatBtn.addEventListener("click", showEmptyChat);

    let searchTimer = null;
    el.searchInput.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        loadConversations(el.searchInput.value.trim());
      }, 200);
    });

    el.messageInput.addEventListener("input", autoResizeInput);
    el.messageInput.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        sendMessage();
      }
    });
    el.sendBtn.addEventListener("click", sendMessage);
    el.stopBtn.addEventListener("click", stopGeneration);

    el.memoryNavBtn.addEventListener("click", function () {
      openModal("memory-modal");
      loadMemories();
    });
    el.settingsNavBtn.addEventListener("click", function () {
      openModal("settings-modal");
      loadSettings();
    });

    document.querySelectorAll("[data-close]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        closeModal(btn.dataset.close);
      });
    });
    document.querySelectorAll(".modal-overlay").forEach(function (overlay) {
      overlay.addEventListener("click", function (ev) {
        if (ev.target === overlay) overlay.classList.add("hidden");
      });
    });

    el.memoryAddBtn.addEventListener("click", addMemory);
    el.memoryInput.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        addMemory();
      }
    });
    el.memoryClearBtn.addEventListener("click", clearAllMemories);

    el.settingsTemperature.addEventListener("input", function () {
      el.temperatureValue.textContent = el.settingsTemperature.value;
    });
    el.settingsSaveBtn.addEventListener("click", saveSettings);
  }

  // ------------------------------------------------------------------ init

  async function init() {
    wireEvents();
    setEmptyState(true);
    await loadConversations();
    await refreshStatus();
    state.statusPollTimer = setInterval(refreshStatus, 15000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
