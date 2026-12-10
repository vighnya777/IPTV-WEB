// ── v1.4.0 Episode Navigation, Copy URL, Global Search & Shortcuts ──────────
function playAdjacentEpisode(delta) {
  const nextIdx = state.episodeIndex + delta;
  if (nextIdx < 0 || nextIdx >= state.episodeQueue.length) return;
  const ep = state.episodeQueue[nextIdx];
  state.episodeIndex = nextIdx;
  closePlayer();
  resolveDirectLink(ep.link, ep.title, ep.type || "series");
}

async function copyCurrentStreamUrl() {
  if (!state.currentStreamUrl) return showToast("No active stream URL");
  const fullUrl = String(state.currentStreamUrl).startsWith("/")
    ? new URL(state.currentStreamUrl, window.location.origin).href
    : state.currentStreamUrl;
  try {
    await navigator.clipboard.writeText(fullUrl);
    showToast("Stream URL copied! Paste into VLC or MX Player.");
  } catch {
    showToast("URL: " + fullUrl.slice(0, 60));
  }
}

function openGlobalSearch(initialQuery = "") {
  if (state.currentTab !== "search") navigate("search", true);
  const inp = document.getElementById("globalSearchInput");
  if (inp) {
    if (typeof initialQuery === "string" && initialQuery.trim()) {
      inp.value = initialQuery.trim();
      runGlobalSearch(true);
    } else {
      setTimeout(() => inp.focus(), 50);
    }
  }
}

function closeGlobalSearch() {
  if (state.currentTab === "search") navigate(state.previousTab || "home", true);
}

const SEARCH_EMPTY_HTML = `<div class="search-empty-stage">
  <svg class="search-empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
  <h2>Search all providers</h2>
  <p class="muted">Results from every installed provider show up here, one row per provider.</p>
</div>`;

let globalSearchTimer = null;
let globalSearchSeq = 0;
let _lastSearchView = { query: "", byProvider: new Map(), extraHtml: "" };

function _renderSearchProviderCards(items, providerName) {
  return items
    .map((m, idx) =>
      renderPosterCard(
        { title: m.title, image: m.image, link: m.link },
        m.provider_url,
        m.scraper_value,
        { categoryTitle: "", sourceView: "search", index: idx }
      )
    )
    .join("");
}

function renderAllSearchResults() {
  const out = document.getElementById("globalSearchResults");
  if (!out) return;
  const rowsHtml = [];
  for (const [providerName, items] of _lastSearchView.byProvider.entries()) {
    rowsHtml.push(`<div class="search-provider-row">
      <div class="search-provider-head-bar">
        <div class="search-provider-head-left">
          <h2 class="search-provider-title" style="margin:0;">${escapeHtml(providerName)}</h2>
          <span class="search-provider-count">${items.length}</span>
        </div>
        <button type="button" class="search-view-all-btn" onclick='openSearchProviderResults(${safeJsonAttr(providerName)})'>
          <span>View All</span>
          <span class="search-provider-arrow" aria-hidden="true"><svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg></span>
        </button>
      </div>
      <div class="search-poster-row">${_renderSearchProviderCards(items, providerName)}</div>
    </div>`);
  }
  const combined = rowsHtml.join("") + _lastSearchView.extraHtml;
  out.innerHTML = combined || `<div class="empty-state">No matches found for "${escapeHtml(_lastSearchView.query)}".</div>`;
}

function openSearchProviderResults(providerName) {
  const out = document.getElementById("globalSearchResults");
  const items = _lastSearchView.byProvider.get(providerName);
  if (!out || !items) return;
  out.innerHTML = `
    <div class="search-provider-detail-bar">
      <button type="button" class="ghost-btn" onclick="renderAllSearchResults()">
        <svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        <span>Back</span>
      </button>
      <h2 class="sub-heading" style="margin:0;">${escapeHtml(providerName)}</h2>
      <span class="badge">${items.length} ${items.length === 1 ? "result" : "results"}</span>
    </div>
    <div class="poster-grid poster-grid-portal">${_renderSearchProviderCards(items, providerName)}</div>`;
}

function runGlobalSearch(immediate = false) {
  clearTimeout(globalSearchTimer);
  const q = document.getElementById("globalSearchInput").value.trim();
  const out = document.getElementById("globalSearchResults");
  if (!q) {
    _lastSearchView = { query: "", byProvider: new Map(), extraHtml: "" };
    out.innerHTML = SEARCH_EMPTY_HTML;
    return;
  }
  out.innerHTML = `<div class="empty-state">Searching all installed providers for "${escapeHtml(q)}"...</div>`;
  const delay = immediate ? 0 : 350;
  const seq = ++globalSearchSeq;
  globalSearchTimer = setTimeout(async () => {
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (seq !== globalSearchSeq) return;
      const byProvider = new Map();
      const movies = data.movies || [];
      movies.forEach((m) => {
        const key = cleanText(m.scraper_name || m.scraper_value || "Movies");
        if (!byProvider.has(key)) byProvider.set(key, []);
        byProvider.get(key).push(m);
      });
      const blocks = [];
      const channels = (data.channels || []).slice(0, 12);
      if (channels.length) {
        blocks.push(`<h2 class="sub-heading">Live TV Channels (${channels.length})</h2>
          <div class="stack-list">${channels
            .map((c) => `<div class="list-row" tabindex="0" onclick='openPlayer(${safeJsonAttr(c.name)}, ${safeJsonAttr(c.group)}, ${safeJsonAttr([{link: c.url, server: c.source || "Live TV", headers: c.headers || {}}])}, "live")'>
              <div class="row-info"><div class="row-title">${escapeHtml(cleanText(c.name))} <span class="badge">LIVE</span></div><div class="row-sub">${escapeHtml(cleanText(c.group))}</div></div>
              <button class="primary-btn">${ICON_PLAY}<span>Play</span></button>
            </div>`)
            .join("")}</div>`);
      }
      const videos = data.videos || [];
      if (videos.length) {
        blocks.push(`<h2 class="sub-heading">My Videos (${videos.length})</h2>
          <div class="stack-list">${videos
            .map((v) => `<div class="list-row" tabindex="0" onclick='openPlayer(${safeJsonAttr(v.name)}, "My Video", ${safeJsonAttr([{link: v.url, server: "Direct", headers: {}}])}, "video")'>
              <div class="row-info"><div class="row-title">${escapeHtml(cleanText(v.name))} <span class="badge">VIDEO</span></div></div>
              <button class="primary-btn">${ICON_PLAY}<span>Play</span></button>
            </div>`)
            .join("")}</div>`);
      }
      const bookmarks = data.bookmarks || [];
      if (bookmarks.length) {
        blocks.push(`<h2 class="sub-heading">Saved Bookmarks (${bookmarks.length})</h2>
          <div class="poster-grid poster-grid-portal">${bookmarks
            .map((b, idx) =>
              renderPosterCard(
                { title: b.title, image: b.poster, link: b.meta_link },
                b.provider_url,
                b.scraper_value,
                { categoryTitle: "", sourceView: "bookmarks", index: idx }
              )
            )
            .join("")}</div>`);
      }
      const historyItems = (data.history || []).slice(0, 6);
      if (historyItems.length) {
        blocks.push(`<h2 class="sub-heading">Watch History (${historyItems.length})</h2>
          <div class="stack-list">${historyItems
            .map((h) => `<div class="list-row" tabindex="0" onclick='openPlayer(${safeJsonAttr(cleanText(h.title))}, ${safeJsonAttr(cleanText(h.subtitle || ""))}, ${safeJsonAttr([{link: h.stream_url, server: "Resume", headers: {}}])}, ${safeJsonAttr(h.media_type || "movie")}, ${safeJsonAttr({startSec: Number(h.position_sec || 0), poster: h.poster || "", provider_url: h.provider_url || "", scraper_value: h.scraper_value || "", meta_link: h.meta_link || ""})})'>
              <div class="row-info"><div class="row-title">${escapeHtml(cleanText(h.title))} <span class="badge">HISTORY</span></div></div>
              <button class="ghost-btn">${ICON_PLAY}<span>Resume</span></button>
            </div>`)
            .join("")}</div>`);
      }
      _lastSearchView = { query: q, byProvider, extraHtml: blocks.join("") };
      renderAllSearchResults();
    } catch (err) {
      if (seq !== globalSearchSeq) return;
      out.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
  }, delay);
}

// Power-user & TV keyboard shortcuts
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag && ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
  const playerOpen = document.getElementById("playerModal").style.display !== "none";
  if (e.key === "Escape" && state.currentTab === "search") {
    closeGlobalSearch();
    return;
  }
  if (playerOpen) {
    if (e.key.toLowerCase() === "f") toggleFullscreen();
    else if (e.key.toLowerCase() === "m") {
      const v = document.getElementById("videoPlayer");
      if (v) v.muted = !v.muted;
    }
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    openGlobalSearch();
  } else if (e.key === "1") navigate("home");
  else if (e.key === "2") navigate("tv");
  else if (e.key === "3") navigate("movies");
  else if (e.key === "4") navigate("history");
  else if (e.key === "5") navigate("settings");
  else if (e.key.toLowerCase() === "t") toggleTvMode();
});

// ── v1.5.0 HLS Quality & Audio Switcher ─────────────────────────────────────
function setHlsQuality(val) {
  if (state.hls) {
    state.hls.currentLevel = Number(val);
    showToast(Number(val) === -1 ? "Quality: Auto" : `Quality switched`);
  }
}

function refreshHlsAudioTracks(hls) {
  const aSel = document.getElementById("playerAudioSelect");
  const tracks = hls?.audioTracks || [];
  if (!aSel || tracks.length <= 1) {
    if (aSel) aSel.style.display = "none";
    return;
  }
  aSel.style.display = "inline-block";
  aSel.innerHTML = tracks
    .map((t, idx) => `<option value="${idx}" ${idx === hls.audioTrack ? "selected" : ""}>${escapeHtml(t.name || t.lang || `Audio ${idx + 1}`)}</option>`)
    .join("");
}

function setHlsAudioTrack(val) {
  if (state.hls) {
    state.hls.audioTrack = Number(val);
    showToast("Audio track switched");
  }
}

// ── v1.5.0 Subtitles (.srt / .vtt -> WEBVTT + Style + Sync Offset) ──────────
function toggleSubtitlePanel() {
  const p = document.getElementById("subtitlePanel");
  p.style.display = p.style.display === "none" ? "block" : "none";
}

function applySubtitleStyle() {
  const size = document.getElementById("subSizeRange").value + "px";
  const color = document.getElementById("subColorSelect").value;
  document.getElementById("subSizeVal").textContent = size;
  document.documentElement.style.setProperty("--sub-size", size);
  document.documentElement.style.setProperty("--sub-color", color);
}

async function loadLocalSubtitle(input) {
  const file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  state.subSource = { type: "text", text };
  state.subOffsetMs = 0;
  await applyConvertedSubtitle();
  input.value = "";
}

async function loadRemoteSubtitle() {
  const url = document.getElementById("subUrlInput").value.trim();
  if (!url) return showToast("Enter a subtitle URL (.srt or .vtt)");
  state.subSource = { type: "url", url };
  state.subOffsetMs = 0;
  await applyConvertedSubtitle();
}

async function shiftSubtitleOffset(deltaMs) {
  if (!state.subSource) return showToast("Load a subtitle file or URL first");
  state.subOffsetMs += deltaMs;
  await applyConvertedSubtitle();
}

async function applyConvertedSubtitle() {
  if (!state.subSource) return;
  document.getElementById("subOffsetVal").textContent = `${(state.subOffsetMs / 1000).toFixed(1)}s`;
  try {
    const body = state.subSource.type === "text"
      ? { text: state.subSource.text, offset_ms: state.subOffsetMs }
      : { url: state.subSource.url, offset_ms: state.subOffsetMs };
    const resp = await fetch("/api/subtitles/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || "Subtitle conversion failed");
    }
    const vttText = await resp.text();
    const video = document.getElementById("videoPlayer");
    video.querySelectorAll("track[data-custom-sub='1']").forEach((t) => t.remove());
    if (state.subBlobUrl) URL.revokeObjectURL(state.subBlobUrl);
    state.subBlobUrl = URL.createObjectURL(new Blob([vttText], { type: "text/vtt" }));
    const track = document.createElement("track");
    track.kind = "subtitles";
    track.label = "Custom";
    track.srclang = "en";
    track.src = state.subBlobUrl;
    track.default = true;
    track.dataset.customSub = "1";
    video.appendChild(track);
    setTimeout(() => {
      for (let i = 0; i < video.textTracks.length; i++) {
        video.textTracks[i].mode = i === video.textTracks.length - 1 ? "showing" : "disabled";
      }
    }, 80);
    applySubtitleStyle();
    showToast(`Subtitles active (offset ${(state.subOffsetMs / 1000).toFixed(1)}s)`);
  } catch (err) {
    showToast(err.message);
  }
}

function clearSubtitles(silent = false) {
  const video = document.getElementById("videoPlayer");
  if (video) {
    video.querySelectorAll("track[data-custom-sub='1']").forEach((t) => t.remove());
    for (let i = 0; i < video.textTracks.length; i++) video.textTracks[i].mode = "disabled";
  }
  if (state.subBlobUrl) {
    URL.revokeObjectURL(state.subBlobUrl);
    state.subBlobUrl = null;
  }
  state.subSource = null;
  state.subOffsetMs = 0;
  const offEl = document.getElementById("subOffsetVal");
  if (offEl) offEl.textContent = "0.0s";
  if (!silent) showToast("Subtitles turned off");
}

// ── v1.5.0 Custom Channel Groups, Favorite Reordering & Hidden Channels ─────
async function promptCreateCustomGroup() {
  const name = window.prompt("New Custom Channel Group name (e.g. Family, News, Sports):");
  if (!name || !name.trim()) return;
  try {
    await api("/api/custom-groups", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
    showToast(`Created group "${name.trim()}"`);
    if (document.getElementById("groupPickerModal").style.display !== "none" && state.groupPickerChannel) {
      openGroupPicker(state.groupPickerChannel);
    } else if (state.currentTab === "tv") {
      loadChannels(false);
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function openGroupPicker(ch) {
  state.groupPickerChannel = ch;
  const modal = document.getElementById("groupPickerModal");
  modal.style.display = "flex";
  document.getElementById("groupPickerChannelName").textContent = cleanText(ch.name || "");
  const res = await api("/api/custom-groups");
  state.customGroups = res.groups || [];
  const list = document.getElementById("groupPickerList");
  if (!state.customGroups.length) {
    list.innerHTML = `<div class="empty-state">No custom groups yet. Click "+ New Group" to create one.</div>`;
    return;
  }
  list.innerHTML = state.customGroups
    .map((g) => {
      const inGroup = (g.channels || []).some((x) => x.url === ch.url);
      return `<div class="list-row">
        <div class="row-info"><div class="row-title">${escapeHtml(g.name)}</div><div class="row-sub">${(g.channels || []).length} channels</div></div>
        <div class="row-actions">
          <button class="${inGroup ? "danger-btn" : "primary-btn"}" onclick="toggleChannelInGroup(${g.id}, ${!inGroup})">${inGroup ? "Remove" : "Add"}</button>
          <button class="icon-btn" title="Delete group" onclick="deleteCustomGroup(${g.id})">Del</button>
        </div>
      </div>`;
    })
    .join("");
}

function closeGroupPickerModal() {
  document.getElementById("groupPickerModal").style.display = "none";
}

async function toggleChannelInGroup(groupId, member) {
  if (!state.groupPickerChannel) return;
  await api(`/api/custom-groups/${groupId}/channels`, {
    method: "POST",
    body: JSON.stringify({ channel: state.groupPickerChannel, member }),
  });
  showToast(member ? "Added to group" : "Removed from group");
  await openGroupPicker(state.groupPickerChannel);
  if (state.currentTab === "tv") loadChannels(false);
}

async function deleteCustomGroup(groupId) {
  await api(`/api/custom-groups/${groupId}`, { method: "DELETE" });
  showToast("Custom group deleted");
  if (state.tvGroup === `custom:${groupId}`) state.tvGroup = "All";
  if (state.groupPickerChannel) await openGroupPicker(state.groupPickerChannel);
  if (state.currentTab === "tv") loadChannels(false);
}

async function moveFavorite(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= state.favoritesList.length) return;
  const arr = state.favoritesList.slice();
  const [item] = arr.splice(index, 1);
  arr.splice(target, 0, item);
  await api("/api/favorites/reorder", { method: "POST", body: JSON.stringify({ urls: arr.map((x) => x.url) }) });
  loadChannels(false);
}

async function hideChannel(url, name) {
  await api("/api/channels/hidden", { method: "POST", body: JSON.stringify({ url, hidden: true, name }) });
  showToast(`Hidden "${cleanText(name)}"`);
  if (state.currentTab === "tv") loadChannels(false);
}

async function openHiddenChannelsModal() {
  const modal = document.getElementById("hiddenChannelsModal");
  modal.style.display = "flex";
  const res = await api("/api/channels/hidden");
  state.hiddenChannels = res.hidden || [];
  const el = document.getElementById("hiddenChannelsList");
  el.innerHTML = state.hiddenChannels.length
    ? state.hiddenChannels
        .map(
          (h) => `<div class="list-row">
            <div class="row-info"><div class="row-title">${escapeHtml(cleanText(h.name || h.url))}</div><div class="row-sub">${escapeHtml(h.url)}</div></div>
            <button class="primary-btn" onclick='unhideChannel(${safeJsonAttr(h.url)})'>Unhide</button>
          </div>`
        )
        .join("")
    : `<div class="empty-state">No hidden channels.</div>`;
}

function closeHiddenChannelsModal() {
  document.getElementById("hiddenChannelsModal").style.display = "none";
}

async function unhideChannel(url) {
  await api("/api/channels/hidden", { method: "POST", body: JSON.stringify({ url, hidden: false }) });
  showToast("Channel restored");
  await openHiddenChannelsModal();
  if (state.currentTab === "tv") loadChannels(false);
}


// ── v2.0.0 Auth, Email OTP Verification & Admin Dashboard (with Admin OTP Gate) ─

async function refreshAuthState() {
  try {
    const { user } = await api("/api/auth/me");
    state.currentUser = user || null;
  } catch {
    state.currentUser = null;
  }
  updateAuthNavbar();
}

function updateAuthNavbar() {
  const u = state.currentUser;
  const loginBtn = document.getElementById("authLoginNavBtn");
  const regBtn = document.getElementById("authRegisterNavBtn");
  const pill = document.getElementById("authUserPill");
  const logoutBtn = document.getElementById("authLogoutNavBtn");
  const adminBtn = document.getElementById("adminDashNavBtn");

  if (u) {
    if (loginBtn) loginBtn.style.display = "none";
    if (regBtn) regBtn.style.display = "none";
    if (pill) {
      pill.style.display = "inline-flex";
      pill.textContent = u.name || u.email;
    }
    if (logoutBtn) logoutBtn.style.display = "inline-flex";
    if (adminBtn) adminBtn.style.display = u.is_default_admin ? "inline-flex" : "none";
  } else {
    if (loginBtn) loginBtn.style.display = "inline-flex";
    if (regBtn) regBtn.style.display = "inline-flex";
    if (pill) pill.style.display = "none";
    if (logoutBtn) logoutBtn.style.display = "none";
    if (adminBtn) adminBtn.style.display = "none";
  }
}

function _setAuthAlert(id, msg, isSuccess = false) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!msg) {
    el.style.display = "none";
    return;
  }
  el.textContent = msg;
  el.classList.toggle("success", isSuccess);
  el.style.display = "block";
}

async function submitRegister() {
  const name = document.getElementById("regName").value.trim();
  const email = document.getElementById("regEmail").value.trim();
  const password = document.getElementById("regPassword").value;
  const btn = document.getElementById("regSubmitBtn");
  _setAuthAlert("regError", "");
  if (btn) { btn.disabled = true; btn.textContent = "Sending OTP..."; }
  try {
    const res = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    });
    state.pendingVerifyEmail = res.email || email;
    document.getElementById("verifyEmailInput").value = state.pendingVerifyEmail;
    document.getElementById("verifyEmailDisplay").textContent = state.pendingVerifyEmail;
    clearOtpDigitGrid("verifyOtpInput");
    _setAuthAlert(
      "verifyError",
      res.otp_delivered
        ? "OTP sent to your email! Enter the 6-digit code below."
        : `Account created. OTP dispatch note: ${res.otp_warning || "check OTP service logs"}.`,
      res.otp_delivered
    );
    navigate("verify-email", true);
  } catch (err) {
    _setAuthAlert("regError", err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Register & Send OTP"; }
  }
}

async function submitVerifyEmailOtp() {
  const email = document.getElementById("verifyEmailInput").value.trim() || state.pendingVerifyEmail;
  const otp = document.getElementById("verifyOtpInput").value.trim();
  const btn = document.getElementById("verifySubmitBtn");
  _setAuthAlert("verifyError", "");
  if (btn) { btn.disabled = true; btn.textContent = "Verifying..."; }
  try {
    const res = await api("/api/auth/verify-otp", {
      method: "POST",
      body: JSON.stringify({ email, otp }),
    });
    state.currentUser = res.user;
    updateAuthNavbar();
    showToast("Email verified! You are now signed in.");
    navigate("home", true);
  } catch (err) {
    _setAuthAlert("verifyError", err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Verify Email"; }
  }
}

async function resendEmailOtp() {
  const email = document.getElementById("verifyEmailInput").value.trim() || state.pendingVerifyEmail;
  if (!email) return showToast("Enter your email first");
  try {
    const res = await api("/api/auth/resend-otp", { method: "POST", body: JSON.stringify({ email }) });
    _setAuthAlert(
      "verifyError",
      res.otp_delivered ? "A fresh OTP has been sent to your email." : `OTP service warning: ${res.otp_warning}`,
      res.otp_delivered
    );
  } catch (err) {
    _setAuthAlert("verifyError", err.message);
  }
}

async function submitLogin() {
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const btn = document.getElementById("loginSubmitBtn");
  _setAuthAlert("loginError", "");
  if (btn) { btn.disabled = true; btn.textContent = "Signing in..."; }
  try {
    const resp = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (data.needs_verification) {
        state.pendingVerifyEmail = data.email || email;
        document.getElementById("verifyEmailInput").value = state.pendingVerifyEmail;
        document.getElementById("verifyEmailDisplay").textContent = state.pendingVerifyEmail;
        _setAuthAlert("verifyError", data.error || "Please verify your email OTP.");
        navigate("verify-email", true);
        return;
      }
      throw new Error(data.error || "Sign in failed");
    }
    state.currentUser = data.user;
    clearClientContentCache();
    updateAuthNavbar();
    showToast(`Welcome back, ${data.user?.name || "User"}!`);
    navigate("home", true);
  } catch (err) {
    _setAuthAlert("loginError", err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Sign In"; }
  }
}

async function logoutUser() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {}
  state.currentUser = null;
  clearClientContentCache();
  try { sessionStorage.removeItem("iptvmine_last_detail"); } catch {}
  updateAuthNavbar();
  showToast("Signed out");
  if (state.currentTab === "admin") navigate("home", true);
}

// ── Admin Dashboard Flow (Click Button -> Auto-Send OTP to Default Admin Email -> Unlock) ─

function openAdminDashboardFlow() {
  navigate("admin", true);
}

async function initAdminPage() {
  await refreshAuthState();
  const u = state.currentUser;
  const gate = document.getElementById("adminOtpGate");
  const content = document.getElementById("adminDashboardContent");

  if (!u || !u.is_default_admin) {
    if (gate) gate.style.display = "none";
    if (content) content.style.display = "none";
    showToast("Sign in with the default administrator email to access the Admin Dashboard.");
    navigate("login", true);
    return;
  }

  if (u.admin_otp_verified) {
    gate.style.display = "none";
    content.style.display = "block";
    loadAdminDashboard();
  } else {
    content.style.display = "none";
    gate.style.display = "grid";
    clearOtpDigitGrid("adminOtpInput");
    await requestAdminOtp(false);
  }
}

async function requestAdminOtp(isResend = false) {
  _setAuthAlert("adminOtpError", "Sending Admin OTP to default admin email...", true);
  try {
    const res = await api("/api/admin/request-otp", { method: "POST" });
    document.getElementById("adminOtpGateDesc").textContent = `A 6-digit Admin OTP was dispatched to ${res.email}. Enter it below to unlock the dashboard.`;
    _setAuthAlert(
      "adminOtpError",
      res.otp_delivered
        ? (isResend ? "New Admin OTP sent!" : "Admin OTP sent! Check your inbox.")
        : `Admin OTP generated (delivery note: ${res.otp_warning || "check OTP service"}).`,
      res.otp_delivered
    );
  } catch (err) {
    _setAuthAlert("adminOtpError", err.message);
  }
}

async function submitAdminOtp() {
  const otp = document.getElementById("adminOtpInput").value.trim();
  const btn = document.getElementById("adminOtpVerifyBtn");
  _setAuthAlert("adminOtpError", "");
  if (btn) { btn.disabled = true; btn.textContent = "Verifying..."; }
  try {
    const res = await api("/api/admin/verify-otp", { method: "POST", body: JSON.stringify({ otp }) });
    state.currentUser = res.user;
    updateAuthNavbar();
    document.getElementById("adminOtpGate").style.display = "none";
    document.getElementById("adminDashboardContent").style.display = "block";
    showToast("Admin Dashboard unlocked!");
    loadAdminDashboard();
  } catch (err) {
    _setAuthAlert("adminOtpError", err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Verify & Open Admin Dashboard"; }
  }
}

function switchAdminSubTab(sub) {
  state.adminSubTab = sub;
  ["users", "visitors", "audit"].forEach((k) => {
    const panel = document.getElementById(`adminSub-${k}`);
    const btn = document.getElementById(`adminTabBtn-${k}`);
    if (panel) panel.style.display = k === sub ? "block" : "none";
    if (btn) btn.classList.toggle("active", k === sub);
  });
  if (sub === "users") loadAdminUsers();
  else if (sub === "visitors") loadAdminVisitorLogs();
  else if (sub === "audit") loadAdminAuditLogs();
}

function _fmtTs(ts) {
  if (!ts) return "—";
  try { return new Date(ts * 1000).toLocaleString(); } catch { return "—"; }
}

async function loadAdminDashboard() {
  try {
    const { stats, admin_email } = await api("/api/admin/overview");
    const hdr = document.getElementById("adminHeaderEmail");
    if (hdr) hdr.textContent = `Signed in as Administrator: ${admin_email}`;
    const el = document.getElementById("adminOverviewStats");
    if (el) {
      el.innerHTML = `
        <div class="stat-card"><div class="stat-val">${stats.total_users}</div><div class="stat-label">Registered Users (${stats.verified_users} verified)</div></div>
        <div class="stat-card"><div class="stat-val">${stats.unique_ips}</div><div class="stat-label">Unique Visitor IPs</div></div>
        <div class="stat-card"><div class="stat-val">${stats.visits_24h}</div><div class="stat-label">Visits (Last 24h)</div></div>
        <div class="stat-card"><div class="stat-val">${stats.total_visits}</div><div class="stat-label">Total Page Visits (${stats.guest_visits} guest)</div></div>`;
    }
    switchAdminSubTab(state.adminSubTab || "users");
  } catch (err) {
    showToast(err.message);
  }
}

async function loadAdminUsers() {
  const tbody = document.getElementById("adminUsersTbody");
  if (!tbody) return;
  const q = (document.getElementById("adminUserSearch")?.value || "").trim();
  try {
    const { users } = await api(`/api/admin/users?q=${encodeURIComponent(q)}`);
    if (!users.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:20px;">No users found.</td></tr>`;
      return;
    }
    tbody.innerHTML = users
      .map((u) => `<tr>
        <td><strong>${escapeHtml(u.name)}</strong><div class="muted" style="font-size:0.82rem;">${escapeHtml(u.email)}</div></td>
        <td><span class="badge" style="margin-left:0;">${escapeHtml(u.role.toUpperCase())}</span></td>
        <td>
          <span class="badge" style="margin-left:0;">${u.is_verified ? "VERIFIED" : "UNVERIFIED"}</span>
          <span class="badge">${u.is_active ? "ACTIVE" : "SUSPENDED"}</span>
        </td>
        <td>${escapeHtml(u.last_ip || "—")}<div class="muted" style="font-size:0.8rem;">${escapeHtml(u.last_location || "")}</div></td>
        <td>
          <div class="row-actions">
            ${!u.is_verified ? `<button class="ghost-btn" onclick="adminUpdateUser(${u.id}, {is_verified: true})">Verify</button>` : ""}
            <button class="ghost-btn" onclick="adminUpdateUser(${u.id}, {is_active: ${u.is_active ? "false" : "true"}})">${u.is_active ? "Suspend" : "Activate"}</button>
            <button class="danger-btn" onclick='adminDeleteUser(${u.id}, ${safeJsonAttr(u.email)})'>Delete</button>
          </div>
        </td>
      </tr>`)
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function adminUpdateUser(id, body) {
  try {
    await api(`/api/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    showToast("User updated");
    loadAdminUsers();
  } catch (err) {
    showToast(err.message);
  }
}

async function adminDeleteUser(id, email) {
  if (!confirm(`Delete user ${email}?`)) return;
  try {
    await api(`/api/admin/users/${id}`, { method: "DELETE" });
    showToast(`Deleted user ${email}`);
    loadAdminDashboard();
  } catch (err) {
    showToast(err.message);
  }
}

async function loadAdminVisitorLogs() {
  const tbody = document.getElementById("adminVisitorLogsTbody");
  if (!tbody) return;
  const q = (document.getElementById("adminLogSearch")?.value || "").trim();
  try {
    const { logs } = await api(`/api/admin/logs?q=${encodeURIComponent(q)}`);
    if (!logs.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px;">No visitor logs yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = logs
      .map((l) => {
        const loc = [l.city, l.region, l.country].filter(Boolean).join(", ") || "Unknown";
        return `<tr>
          <td style="white-space:nowrap;font-size:0.82rem;">${escapeHtml(_fmtTs(l.created_at))}</td>
          <td><code>${escapeHtml(l.ip)}</code></td>
          <td>${escapeHtml(loc)}${l.isp ? `<div class="muted" style="font-size:0.78rem;">${escapeHtml(l.isp)}</div>` : ""}</td>
          <td><code>${escapeHtml(l.method)} ${escapeHtml(l.path)}</code></td>
          <td>${l.user_email ? escapeHtml(l.user_email) : `<span class="badge" style="margin-left:0;">GUEST</span>`}</td>
          <td class="muted" style="font-size:0.78rem;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(l.user_agent)}">${escapeHtml(l.user_agent)}</td>
        </tr>`;
      })
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function clearAdminVisitorLogs() {
  if (!confirm("Clear all visitor logs?")) return;
  try {
    await api("/api/admin/logs", { method: "DELETE" });
    showToast("Visitor logs cleared");
    loadAdminDashboard();
  } catch (err) {
    showToast(err.message);
  }
}

async function loadAdminAuditLogs() {
  const tbody = document.getElementById("adminAuditLogsTbody");
  if (!tbody) return;
  try {
    const { audit } = await api("/api/admin/audit");
    if (!audit.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px;">No audit logs yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = audit
      .map((a) => `<tr>
        <td style="white-space:nowrap;font-size:0.82rem;">${escapeHtml(_fmtTs(a.created_at))}</td>
        <td><span class="badge" style="margin-left:0;">${escapeHtml(a.action)}</span></td>
        <td>${escapeHtml(a.actor_email || "—")}</td>
        <td>${escapeHtml(a.target || "—")}</td>
        <td><code>${escapeHtml(a.ip || "—")}</code></td>
        <td class="muted" style="font-size:0.82rem;">${escapeHtml(a.details || "")}</td>
      </tr>`)
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml(err.message)}</td></tr>`;
  }
}


// ── v2.3.0 Cinema Full-Bleed OTT Player HUD Controller ──────────────────────

function setCinemaBuffering(active, text = "Loading stream...") {
  const modal = document.getElementById("playerModal");
  const el = document.getElementById("cinemaBuffering");
  const txt = document.getElementById("cinemaBufferingText");
  if (modal) modal.classList.toggle("is-buffering", Boolean(active));
  if (el) el.style.display = active ? "flex" : "none";
  if (txt && text) txt.textContent = text;
}

function _fmtPlayerClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function pokePlayerHud() {
  const modal = document.getElementById("playerModal");
  if (!modal || modal.style.display === "none") return;
  modal.classList.remove("hud-hidden");
  clearTimeout(state.hudHideTimer);
  state.hudHideTimer = null;
  const video = document.getElementById("videoPlayer");
  if (video && !video.paused) {
    state.hudHideTimer = setTimeout(() => {
      const subOpen = document.getElementById("subtitlePanel")?.style.display !== "none";
      const epOpen = document.getElementById("playerEpisodesDrawer")?.style.display !== "none";
      if (!subOpen && !epOpen && video && !video.paused) {
        modal.classList.add("hud-hidden");
      }
      state.hudHideTimer = null;
    }, 5000);
  }
}

function _syncCinemaPlayIcons() {
  const v = document.getElementById("videoPlayer");
  const paused = !v || v.paused;
  const playSvg = '<polygon points="6,4 20,12 6,20"/>';
  const pauseSvg = '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>';
  const btn = document.getElementById("cinemaPlayBtn");
  const cIcon = document.getElementById("cinemaCenterIcon");
  if (btn) btn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20">${paused ? playSvg : pauseSvg}</svg>`;
  if (cIcon) cIcon.innerHTML = paused ? playSvg : pauseSvg;
  const modal = document.getElementById("playerModal");
  if (modal) modal.classList.toggle("is-paused", paused);
}

function toggleVideoPlayPause() {
  const v = document.getElementById("videoPlayer");
  if (!v) return;
  if (v.paused) v.play().catch(() => {});
  else v.pause();
  _syncCinemaPlayIcons();
  pokePlayerHud();
}

function toggleMute() {
  const v = document.getElementById("videoPlayer");
  if (!v) return;
  v.muted = !v.muted;
  const volEl = document.getElementById("cinemaVolRange");
  if (volEl) volEl.value = v.muted ? "0" : String(v.volume);
}

function setPlayerVolume(val) {
  const v = document.getElementById("videoPlayer");
  if (!v) return;
  const n = Math.max(0, Math.min(1, Number(val)));
  v.volume = n;
  v.muted = n === 0;
}

function onCinemaSeekInput(val) {
  const v = document.getElementById("videoPlayer");
  const dur = state._transcodeDuration || (v && isFinite(v.duration) && v.duration > 0 ? v.duration : 0);
  if (!v || !dur) return;
  const target = (Number(val) / 1000) * dur;
  if (state._activeTranscodeBaseUrl && typeof seekTranscodeStream === "function") {
    seekTranscodeStream(target);
  } else {
    v.currentTime = target;
    pokePlayerHud();
  }
}

function seekFromBarClick(e) {
  const wrap = document.getElementById("cinemaSeekWrap");
  const v = document.getElementById("videoPlayer");
  const dur = state._transcodeDuration || (v && isFinite(v.duration) && v.duration > 0 ? v.duration : 0);
  if (!wrap || !v || !dur) return;
  const rect = wrap.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const target = ratio * dur;
  if (state._activeTranscodeBaseUrl && typeof seekTranscodeStream === "function") {
    seekTranscodeStream(target);
  } else {
    v.currentTime = target;
    pokePlayerHud();
  }
}

function toggleAutoNext() {
  state.autoNext = !state.autoNext;
  const btn = document.getElementById("autoNextToggleBtn");
  if (btn) btn.classList.toggle("active", state.autoNext);
  showToast(state.autoNext ? "Auto Next enabled" : "Auto Next disabled");
}

function togglePlayerEpisodesDrawer() {
  const drawer = document.getElementById("playerEpisodesDrawer");
  const list = document.getElementById("playerEpisodesList");
  if (!drawer || !list) return;
  const show = drawer.style.display === "none";
  drawer.style.display = show ? "block" : "none";
  if (show) {
    list.innerHTML = (state.episodeQueue || [])
      .map((ep, i) => `<div class="list-row ${i === state.episodeIndex ? "active-ep-row" : ""}" onclick="playQueuedEpisode(${i})">
        <div class="row-info"><div class="row-title">${escapeHtml(ep.title)} ${ep.sizeText ? `<span class="badge">Size: ${escapeHtml(ep.sizeText)}</span>` : ""}</div></div>
        <button class="primary-btn">${i === state.episodeIndex ? "Playing" : "Play"}</button>
      </div>`)
      .join("");
  }
}

function playQueuedEpisode(idx) {
  const ep = state.episodeQueue[idx];
  if (!ep) return;
  state.episodeIndex = idx;
  const drawer = document.getElementById("playerEpisodesDrawer");
  if (drawer) drawer.style.display = "none";
  closePlayer();
  resolveDirectLink(ep.link, ep.title, ep.type || "series");
}

let _cinemaBound = false;
function bindCinemaPlayerEvents() {
  const v = document.getElementById("videoPlayer");
  if (!v || _cinemaBound) {
    _syncCinemaPlayIcons();
    return;
  }
  _cinemaBound = true;
  const updateProgress = () => {
    const cur = (state._transcodeStartOffset || 0) + (v.currentTime || 0);
    const dur = state._transcodeDuration || (isFinite(v.duration) && v.duration > 0 ? v.duration : 0);
    const curEl = document.getElementById("cinemaCurTime");
    const durEl = document.getElementById("cinemaDurTime");
    const fill = document.getElementById("cinemaSeekFill");
    const range = document.getElementById("cinemaSeekRange");
    const bufEl = document.getElementById("cinemaSeekBuffered");
    if (curEl) curEl.textContent = _fmtPlayerClock(cur);
    if (durEl) durEl.textContent = dur ? _fmtPlayerClock(dur) : "LIVE";
    if (dur > 0) {
      const pct = Math.min(100, (cur / dur) * 100);
      if (fill) fill.style.width = `${pct}%`;
      if (range) range.value = String(Math.round(pct * 10));
      if (bufEl && v.buffered && v.buffered.length) {
        const bEnd = (state._transcodeStartOffset || 0) + v.buffered.end(v.buffered.length - 1);
        bufEl.style.width = `${Math.min(100, (bEnd / dur) * 100)}%`;
      }
    }
  };
  v.addEventListener("timeupdate", () => {
    updateProgress();
    const modal = document.getElementById("playerModal");
    if (modal && modal.style.display !== "none" && !v.paused && !modal.classList.contains("hud-hidden") && !state.hudHideTimer) {
      pokePlayerHud();
    }
  });
  v.addEventListener("progress", updateProgress);
  v.addEventListener("loadedmetadata", updateProgress);
  v.addEventListener("loadstart", () => setCinemaBuffering(true, "Loading stream..."));
  v.addEventListener("waiting", () => setCinemaBuffering(true, "Buffering..."));
  v.addEventListener("stalled", () => setCinemaBuffering(true, "Buffering..."));
  v.addEventListener("canplay", () => setCinemaBuffering(false));
  v.addEventListener("playing", () => { setCinemaBuffering(false); _syncCinemaPlayIcons(); pokePlayerHud(); });
  v.addEventListener("error", () => setCinemaBuffering(false));
  v.addEventListener("play", () => { _syncCinemaPlayIcons(); pokePlayerHud(); });
  v.addEventListener("pause", () => { setCinemaBuffering(false); _syncCinemaPlayIcons(); pokePlayerHud(); });
  _syncCinemaPlayIcons();
}


// ── v2.5.0 Terms & Privacy Page Controller & Reading Progress ────────────────
function switchLegalTab(key) {
  ["tos", "privacy", "content"].forEach((k) => {
    const panel = document.getElementById(`legalPanel-${k}`);
    const btn = document.getElementById(`legalTabBtn-${k}`);
    const isActive = k === key;
    if (panel) {
      panel.style.display = isActive ? "block" : "none";
      panel.classList.toggle("active", isActive);
    }
    if (btn) {
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
    }
  });
}

window.addEventListener("scroll", () => {
  if (state.currentTab !== "terms" && state.currentTab !== "policy") return;
  const bar = document.getElementById(state.currentTab === "policy" ? "policyProgressBar" : "termsProgressBar");
  if (!bar) return;
  const docH = document.documentElement.scrollHeight - window.innerHeight;
  const pct = docH > 0 ? Math.min(100, Math.max(0, (window.scrollY / docH) * 100)) : 0;
  bar.style.width = `${pct}%`;
}, { passive: true });


// ── v2.5.6 Full-Page Auth & 6-Box Interactive OTP Helpers ───────────────────
function togglePasswordVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const showing = inp.type === "text";
  inp.type = showing ? "password" : "text";
  if (btn) btn.classList.toggle("is-visible", !showing);
}

function clearOtpDigitGrid(targetId) {
  const hidden = document.getElementById(targetId);
  if (hidden) hidden.value = "";
  const grid = document.querySelector(`.otp-digit-grid[data-otp-target="${targetId}"]`);
  if (!grid) return;
  const boxes = Array.from(grid.querySelectorAll(".otp-digit-box"));
  boxes.forEach((b) => {
    b.value = "";
    b.classList.remove("is-filled");
  });
  if (boxes[0]) setTimeout(() => boxes[0].focus(), 60);
}

function initOtpDigitGrids() {
  document.querySelectorAll(".otp-digit-grid").forEach((grid) => {
    if (grid.dataset.otpBound === "1") return;
    grid.dataset.otpBound = "1";
    const targetId = grid.dataset.otpTarget;
    const submitFnName = grid.dataset.otpSubmit;
    const boxes = Array.from(grid.querySelectorAll(".otp-digit-box"));

    const syncHidden = () => {
      const code = boxes.map((b) => (b.value || "").replace(/\D/g, "").slice(0, 1)).join("");
      const hidden = document.getElementById(targetId);
      if (hidden) hidden.value = code;
      boxes.forEach((b) => b.classList.toggle("is-filled", Boolean(b.value)));
      return code;
    };

    boxes.forEach((box, idx) => {
      box.addEventListener("input", (e) => {
        const digits = (e.target.value || "").replace(/\D/g, "");
        if (digits.length > 1) {
          digits.slice(0, boxes.length).split("").forEach((ch, j) => {
            if (boxes[j]) boxes[j].value = ch;
          });
          syncHidden();
          const next = boxes[Math.min(digits.length, boxes.length - 1)];
          if (next) next.focus();
          return;
        }
        e.target.value = digits.slice(0, 1);
        syncHidden();
        if (e.target.value && boxes[idx + 1]) {
          boxes[idx + 1].focus();
        }
      });

      box.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" && !box.value && boxes[idx - 1]) {
          boxes[idx - 1].value = "";
          boxes[idx - 1].focus();
          syncHidden();
        } else if (e.key === "ArrowLeft" && boxes[idx - 1]) {
          e.preventDefault();
          boxes[idx - 1].focus();
        } else if (e.key === "ArrowRight" && boxes[idx + 1]) {
          e.preventDefault();
          boxes[idx + 1].focus();
        } else if (e.key === "Enter") {
          syncHidden();
          if (submitFnName && typeof window[submitFnName] === "function") {
            window[submitFnName]();
          }
        }
      });

      box.addEventListener("paste", (e) => {
        const pasted = (e.clipboardData || window.clipboardData)?.getData("text") || "";
        const digits = pasted.replace(/\D/g, "").slice(0, boxes.length);
        if (!digits) return;
        e.preventDefault();
        digits.split("").forEach((ch, j) => {
          if (boxes[j]) boxes[j].value = ch;
        });
        syncHidden();
        const focusIdx = Math.min(digits.length, boxes.length - 1);
        if (boxes[focusIdx]) boxes[focusIdx].focus();
      });
    });
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initOtpDigitGrids);
} else {
  initOtpDigitGrids();
}
