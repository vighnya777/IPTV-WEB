// ── Full-Screen Video Player (HLS.js + Proxy + Auto-Fallback) ───────────────

function openPlayer(title, subtitle, streams, mediaType = "movie", extraMeta = {}) {
  state.playerStreams = streams || [];
  state.playerMeta = { title, subtitle, mediaType, startSec: Number(extraMeta.startSec || 0), ...extraMeta };
  document.getElementById("playerModal").style.display = "flex";
  document.body.style.overflow = "hidden";
  document.getElementById("playerTitle").textContent = title;
  document.getElementById("playerSubtitle").textContent = subtitle || "";
  document.getElementById("playerError").style.display = "none";

  const sel = document.getElementById("playerServerSelect");
  if (state.playerStreams.length > 1) {
    sel.style.display = "inline-block";
    sel.innerHTML = state.playerStreams
      .map((s, i) => `<option value="${i}">${escapeHtml(s.server || `Server ${i + 1}`)} ${escapeHtml(s.quality || "")}</option>`)
      .join("");
  } else {
    sel.style.display = "none";
  }
  playStreamIndex(0);
}

function _withTranscodeStart(url, sec) {
  try {
    const u = new URL(url, window.location.origin);
    u.searchParams.set("transcode", "1");
    if (sec > 0.5) u.searchParams.set("start", sec.toFixed(1));
    else u.searchParams.delete("start");
    return `${u.pathname}${u.search}`;
  } catch {
    const base = String(url || "").replace(/[&?]start=[^&]*/g, "");
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${base.includes("transcode=1") ? "" : sep + "transcode=1"}${sec > 0.5 ? "&start=" + sec.toFixed(1) : ""}`;
  }
}

function seekTranscodeStream(targetSec) {
  const video = document.getElementById("videoPlayer");
  if (!video || !state._activeTranscodeBaseUrl) return;
  const clamped = Math.max(0, Math.min(state._transcodeDuration || targetSec, Number(targetSec) || 0));
  state._transcodeStartOffset = clamped;
  setCinemaBuffering(true, "Seeking...");
  video.src = _withTranscodeStart(state._activeTranscodeBaseUrl, clamped);
  video.play().catch(() => {});
  pokePlayerHud();
}

function playStreamIndex(index) {
  const s = state.playerStreams[index];
  if (!s) return;
  const video = document.getElementById("videoPlayer");
  const errEl = document.getElementById("playerError");
  errEl.style.display = "none";
  state._transcodeStartOffset = 0;
  state._transcodeDuration = 0;
  state._activeTranscodeBaseUrl = "";
  setCinemaBuffering(true, "Loading stream...");

  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }

  state.currentStreamUrl = s.link;
  const prevBtn = document.getElementById("prevEpBtn");
  const nextBtn = document.getElementById("nextEpBtn");
  const autoBtn = document.getElementById("autoNextToggleBtn");
  const topEpBtn = document.getElementById("topEpisodesBtn");
  const botEpBtn = document.getElementById("bottomEpisodesBtn");
  const hasQueue = state.episodeQueue.length > 1 && state.episodeIndex >= 0;
  if (prevBtn) prevBtn.style.display = hasQueue && state.episodeIndex > 0 ? "inline-flex" : "none";
  if (nextBtn) nextBtn.style.display = hasQueue && state.episodeIndex + 1 < state.episodeQueue.length ? "inline-flex" : "none";
  if (autoBtn) { autoBtn.style.display = hasQueue ? "inline-flex" : "none"; autoBtn.classList.toggle("active", state.autoNext); }
  if (topEpBtn) topEpBtn.style.display = hasQueue ? "inline-flex" : "none";
  if (botEpBtn) botEpBtn.style.display = hasQueue ? "inline-flex" : "none";
  bindCinemaPlayerEvents();
  pokePlayerHud();
  video.onended = () => {
    if (state.autoNext && state.episodeQueue.length > 1 && state.episodeIndex >= 0 && state.episodeIndex + 1 < state.episodeQueue.length) {
      showToast("Playing next episode...");
      playAdjacentEpisode(1);
    }
  };
  clearTimeout(state.playerFallbackTimer);
  video.onerror = null;
  video.onloadedmetadata = null;
  video.onloadeddata = null;

  const proxied = (s.alreadyProxied || String(s.link || "").startsWith("/api/")) ? s.link : proxyUrl(s.link, s.headers || {});
  const isHls = Boolean(s.is_hls) || s.link.toLowerCase().includes(".m3u8") || (s.type || "").toLowerCase() === "m3u8";
  const isTranscode = Boolean(s.is_transcode) || proxied.includes("transcode=1");
  const serverLabel = s.server || `Server ${index + 1}`;
  let failedOnce = false;

  const handlePlaybackFailure = (reason) => {
    if (failedOnce) return;
    setCinemaBuffering(false);
    failedOnce = true;
    clearTimeout(state.playerFallbackTimer);
    // Auto-transcode unsupported MKV/HEVC proxy streams to H.264+AAC MP4 before giving up
    if (!isHls && !isTranscode && proxied.startsWith("/api/proxy") && !s._triedAutoTranscode) {
      s._triedAutoTranscode = true;
      const tcUrl = _withTranscodeStart(proxied, 0);
      showToast("Switching to Browser Compatible (MP4) mode...");
      state.playerStreams[index] = {
        ...s,
        server: `Browser Compatible (MP4) • ${serverLabel}`,
        link: tcUrl,
        is_transcode: true,
        alreadyProxied: true,
        _triedAutoTranscode: true,
      };
      playStreamIndex(index);
      return;
    }
    if (index + 1 < state.playerStreams.length) {
      showToast(`${serverLabel} unsupported — switching to next server...`);
      const selEl = document.getElementById("playerServerSelect");
      if (selEl) selEl.value = String(index + 1);
      playStreamIndex(index + 1);
    } else {
      const dlTarget = typeof _buildDownloadHref === "function" ? _buildDownloadHref(s, state.playerMeta?.title || "video", s.headers || {}) : s.link;
      errEl.innerHTML = `
        <span>${escapeHtml(reason || "This stream format (e.g. MKV / HEVC / GDrive download-only) cannot be decoded natively in the browser.")}</span>
        <div class="player-error-actions">
          <button class="ghost-btn" onclick="copyCurrentStreamUrl()">Copy URL (VLC / MPV)</button>
          <a class="primary-btn" href="${escapeHtml(dlTarget)}" download style="text-decoration:none;">Open / Download</a>
        </div>`;
      errEl.style.display = "flex";
    }
  };

  const resumeAt = Number(state.playerMeta?.startSec || 0);

  if (isHls && window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({ enableWorker: true });
    state.hls = hls;
    const qSel = document.getElementById("playerQualitySelect");
    const aSel = document.getElementById("playerAudioSelect");
    if (qSel) qSel.style.display = "none";
    if (aSel) aSel.style.display = "none";

    hls.loadSource(proxied);
    hls.attachMedia(video);
    hls.on(window.Hls.Events.MANIFEST_PARSED, (_, data) => {
      clearTimeout(state.playerFallbackTimer);
      const levels = hls.levels || data?.levels || [];
      if (qSel && levels.length > 1) {
        qSel.style.display = "inline-block";
        qSel.innerHTML = `<option value="-1">Auto</option>` + levels
          .map((lv, idx) => `<option value="${idx}">${lv.height ? lv.height + "p" : Math.round((lv.bitrate || 0) / 1000) + "k"}</option>`)
          .join("");
        qSel.value = "-1";
      }
      refreshHlsAudioTracks(hls);
    });
    hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, () => refreshHlsAudioTracks(hls));
    hls.on(window.Hls.Events.ERROR, (_, data) => {
      if (data.fatal) handlePlaybackFailure("HLS stream failed to load on this server.");
    });
  } else {
    if (isTranscode) {
      state._activeTranscodeBaseUrl = proxied;
      const startFrom = resumeAt > 3 ? resumeAt : 0;
      state._transcodeStartOffset = startFrom;
      video.src = _withTranscodeStart(proxied, startFrom);
      const probeQuery = s.token
        ? `/api/probe-duration?t=${encodeURIComponent(s.token)}`
        : proxied.replace("/api/proxy?", "/api/probe-duration?");
      if (probeQuery.startsWith("/api/probe-duration")) {
        api(probeQuery)
          .then((d) => {
            if (d?.duration > 0 && state._activeTranscodeBaseUrl === proxied) {
              state._transcodeDuration = d.duration;
            }
          })
          .catch(() => {});
      }
    } else {
      video.src = proxied;
    }

    video.onloadedmetadata = () => {
      clearTimeout(state.playerFallbackTimer);
    };
    video.onloadeddata = () => {
      // Detect audio-only black-screen HEVC playback in browsers that accept MKV container but lack HEVC decoder
      if (!isTranscode && video.videoWidth === 0 && state.playerMeta?.mediaType !== "audio") {
        handlePlaybackFailure("Video codec (HEVC/H.265) not supported natively — transcoding...");
      }
    };
    video.onerror = () => handlePlaybackFailure(
      /download\s*only|gdrive/i.test(serverLabel)
        ? `${serverLabel} is a download-only link and cannot stream directly in the browser.`
        : "This video format or source could not be played in the browser."
    );
    if (index + 1 < state.playerStreams.length || (!isTranscode && proxied.startsWith("/api/proxy"))) {
      state.playerFallbackTimer = setTimeout(() => {
        if (video.readyState < 1) handlePlaybackFailure("Stream timed out.");
      }, isTranscode ? 22000 : 12000);
    }
  }

  if (!isTranscode && resumeAt > 3) {
    const onMeta = () => {
      if (video.duration && isFinite(video.duration) && resumeAt < video.duration - 5) video.currentTime = resumeAt;
      video.removeEventListener("loadedmetadata", onMeta);
    };
    video.addEventListener("loadedmetadata", onMeta);
  }
  video.play().catch((err) => {
    if (err && err.name === "NotSupportedError") {
      handlePlaybackFailure("Browser does not support this stream format.");
    }
  });
  clearInterval(state.historyTimer);
  state.historyTimer = setInterval(() => savePlaybackHistory(s.link), 10000);
  savePlaybackHistory(s.link);
}

function switchPlayerStream(val) {
  playStreamIndex(Number(val));
}

function savePlaybackHistory(streamUrl) {
  const video = document.getElementById("videoPlayer");
  if (!state.playerMeta) return;
  const curPos = (state._transcodeStartOffset || 0) + (video.currentTime || 0);
  const rawDur = state._transcodeDuration || (isFinite(video.duration) ? video.duration : 0);
  api("/api/history", {
    method: "POST",
    body: JSON.stringify({
      item_key: state.playerMeta.meta_link || streamUrl,
      title: state.playerMeta.title,
      subtitle: state.playerMeta.subtitle || "",
      poster: state.playerMeta.poster || "",
      stream_url: streamUrl,
      media_type: state.playerMeta.mediaType || "movie",
      provider_url: state.playerMeta.provider_url || "",
      scraper_value: state.playerMeta.scraper_value || "",
      meta_link: state.playerMeta.meta_link || "",
      position_sec: curPos,
      duration_sec: rawDur,
    }),
  }).catch(() => {});
}

function closePlayer() {
  const video = document.getElementById("videoPlayer");
  clearInterval(state.historyTimer);
  clearTimeout(state.playerFallbackTimer);
  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }
  video.pause();
  video.removeAttribute("src");
  video.load();
  clearSubtitles(true);
  document.getElementById("subtitlePanel").style.display = "none";
  const epDr = document.getElementById("playerEpisodesDrawer");
  if (epDr) epDr.style.display = "none";
  clearTimeout(state.hudHideTimer);
  setCinemaBuffering(false);
  document.getElementById("playerModal").style.display = "none";
  document.body.style.overflow = "";
}

// ── History & Bookmarks Tab ─────────────────────────────────────────────────

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(rem).padStart(2, "0")}s`;
  return `${rem}s`;
}

function renderHistoryCard(h) {
  const title = cleanText(h.title || "Untitled");
  const initial = (title.trim()[0] || "M").toUpperCase();
  const pos = Number(h.position_sec || 0);
  const dur = Number(h.duration_sec || 0);
  const pct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : (pos > 0 ? 12 : 0);
  const timeText = dur > 0 ? `${formatDuration(pos)} / ${formatDuration(dur)} (${pct}%)` : `${formatDuration(pos)} watched`;
  const hasDetail = Boolean(h.meta_link && h.provider_url && h.scraper_value);
  const resumeCall = `openPlayer(${safeJsonAttr(title)}, ${safeJsonAttr(cleanText(h.subtitle || ""))}, ${safeJsonAttr([{link: h.stream_url, server: "Resume", headers: {}}])}, ${safeJsonAttr(h.media_type || "movie")}, ${safeJsonAttr({startSec: pos, poster: h.poster || "", provider_url: h.provider_url || "", scraper_value: h.scraper_value || "", meta_link: h.meta_link || ""})})`;
  const detailCall = hasDetail
    ? `openMovieDetail(${safeJsonAttr({title, image: h.poster || "", link: h.meta_link, providerUrl: h.provider_url, scraperValue: h.scraper_value})})`
    : "";

  return `<div class="history-card" tabindex="0">
    <div class="history-thumb-wrap" onclick='${resumeCall}'>
      <div class="history-thumb-fallback">${escapeHtml(initial)}</div>
      ${h.poster ? `<img class="history-thumb" loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(h.poster)}" alt="${escapeHtml(title)}" onerror="this.remove()" />` : ""}
      <div class="history-thumb-progress"><div style="width:${pct}%"></div></div>
    </div>
    <div class="history-body">
      <div>
        <div class="history-top">
          <div class="history-title">${escapeHtml(title)}</div>
          <button class="icon-btn" title="Remove from history" style="padding:4px 6px;" onclick="removeHistoryItem(${h.id})"><svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
        <div class="history-meta">
          <span class="badge" style="margin-left:0;">${escapeHtml((h.media_type || "movie").toUpperCase())}</span>
          <span>${escapeHtml(timeText)}</span>
        </div>
      </div>
      <div class="history-actions">
        <button class="primary-btn" onclick='${resumeCall}'>${ICON_PLAY}<span>Resume</span></button>
        ${hasDetail ? `<button class="ghost-btn" onclick='${detailCall}'>Details</button>` : ""}
      </div>
    </div>
  </div>`;
}

function setHistoryFilter(type, btn) {
  state.historyFilter = type;
  document.querySelectorAll("#historyFilterChips .chip").forEach((c) => c.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderHistoryView();
}

function renderHistoryView() {
  const hEl = document.getElementById("historyList");
  const q = (document.getElementById("historySearchInput")?.value || "").trim().toLowerCase();
  const filtered = (state.historyItems || []).filter((h) => {
    const typeOk = state.historyFilter === "all" || String(h.media_type || "").toLowerCase() === state.historyFilter;
    const qOk = !q || cleanText(h.title || "").toLowerCase().includes(q);
    return typeOk && qOk;
  });
  hEl.innerHTML = filtered.length
    ? filtered.map(renderHistoryCard).join("")
    : `<div class="empty-state">No matching watch history found.</div>`;
}

async function removeHistoryItem(id) {
  await api(`/api/history?id=${id}`, { method: "DELETE" });
  state.historyItems = state.historyItems.filter((h) => h.id !== id);
  renderHistoryView();
  showToast("Removed from history");
}

async function loadHistoryAndBookmarks() {
  const hEl = document.getElementById("historyList");
  const bEl = document.getElementById("bookmarksGrid");
  try {
    const [{ history }, { bookmarks }] = await Promise.all([api("/api/history"), api("/api/bookmarks")]);
    state.historyItems = history || [];
    renderHistoryView();

    bEl.innerHTML = bookmarks.length
      ? bookmarks
          .map((b, idx) =>
            renderPosterCard(
              { title: b.title, image: b.poster, link: b.meta_link },
              b.provider_url,
              b.scraper_value,
              { categoryTitle: "", sourceView: "bookmarks", index: idx }
            )
          )
          .join("")
      : `<div class="empty-state">No saved bookmarks yet. Open any movie or series and click Bookmark to save it here.</div>`;
  } catch (err) {
    hEl.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

async function clearAllHistory() {
  await api("/api/history", { method: "DELETE" });
  showToast("Watch history cleared");
  loadHistoryAndBookmarks();
}

// ── Settings Tab (Providers, Extensions, DNS) ───────────────────────────────

async function loadSettingsTab() {
  const [, , stats] = await Promise.all([
    loadDnsSettings(),
    api("/api/settings").then(({ settings }) => {
      state.settings = settings;
      applyTheme(settings.theme || "amoled");
      applyDeviceMode(settings.tv_mode || "auto");
      document.getElementById("preferH264Toggle").checked = settings.prefer_h264 !== "false";
    }),
    api("/api/stats").catch(() => null),
  ]);
  const histMetaEl = document.getElementById("settingsHistoryMeta");
  if (histMetaEl && stats) {
    histMetaEl.textContent = `${stats.history || 0} watched • ${stats.bookmarks || 0} bookmarks`;
  }
}

async function savePlaybackPref() {
  const checked = document.getElementById("preferH264Toggle").checked;
  await api("/api/settings", { method: "POST", body: JSON.stringify({ prefer_h264: String(checked) }) });
  showToast("Playback preference saved");
}

function openAddProviderModal(defaultType = "") {
  const sel = document.getElementById("provType");
  if (sel && defaultType) sel.value = defaultType;
  document.getElementById("addProviderModal").style.display = "flex";
}
function closeAddProviderModal() {
  document.getElementById("addProviderModal").style.display = "none";
}

async function submitNewProvider() {
  const type = document.getElementById("provType").value;
  const name = document.getElementById("provName").value.trim();
  const url = document.getElementById("provUrl").value.trim();
  const user_agent = document.getElementById("provUa").value.trim();
  const fileInput = document.getElementById("provM3uFile");
  if (fileInput && fileInput.files && fileInput.files.length) {
    const fd = new FormData();
    fd.append("file", fileInput.files[0]);
    if (name) fd.append("name", name);
    try {
      const resp = await fetch("/api/providers/upload-m3u", { method: "POST", credentials: "same-origin", headers: { "X-Client-Id": getBrowserClientId() }, body: fd });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || "Upload failed");
      fileInput.value = "";
      closeAddProviderModal();
      showToast("M3U file uploaded!");
      if (state.currentTab === "settings") loadSettingsTab();
      else loadHome(true);
    } catch (err) {
      showToast(err.message);
    }
    return;
  }
  if (!url) return showToast("Please enter a Provider URL or choose an M3U file");
  try {
    const res = await api("/api/providers", { method: "POST", body: JSON.stringify({ name, url, type, user_agent }) });
    if (type === "VEGA" && (state.currentTab === "extensions" || !state.settings?.selected_vega_provider)) {
      await api("/api/settings", { method: "POST", body: JSON.stringify({ selected_vega_provider: res?.provider?.url || url }) }).catch(() => {});
    }
    closeAddProviderModal();
    document.getElementById("provName").value = "";
    document.getElementById("provUrl").value = "";
    clearClientContentCache();
    showToast("Provider saved!");
    if (state.currentTab === "extensions") loadExtensionsPage(true);
    else if (state.currentTab === "settings") loadSettingsTab();
    else loadHome(true);
  } catch (err) {
    showToast(err.message);
  }
}

const ICON_CLOUD_INSTALL = '<svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 13v8l-3-3m3 3 3-3"/><path d="M20 16.58A5 5 0 0 0 18 7h-1.26A8 8 0 1 0 4 15.25"/></svg>';
const ICON_CHECK_CIRCLE = '<svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

function _extCardHtml(e, sourceLabel) {
  const typeLabel = cleanText(e.type || "global").replace(/\b\w/g, (c) => c.toUpperCase());
  const btnCls = e.installed ? "ext-action-btn installed" : "ext-action-btn";
  const btnIcon = e.installed ? ICON_CHECK_CIRCLE : ICON_CLOUD_INSTALL;
  const btnLabel = e.installed ? "Installed" : "Install";
  return `<div class="ext-card${e.installed ? " is-installed" : ""}">
    <div class="ext-row-left">
      ${renderExtensionIcon(e, "md")}
      <div class="ext-card-info">
        <div class="ext-card-title">${escapeHtml(cleanText(e.display_name || e.value))}</div>
        <div class="ext-card-meta">
          <span class="ext-pill">v${escapeHtml(e.version || "1.0")}</span>
          <span class="ext-pill">${escapeHtml(typeLabel)}</span>
          ${sourceLabel ? `<span class="ext-pill">${escapeHtml(sourceLabel)}</span>` : ""}
        </div>
      </div>
    </div>
    <button class="${btnCls}" title="${e.installed ? "Click to uninstall" : "Install extension"}" onclick='toggleExtension(${safeJsonAttr(e.value)}, ${!e.installed}, ${safeJsonAttr(e.display_name)})'>
      ${btnIcon}<span>${btnLabel}</span>
    </button>
  </div>`;
}

async function selectExtProviderSource(providerUrl) {
  if (!providerUrl) return;
  await api("/api/settings", { method: "POST", body: JSON.stringify({ selected_vega_provider: providerUrl }) });
  state.settings.selected_vega_provider = providerUrl;
  clearClientContentCache();
  await loadExtensionsPage(false);
  loadHeaderExtensions(false);
}

async function loadExtensionsPage(force = false) {
  const srcSel = document.getElementById("extSourceSelect");
  const instSec = document.getElementById("extInstalledSection");
  const instGrid = document.getElementById("extPageInstalledGrid");
  const instCountEl = document.getElementById("extPageInstalledCount");
  const availGrid = document.getElementById("extPageAvailableGrid");
  const availCountEl = document.getElementById("extPageAvailableCount");
  if (!availGrid) return;

  availGrid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">Loading providers...</div>`;
  try {
    const data = await api(`/api/extensions${force ? "?refresh=1" : ""}`);
    const providers = data.providers || [];
    const activeUrl = data.provider_url || "";
    if (srcSel) {
      srcSel.innerHTML = providers.length
        ? providers.map((p) => `<option value="${escapeHtml(p.url)}">${escapeHtml(cleanText(p.name || p.url))}</option>`).join("")
        : `<option value="">No provider source added</option>`;
      if (activeUrl) srcSel.value = activeUrl;
    }

    const activeProv = providers.find((p) => p.url === activeUrl) || providers[0];
    const sourceLabel = cleanText(activeProv?.name || "Vega-Org");
    const allExts = (data.extensions || []).filter((e) => !e.disabled);
    const installed = allExts.filter((e) => e.installed);
    const available = allExts.filter((e) => !e.installed);

    if (instCountEl) instCountEl.textContent = String(installed.length);
    if (availCountEl) availCountEl.textContent = String(available.length);

    if (!activeUrl) {
      if (instSec) instSec.style.display = "none";
      availGrid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">Click the + button above to add a Vega provider source.</div>`;
      return;
    }
    if (data.error && !allExts.length) {
      if (instSec) instSec.style.display = "none";
      availGrid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">Failed to load extensions: ${escapeHtml(data.error)}</div>`;
      return;
    }

    if (instSec && instGrid) {
      instSec.style.display = installed.length ? "block" : "none";
      instGrid.innerHTML = installed.map((e) => _extCardHtml(e, sourceLabel)).join("");
    }
    availGrid.innerHTML = available.length
      ? available.map((e) => _extCardHtml(e, sourceLabel)).join("")
      : `<div class="empty-state" style="grid-column:1 / -1;">All available extensions from this source are installed.</div>`;
  } catch (err) {
    if (instSec) instSec.style.display = "none";
    availGrid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">${escapeHtml(err.message)}</div>`;
  }
}

async function toggleExtension(value, install, displayName) {
  await api("/api/extensions", { method: "POST", body: JSON.stringify({ value, installed: install, display_name: displayName }) });
  clearClientContentCache();
  showToast(install ? `Installed ${displayName}` : `Removed ${displayName}`);
  loadExtensionsPage(false);
  loadHeaderExtensions(false);
}

const ICON_DNS_CHECK = '<svg class="svg-icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

async function loadDnsSettings() {
  const data = await api("/api/dns");
  const list = document.getElementById("dnsModesList");
  document.getElementById("customDohRow").style.display = data.mode === "custom" ? "flex" : "none";
  document.getElementById("customDohInput").value = data.custom_url || "";

  list.innerHTML = data.modes
    .map((m) => {
      const active = m.key === data.mode;
      return `<button type="button" class="apple-inset-row apple-inset-action ${active ? "is-selected" : ""}" onclick='selectDnsMode(${safeJsonAttr(m.key)})'>
        <div class="row-info">
          <div class="row-title">${escapeHtml(cleanText(m.title))} <span class="badge">${escapeHtml(m.badge)}</span></div>
          <div class="row-sub">${escapeHtml(m.subtitle)}</div>
        </div>
        <span class="apple-dns-check" aria-hidden="true">${active ? ICON_DNS_CHECK : ""}</span>
      </button>`;
    })
    .join("");
  testActiveDns();
}

async function selectDnsMode(mode) {
  await api("/api/dns", { method: "POST", body: JSON.stringify({ mode }) });
  loadDnsSettings();
}

async function saveCustomDoh() {
  const custom_url = document.getElementById("customDohInput").value.trim();
  await api("/api/dns", { method: "POST", body: JSON.stringify({ mode: "custom", custom_url }) });
  showToast("Custom DoH URL saved");
  testActiveDns();
}

async function testActiveDns() {
  const el = document.getElementById("dnsStatusText");
  el.dataset.status = "testing";
  el.textContent = "Testing DNS resolver...";
  try {
    const res = await api("/api/dns/test", { method: "POST", body: JSON.stringify({}) });
    el.dataset.status = res.success ? "ok" : "error";
    el.textContent = res.success ? `Active Resolver: Resolving in ${res.latency_ms}ms` : res.message || "Resolver unreachable (falling back to System DNS)";
  } catch {
    el.dataset.status = "error";
    el.textContent = "DNS test failed";
  }
}

// ── Keyboard & TV Remote Controls ───────────────────────────────────────────

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" || e.key === "Backspace") {
    if (document.activeElement && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    if (document.getElementById("navExtMenu")?.style.display !== "none") {
      e.preventDefault();
      closeHeaderExtMenu();
    } else if (document.getElementById("episodePreviewModal")?.style.display !== "none") {
      e.preventDefault();
      closeEpisodePreview();
    } else if (document.getElementById("downloadModal")?.style.display !== "none") {
      e.preventDefault();
      closeDownloadBox();
    } else if (document.getElementById("playerModal").style.display !== "none") {
      e.preventDefault();
      closePlayer();
    } else if (state.currentTab === "detail") {
      e.preventDefault();
      closeDetailModal();
    } else if (document.getElementById("addProviderModal").style.display !== "none") {
      e.preventDefault();
      closeAddProviderModal();
    }
  } else if (document.getElementById("playerModal").style.display !== "none") {
    const video = document.getElementById("videoPlayer");
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seekPlayer(10);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekPlayer(-10);
    } else if (e.key === " ") {
      e.preventDefault();
      video.paused ? video.play() : video.pause();
    }
  }
});

// ── Bootstrap ───────────────────────────────────────────────────────────────

(async function init() {
  try {
    try {
      const cachedMode = localStorage.getItem("iptvmine_device_mode");
      if (cachedMode) applyDeviceMode(cachedMode);
    } catch {}
    const { settings } = await api("/api/settings");
    state.settings = settings;
    applyTheme(settings.theme || "amoled");
    applyDeviceMode(settings.tv_mode || "auto");
  } catch {}
  await Promise.all([refreshAuthState(), loadHeaderExtensions()]);
  const startTab = window.__INITIAL_TAB__ || tabFromPath(window.location.pathname);
  navigate(startTab, false);
})();

// ── Pro Player Controls & Backup / Restore ──────────────────────────────────
function seekPlayer(deltaSec) {
  const v = document.getElementById("videoPlayer");
  if (!v) return;
  const curSrc = v.currentSrc || v.src || "";

  // Handle ffmpeg transcoded pipe streams via server-side ?start= seeking
  if (curSrc.includes("transcode=1") || state._activeTranscodeBaseUrl) {
    const baseOffset = Number(state._transcodeStartOffset || 0);
    const maxDur = Number(state._transcodeDuration || 0);
    const rawTarget = Math.max(0, Math.floor(baseOffset + (v.currentTime || 0) + deltaSec));
    const targetSec = maxDur > 0 ? Math.min(Math.max(0, Math.floor(maxDur - 2)), rawTarget) : rawTarget;
    if (typeof seekTranscodeStream === "function") {
      seekTranscodeStream(targetSec);
    } else {
      state._transcodeStartOffset = targetSec;
      const u = new URL(curSrc, window.location.origin);
      u.searchParams.set("start", String(targetSec));
      setCinemaBuffering(true, `Seeking to ${_fmtPlayerClock(targetSec)}...`);
      v.src = u.pathname + u.search;
      v.play().catch(() => {});
    }
    pokePlayerHud();
    return;
  }

  // Live / non-seekable stream guard (prevents browser from restarting at 0:00)
  const hasSeekable = v.seekable && v.seekable.length > 0;
  if (!isFinite(v.duration) && !hasSeekable) {
    showToast("Seeking is not supported on this live stream");
    return;
  }

  const minT = hasSeekable ? v.seekable.start(0) : 0;
  const maxT = isFinite(v.duration) && v.duration > 0
    ? Math.max(minT, v.duration - 0.5)
    : (hasSeekable ? v.seekable.end(v.seekable.length - 1) : 0);

  if (maxT <= minT) {
    showToast("Stream is still buffering — try seeking in a moment");
    return;
  }

  const nextTime = Math.max(minT, Math.min(maxT, (v.currentTime || 0) + deltaSec));
  if (typeof v.fastSeek === "function" && Math.abs(deltaSec) >= 10 && !state.hls) {
    try { v.currentTime = nextTime; } catch { v.fastSeek(nextTime); }
  } else {
    v.currentTime = nextTime;
  }
  pokePlayerHud();
}

function setPlayerSpeed(rate) {
  const v = document.getElementById("videoPlayer");
  if (v) v.playbackRate = Number(rate) || 1;
}

async function togglePiP() {
  const v = document.getElementById("videoPlayer");
  if (!v || !document.pictureInPictureEnabled) return showToast("Picture-in-Picture not supported in this browser");
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await v.requestPictureInPicture();
  } catch (err) {
    showToast("PiP unavailable right now");
  }
}

function toggleFullscreen() {
  const stage = document.getElementById("playerModal");
  if (!document.fullscreenElement) stage.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
}

async function exportBackup() {
  try {
    const data = await api("/api/backup/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "iptvmine-web-backup.json";
    a.click();
    showToast("Backup exported!");
  } catch (err) {
    showToast(err.message);
  }
}

async function importBackupFile(input) {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const res = await api("/api/backup/import", { method: "POST", body: JSON.stringify(data) });
    showToast(`Restored ${res.imported?.providers || 0} providers & ${res.imported?.favorites || 0} favorites!`);
    loadSettingsTab();
  } catch (err) {
    showToast("Invalid backup JSON: " + err.message);
  } finally {
    input.value = "";
  }
}

