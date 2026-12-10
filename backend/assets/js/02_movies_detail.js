// ── Dedicated Movie / Series Detail Page & Download System ──────────────────

let _detailReqSeq = 0;

function _cleanCardTitle(raw) {
  return cleanText(raw || "")
    .replace(/\b(DS4K|WEB-DL|WEBRip|HDRip|HQ-HDTC|HDTC|BluRay|1080p|720p|480p|2160p|4K|Dual Audio|Hindi|Tamil|Telugu|Marathi|English|\[.*?\]|\|.*$).*$/i, "")
    .replace(/[\s•–—-]+$/, "")
    .trim() || cleanText(raw || "");
}

async function openMovieDetail(item, forceRefresh = false) {
  const detailSeq = ++_detailReqSeq;
  if (state.currentTab && state.currentTab !== "detail") {
    state.detailBackTab = state.currentTab;
  }
  state.currentDetail = { ...item, meta: null };
  try {
    sessionStorage.setItem("iptvmine_last_detail", JSON.stringify({
      title: item.title || "",
      image: item.image || "",
      link: item.link || "",
      imdbId: item.imdbId || "",
      type: item.type || "",
      year: item.year || "",
      providerUrl: item.providerUrl || "",
      scraperValue: item.scraperValue || "",
    }));
  } catch {}
  state.currentDetailEpisodes = [];
  closeDownloadBox();
  navigate("detail", true);
  window.scrollTo(0, 0);

  document.getElementById("detailTitle").textContent = cleanText(item.title || "Loading...");
  document.title = `${cleanText(item.title || "Details")} — IPTVMine Pro`;
  const posterEl = document.getElementById("detailPoster");
  if (item.image) { posterEl.style.display = "block"; posterEl.src = item.image; }
  else { posterEl.style.display = "none"; posterEl.removeAttribute("src"); }
  document.getElementById("detailSynopsis").innerHTML = `
    <span class="skel skel-line"></span>
    <span class="skel skel-line"></span>
    <span class="skel skel-line short"></span>`;
  document.getElementById("detailBadges").innerHTML = `
    <span class="skel skel-pill"></span>
    <span class="skel skel-pill" style="width:64px;"></span>
    <span class="skel skel-pill" style="width:74px;"></span>`;
  const genresEl = document.getElementById("detailGenres");
  if (genresEl) genresEl.innerHTML = `<span class="skel skel-pill" style="width:68px;"></span><span class="skel skel-pill" style="width:76px;"></span>`;
  const castEl = document.getElementById("detailCast");
  if (castEl) { castEl.style.display = "none"; castEl.textContent = ""; }
  const creatorsEl = document.getElementById("detailCreators");
  if (creatorsEl) { creatorsEl.style.display = "none"; creatorsEl.textContent = ""; }
  renderReleaseCountdown("", "");
  const galWrap = document.getElementById("detailGalleryWrap");
  const galGrid = document.getElementById("detailGalleryGrid");
  if (galWrap && galGrid) {
    galWrap.style.display = "block";
    galGrid.innerHTML = `<span class="skel skel-thumb"></span><span class="skel skel-thumb"></span><span class="skel skel-thumb"></span><span class="skel skel-thumb"></span>`;
  }
  const castWrap = document.getElementById("detailCastWrap");
  const castGrid = document.getElementById("detailCastGrid");
  if (castWrap && castGrid) {
    castWrap.style.display = "none";
    castGrid.innerHTML = "";
  }
  const crewWrap = document.getElementById("detailCrewWrap");
  const crewGrid = document.getElementById("detailCrewGrid");
  if (crewWrap && crewGrid) {
    crewWrap.style.display = "none";
    crewGrid.innerHTML = "";
  }
  const trWrap = document.getElementById("detailTrailerWrap");
  if (trWrap) trWrap.style.display = "none";
  const trPlayer = document.getElementById("detailTrailerPlayer");
  if (trPlayer) trPlayer.innerHTML = "";
  document.getElementById("detailServers").innerHTML = `
    <span class="skel skel-row"></span>
    <span class="skel skel-row"></span>
    <span class="skel skel-row"></span>`;
  document.getElementById("detailEpisodesWrap").style.display = "none";
  const epFilterEl = document.getElementById("detailEpisodeFilter");
  if (epFilterEl) epFilterEl.value = "";
  syncDetailBookmarkButton(item.link);

  try {
    let resolvedItem = { ...item };
    let meta = null;
    if (!resolvedItem.providerUrl || !resolvedItem.scraperValue) {
      const cp = new URLSearchParams({
        title: cleanText(resolvedItem.title || ""),
        imdb_id: resolvedItem.imdbId || "",
        type: resolvedItem.type || "movie",
        year: resolvedItem.year || "",
      });
      const cd = await api(`/api/movies/credit-detail?${cp.toString()}`);
      if (detailSeq !== _detailReqSeq) return;
      if (cd?.match && cd.match.link && cd.match.providerUrl && cd.match.scraperValue) {
        resolvedItem = { ...resolvedItem, ...cd.match };
        state.currentDetail = { ...resolvedItem, meta: null };
        syncDetailBookmarkButton(resolvedItem.link);
      } else {
        meta = cd?.meta || {};
      }
    }
    if (!meta) {
      const params = new URLSearchParams({
        provider_url: resolvedItem.providerUrl,
        scraper: resolvedItem.scraperValue,
        link: resolvedItem.link,
        title: cleanText(resolvedItem.title || ""),
      });
      if (forceRefresh) params.set("refresh", "1");
      const metaKey = `${resolvedItem.providerUrl}::${resolvedItem.scraperValue}::${resolvedItem.link}`;
      const metaHit = !forceRefresh ? uiCache.meta.get(metaKey) : null;
      const resp = (metaHit && Date.now() - metaHit.at < UI_CACHE_TTL_MS)
        ? { meta: metaHit.data }
        : await api(`/api/movies/meta?${params.toString()}`).then((d) => {
            if (d?.meta && (d.meta.title || (d.meta.linkList && d.meta.linkList.length))) {
              uiCache.meta.set(metaKey, { data: d.meta, at: Date.now() });
            }
            return d;
          });
      meta = resp?.meta || {};
    }
    if (detailSeq !== _detailReqSeq) return;
    item = resolvedItem;
    state.currentDetail.meta = meta || {};
    const cardClean = _cleanCardTitle(item.title || "");
    const metaClean = cleanText(meta.title || "").trim();
    const titlesDiffer = Boolean(cardClean && metaClean && !cardClean.toLowerCase().includes(metaClean.toLowerCase()) && !metaClean.toLowerCase().includes(cardClean.toLowerCase()));
    const displayTitle = titlesDiffer ? cardClean : (metaClean || cardClean || "Untitled");
    document.getElementById("detailTitle").textContent = displayTitle;
    document.title = `${displayTitle} — IPTVMine Pro`;
    // Keep the clicked card's poster so the image doesn't suddenly swap to an old IMDb working-title poster
    const finalPoster = item.image || meta.image || "";
    state.currentDetail.displayTitle = displayTitle;
    state.currentDetail.displayPoster = finalPoster;
    if (finalPoster) { posterEl.style.display = "block"; posterEl.src = finalPoster; }
    document.getElementById("detailSynopsis").textContent = cleanText(meta.synopsis || "No synopsis available.");
    const heroImg = meta.background || meta.image || item.image || "";
    const heroEl = document.getElementById("detailHero");
    if (heroImg) {
      heroEl.style.backgroundImage = `linear-gradient(180deg, rgba(12, 16, 22, 0.72), var(--surface)), url("${heroImg.replace(/"/g, "")}")`;
    } else {
      heroEl.style.backgroundImage = "";
    }

    const linkList = meta.linkList || [];
    const imdbBadge = meta.imdbRating
      ? `<span class="badge imdb-badge">${ICON_STAR}<span>IMDb ${escapeHtml(meta.imdbRating)} / 10</span></span>`
      : "";
    const akaBadge = titlesDiffer ? `<span class="badge">IMDb Title: ${escapeHtml(metaClean)}</span>` : "";
    document.getElementById("detailBadges").innerHTML = [
      imdbBadge,
      akaBadge,
      meta.year ? `<span class="badge">${escapeHtml(meta.year)}</span>` : "",
      meta.runtime ? `<span class="badge">${escapeHtml(meta.runtime)}</span>` : "",
      meta.type ? `<span class="badge">${escapeHtml(meta.type.toUpperCase())}</span>` : "",
      meta.imdbId ? `<span class="badge">${escapeHtml(meta.imdbId)}</span>` : "",
      item.scraperValue ? `<span class="badge">${escapeHtml(item.scraperValue)}</span>` : "",
      linkList.length ? `<span class="badge">${linkList.length} ${linkList.length === 1 ? "Source" : "Sources"}</span>` : "",
    ].join("");
    if (genresEl) {
      genresEl.innerHTML = (meta.genres || [])
        .map((g) => `<span class="genre-pill">${escapeHtml(g)}</span>`)
        .join("");
    }
    if (castEl && meta.cast && meta.cast.length) {
      castEl.textContent = `Stars: ${meta.cast.join(", ")}`;
      castEl.style.display = "block";
    }
    if (creatorsEl && meta.director && meta.director.length) {
      creatorsEl.textContent = `Creators / Director: ${meta.director.join(", ")}`;
      creatorsEl.style.display = "block";
    }
    renderReleaseCountdown(meta.releaseDate || "", meta.type || "");
    renderDetailCast(meta.castDetails || [], meta.cast || []);
    renderDetailCrew(meta.crewDetails || [], meta.director || []);
    renderDetailGallery(meta.screenshots || []);
    renderDetailTrailer(meta.trailerId || "", displayTitle, meta.year || "");

    const srvEl = document.getElementById("detailServers");
    if (!linkList.length) {
      srvEl.innerHTML = `<div class="empty-state">No servers listed for this title.</div>`;
    } else {
      const isSeries =
        String(meta.type || "").toLowerCase() === "series" ||
        linkList.some((s) => Boolean(s.episodesLink && String(s.episodesLink).trim())) ||
        linkList.some((s) => (s.directLinks || []).length > 1) ||
        linkList.some((s) => (s.directLinks || []).some((d) => /\b(ep(isode)?\s*\d+|s\d+e\d+)\b/i.test(d.title || "")));

      if (isSeries) {
        srvEl.innerHTML = `
          <div class="form-group" style="margin-bottom:0;">
            <label for="detailSeasonSelect">Select Season / Quality</label>
            <select id="detailSeasonSelect" class="text-input" onchange="renderSelectedSeason(Number(this.value))">
              ${linkList
                .map((srv, idx) => `<option value="${idx}">${escapeHtml(cleanText(srv.title || `Season ${idx + 1}`))}${srv.quality ? ` (${escapeHtml(srv.quality)})` : ""}</option>`)
                .join("")}
            </select>
          </div>`;
        renderSelectedSeason(0);
      } else {
        document.getElementById("detailEpisodesWrap").style.display = "none";
        const renderServerOptionRow = ({ rowTitle, quality, sizeText, subText, dlLink, dlTitle, mediaType, playOnclick, epsOnclick }) => {
          const subDisplay = subText || quality || "";
          return `<div class="list-row">
            <div class="row-info">
              <div class="row-title">${escapeHtml(rowTitle)} ${quality ? `<span class="badge">${escapeHtml(quality)}</span>` : ""} ${sizeText ? `<span class="badge">Size: ${escapeHtml(sizeText)}</span>` : ""}</div>
              <div class="row-sub">${escapeHtml(subDisplay)}</div>
            </div>
            <div class="row-actions">
              ${dlLink ? `<button class="ghost-btn" onclick='resolveForDownload(${safeJsonAttr(dlLink)}, ${safeJsonAttr(dlTitle)}, ${safeJsonAttr(mediaType)}, ${safeJsonAttr(sizeText)}, true)'>${ICON_DOWNLOAD}<span>Download</span></button>` : ""}
              ${playOnclick ? `<button class="primary-btn" onclick='${playOnclick}'>${ICON_PLAY}<span>Play</span></button>` : ""}
              ${epsOnclick ? `<button class="ghost-btn" onclick="${epsOnclick}">Episodes</button>` : ""}
            </div>
          </div>`;
        };
        srvEl.innerHTML = linkList
          .map((srv, idx) => {
            const dLinks = (srv.directLinks || []).filter((d) => d && d.link);
            if (dLinks.length > 1) {
              return dLinks
                .map((dl, di) => {
                  const rowTitle = cleanText(dl.title || srv.title || `Source ${di + 1}`);
                  const fullName = `${displayTitle} - ${rowTitle}`;
                  const qMeta = _parseQualityMeta(`${srv.title || ""} ${dl.title || ""}`, dl.quality || srv.quality || "");
                  const sizeText = _formatMirrorSize(dl, qMeta.sizeHint);
                  const mediaType = dl.type || meta.type || "movie";
                  return renderServerOptionRow({
                    rowTitle,
                    quality: cleanText(dl.quality || srv.quality || ""),
                    sizeText,
                    subText: cleanText(srv.title || ""),
                    dlLink: dl.link,
                    dlTitle: fullName,
                    mediaType,
                    playOnclick: `resolveDirectLink(${safeJsonAttr(dl.link)}, ${safeJsonAttr(fullName)}, ${safeJsonAttr(mediaType)})`,
                  });
                })
                .join("");
            }
            const hasDirect = dLinks.length > 0;
            const hasEps = Boolean(srv.episodesLink && String(srv.episodesLink).trim());
            const fullName = `${displayTitle} ${srv.quality || ""}`.trim();
            const qMeta = _parseQualityMeta(srv.title || "", dLinks[0]?.quality || srv.quality || "");
            const sizeText = _formatMirrorSize(dLinks[0] || srv, qMeta.sizeHint);
            const qLabel = cleanText(dLinks[0]?.quality || srv.quality || "");
            return renderServerOptionRow({
              rowTitle: cleanText(srv.title || `Server ${idx + 1}`),
              quality: qLabel,
              sizeText,
              subText: qLabel || (hasEps ? "Episode list" : ""),
              dlLink: hasDirect ? dLinks[0].link : "",
              dlTitle: fullName,
              mediaType: (hasDirect && dLinks[0].type) || meta.type || "movie",
              playOnclick: hasDirect ? `resolveAndPlayServer(${idx})` : "",
              epsOnclick: hasEps ? `loadServerEpisodes(${idx})` : "",
            });
          })
          .join("");
      }
    }
  } catch (err) {
    document.getElementById("detailSynopsis").textContent = `Error loading metadata: ${err.message}`;
    document.getElementById("detailServers").innerHTML = "";
  }
}

function goBackFromDetail() {
  navigate(state.detailBackTab || state.previousTab || "home", true);
}

function closeDetailModal() {
  if (state.currentTab === "detail") goBackFromDetail();
}

function refreshCurrentDetail() {
  if (!state.currentDetail) return;
  openMovieDetail(state.currentDetail, true);
}

function closeDownloadBox() {
  const box = document.getElementById("downloadModal");
  if (box) box.style.display = "none";
}
let _releaseCountdownTimer = null;
function renderReleaseCountdown(releaseDateStr, mediaType = "movie") {
  clearInterval(_releaseCountdownTimer);
  _releaseCountdownTimer = null;
  const box = document.getElementById("detailReleaseCountdown");
  if (!box) return;
  const raw = String(releaseDateStr || "").trim();
  if (!raw) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw;
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs) || targetMs <= Date.now()) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  const label = String(mediaType || "").toLowerCase() === "series" ? "Series Releases in" : "Movies Releases in";
  const dateLabel = new Date(targetMs).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, "0");

  const tick = () => {
    const diffSec = Math.floor((targetMs - Date.now()) / 1000);
    if (diffSec <= 0) {
      clearInterval(_releaseCountdownTimer);
      _releaseCountdownTimer = null;
      box.style.display = "none";
      box.innerHTML = "";
      return;
    }
    const days = Math.floor(diffSec / 86400);
    const hrs = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    const secs = diffSec % 60;
    box.innerHTML = `
      <div class="release-countdown-head">
        <span class="release-countdown-label">${escapeHtml(label)}</span>
        <span class="badge" style="margin-left:0;">${escapeHtml(dateLabel)}</span>
      </div>
      <div class="release-countdown-timer" aria-live="off">
        <div class="rc-unit"><span class="rc-num">${pad2(days)}</span><span class="rc-lbl">Days</span></div>
        <span class="rc-sep">:</span>
        <div class="rc-unit"><span class="rc-num">${pad2(hrs)}</span><span class="rc-lbl">Hrs</span></div>
        <span class="rc-sep">:</span>
        <div class="rc-unit"><span class="rc-num">${pad2(mins)}</span><span class="rc-lbl">Min</span></div>
        <span class="rc-sep">:</span>
        <div class="rc-unit"><span class="rc-num">${pad2(secs)}</span><span class="rc-lbl">Sec</span></div>
      </div>`;
  };

  box.style.display = "flex";
  tick();
  _releaseCountdownTimer = setInterval(tick, 1000);
}

function _renderPeopleGrid(wrapId, gridId, countId, list, fallbackNames = [], fallbackRole = "") {
  const wrap = document.getElementById(wrapId);
  const grid = document.getElementById(gridId);
  const countEl = document.getElementById(countId);
  if (!wrap || !grid) return;
  let items = Array.isArray(list) ? list.filter((c) => c && c.name) : [];
  if (!items.length && Array.isArray(fallbackNames) && fallbackNames.length) {
    items = fallbackNames.filter(Boolean).map((name) => ({ name: String(name), character: fallbackRole, image: "" }));
  }
  if (!items.length) {
    wrap.style.display = "none";
    grid.innerHTML = "";
    return;
  }
  if (countEl) countEl.textContent = String(items.length);
  wrap.style.display = "block";
  grid.innerHTML = items
    .map((c) => {
      const name = cleanText(c.name || "");
      const role = cleanText(c.character || "");
      const img = (c.image || "").trim();
      const words = name.split(/\s+/).filter(Boolean);
      const initials = (words.length >= 2 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
      const payload = safeJsonAttr({ name, role: role || "", image: img || "" });
      return `<div class="cast-card" role="button" tabindex="0" aria-label="${escapeHtml(name)}" onclick='openPersonPage(${payload})' onkeydown='if(event.key==="Enter"||event.key===" "){event.preventDefault();openPersonPage(${payload});}'>
        <div class="cast-photo-wrap">
          <div class="cast-fallback" aria-hidden="true">${escapeHtml(initials)}</div>
          ${img ? `<img class="cast-photo" loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(img)}" alt="${escapeHtml(name)}" onerror="this.remove()" />` : ""}
        </div>
        <div class="cast-meta">
          <div class="cast-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
          ${role ? `<div class="cast-role" title="${escapeHtml(role)}">${escapeHtml(role)}</div>` : ""}
        </div>
      </div>`;
    })
    .join("");
}

function renderDetailCast(castDetails, fallbackNames = []) {
  _renderPeopleGrid("detailCastWrap", "detailCastGrid", "detailCastCount", castDetails, fallbackNames, "");
}

function renderDetailCrew(crewDetails, fallbackDirectors = []) {
  _renderPeopleGrid("detailCrewWrap", "detailCrewGrid", "detailCrewCount", crewDetails, fallbackDirectors, "Director / Creator");
}

function scrollToCast() {
  const wrap = document.getElementById("detailCastWrap");
  if (wrap && wrap.style.display !== "none") {
    wrap.scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    showToast("No cast information available for this title");
  }
}

function scrollToCrew() {
  const wrap = document.getElementById("detailCrewWrap");
  if (wrap && wrap.style.display !== "none") {
    wrap.scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    showToast("No crew information available for this title");
  }
}

let _personReqSeq = 0;
async function openPersonPage(personOrName, role = "", image = "", pushUrl = true) {
  const info = typeof personOrName === "object" && personOrName ? personOrName : { name: personOrName, role, image };
  const name = cleanText(info.name || "").trim();
  if (!name) return;
  const seq = ++_personReqSeq;
  if (state.currentTab && state.currentTab !== "person") {
    state.personBackTab = state.currentTab;
    state.personDetailSnapshot = state.currentTab === "detail" && state.currentDetail ? { ...state.currentDetail } : null;
  }
  state.currentPerson = { name, role: info.role || "", image: info.image || "" };
  try { sessionStorage.setItem("iptvmine_last_person", JSON.stringify(state.currentPerson)); } catch {}
  navigate("person", pushUrl);
  window.scrollTo(0, 0);

  document.getElementById("personName").textContent = name;
  document.title = `${name} — IPTVMine Pro`;
  const photoEl = document.getElementById("personPhoto");
  if (info.image) { photoEl.style.display = "block"; photoEl.src = info.image; }
  else { photoEl.style.display = "none"; photoEl.removeAttribute("src"); }
  document.getElementById("personBadges").innerHTML = info.role ? `<span class="badge">${escapeHtml(info.role)}</span>` : "";
  document.getElementById("personBio").innerHTML = `<span class="skel skel-line"></span><span class="skel skel-line short"></span>`;
  document.getElementById("personCreditsCount").textContent = "0";
  document.getElementById("personCreditsGrid").innerHTML = '<div class="skeleton-card"></div>'.repeat(8);

  try {
    const params = new URLSearchParams({ name, role: info.role || "" });
    const { person } = await api(`/api/movies/person?${params.toString()}`);
    if (seq !== _personReqSeq) return;
    const p = person || {};
    const finalName = cleanText(p.name || name);
    document.getElementById("personName").textContent = finalName;
    document.title = `${finalName} — IPTVMine Pro`;
    const finalImg = p.image || info.image || "";
    if (finalImg) { photoEl.style.display = "block"; photoEl.src = finalImg; }
    document.getElementById("personBadges").innerHTML = [
      p.subtitle ? `<span class="badge">${escapeHtml(p.subtitle)}</span>` : "",
      p.born ? `<span class="badge">Born: ${escapeHtml(p.born)}</span>` : "",
      p.birthPlace ? `<span class="badge">${escapeHtml(p.birthPlace)}</span>` : "",
      p.imdbId ? `<span class="badge">${escapeHtml(p.imdbId)}</span>` : "",
    ].join("");
    document.getElementById("personBio").textContent = cleanText(p.bio || "No biography available.");

    const credits = p.credits || [];
    document.getElementById("personCreditsCount").textContent = String(credits.length);
    const grid = document.getElementById("personCreditsGrid");
    if (!credits.length) {
      grid.innerHTML = `<div class="empty-state">No movies or TV shows found for ${escapeHtml(finalName)}.</div>`;
      return;
    }
    grid.innerHTML = credits
      .map((c) => {
        const title = cleanText(c.title || "Untitled");
        const initial = (title.trim()[0] || "M").toUpperCase();
        const badge = [c.year, c.role || (c.type === "series" ? "Series" : "Movie")].filter(Boolean).join(" • ");
        const creditPayload = safeJsonAttr({
          title,
          image: c.poster || "",
          imdbId: c.imdbId || "",
          type: c.type || "movie",
          year: c.year || "",
          link: c.imdbId ? `imdb:${c.imdbId}` : `title:${title}`,
          providerUrl: "",
          scraperValue: "",
        });
        return `<div class="poster-card" role="button" tabindex="0" aria-label="${escapeHtml(title)}" onclick='openMovieDetail(${creditPayload})' onkeydown='if(event.key==="Enter"||event.key===" "){event.preventDefault();openMovieDetail(${creditPayload});}'>
          <div class="poster-media">
            <div class="poster-fallback" aria-hidden="true">${escapeHtml(initial)}</div>
            ${c.poster ? `<img class="poster-img" loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(c.poster)}" alt="${escapeHtml(title)}" onerror="this.remove()" />` : ""}
            <div class="poster-scrim" aria-hidden="true"></div>
            <div class="poster-hover-play" aria-hidden="true">${ICON_PLAY}</div>
            ${badge ? `<div class="poster-badge">${escapeHtml(badge)}</div>` : ""}
          </div>
          <div class="poster-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
        </div>`;
      })
      .join("");
  } catch (err) {
    if (seq !== _personReqSeq) return;
    document.getElementById("personBio").textContent = `Could not load profile: ${err.message}`;
    document.getElementById("personCreditsGrid").innerHTML = "";
  }
}

function goBackFromPerson() {
  if (state.personBackTab === "detail" && state.personDetailSnapshot && state.personDetailSnapshot.link) {
    openMovieDetail(state.personDetailSnapshot, false);
    return;
  }
  navigate(state.personBackTab || state.previousTab || "home", true);
}

function renderDetailGallery(shots) {
  const wrap = document.getElementById("detailGalleryWrap");
  const grid = document.getElementById("detailGalleryGrid");
  if (!wrap || !grid) return;
  const cleanShots = (shots || []).filter((u) => typeof u === "string" && u.startsWith("http"));
  if (!cleanShots.length) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";
  grid.innerHTML = cleanShots
    .map((u) => `<div class="gallery-thumb" tabindex="0" onclick='openLightbox(${safeJsonAttr(u)})'>
      <img loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(u)}" alt="Still" onerror="this.parentElement.remove()" />
    </div>`)
    .join("");
}

let _trailerReqSeq = 0;
function _mountYoutubeEmbed(player, ytLink, vid, title) {
  if (ytLink) ytLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`;
  player.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?rel=0&modestbranding=1" title="${escapeHtml(title)} Official Trailer" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
}

async function renderDetailTrailer(trailerId, title, year = "") {
  const wrap = document.getElementById("detailTrailerWrap");
  const player = document.getElementById("detailTrailerPlayer");
  const ytLink = document.getElementById("detailTrailerYoutubeLink");
  if (!wrap || !player) return;
  const cleanTitle = cleanText(title || "").replace(/\b(1080p|720p|480p|4k|web-dl|hdrip|hindi|dual audio).*$/i, "").trim();
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanTitle + " official trailer")}`;
  if (trailerId) {
    wrap.style.display = "block";
    _mountYoutubeEmbed(player, ytLink, trailerId, cleanTitle || "Official");
    return;
  }
  if (!cleanTitle) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";
  if (ytLink) ytLink.href = searchUrl;
  player.innerHTML = `<div class="trailer-fallback"><div class="spinner" style="width:26px;height:26px;border-width:3px;"></div><p class="muted" style="margin:10px 0 0;">Finding official YouTube trailer...</p></div>`;
  const seq = ++_trailerReqSeq;
  try {
    const res = await api(`/api/movies/trailer?title=${encodeURIComponent(cleanTitle)}&year=${encodeURIComponent(year || "")}`);
    if (seq !== _trailerReqSeq) return;
    if (res && res.trailerId) {
      if (state.currentDetail?.meta) {
        state.currentDetail.meta.trailerId = res.trailerId;
        const shots = Array.isArray(state.currentDetail.meta.screenshots) ? [...state.currentDetail.meta.screenshots] : [];
        if (shots.length < 4) {
          ["hqdefault.jpg", "1.jpg", "2.jpg", "3.jpg"].forEach((f) => {
            const u = `https://i.ytimg.com/vi/${encodeURIComponent(res.trailerId)}/${f}`;
            if (!shots.includes(u)) shots.push(u);
          });
          state.currentDetail.meta.screenshots = shots.slice(0, 8);
          renderDetailGallery(state.currentDetail.meta.screenshots);
        }
      }
      _mountYoutubeEmbed(player, ytLink, res.trailerId, cleanTitle);
    } else {
      player.innerHTML = `<div class="trailer-fallback">
        <p class="muted" style="margin:0 0 10px;">Trailer could not be auto-embedded for this title.</p>
        <a class="primary-btn" href="${escapeHtml(searchUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Watch Trailer on YouTube</a>
      </div>`;
    }
  } catch {
    if (seq !== _trailerReqSeq) return;
    player.innerHTML = `<div class="trailer-fallback">
      <p class="muted" style="margin:0 0 10px;">Trailer could not be auto-embedded right now.</p>
      <a class="primary-btn" href="${escapeHtml(searchUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Watch Trailer on YouTube</a>
    </div>`;
  }
}

function scrollToTrailer() {
  const wrap = document.getElementById("detailTrailerWrap");
  if (wrap && wrap.style.display !== "none") {
    wrap.scrollIntoView({ behavior: "smooth", block: "center" });
  } else {
    const t = cleanText(state.currentDetail?.meta?.title || state.currentDetail?.title || "");
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(t + " official trailer")}`, "_blank", "noopener");
  }
}

function openLightbox(url) {
  const modal = document.getElementById("lightboxModal");
  const img = document.getElementById("lightboxImg");
  if (!modal || !img) return;
  img.src = url;
  modal.style.display = "flex";
}

function closeLightbox() {
  const modal = document.getElementById("lightboxModal");
  if (modal) modal.style.display = "none";
}


function _extractEpisodeNum(title, fallbackIdx) {
  const m = String(title || "").match(/(?:episode|ep\.?|e)\s*0*(\d+)/i);
  return m ? Number(m[1]) : fallbackIdx + 1;
}

function _formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (!b || b <= 0) return "";
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
  if (b >= 1048576) return `${Math.round(b / 1048576)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}

function _cleanEpisodeDisplayTitle(rawTitle, epNum, officialTitle) {
  let base = cleanText(rawTitle || `Episode ${epNum}`).trim();
  // Strip noisy .mkv/.mp4 filenames if present
  const seM = base.match(/S0*(\d+)[ ._-]*E0*(\d+)/i);
  if (/\.(mkv|mp4|avi|webm)/i.test(base)) {
    base = seM ? `Episode ${Number(seM[2])} • S${String(Number(seM[1])).padStart(2, "0")}E${String(Number(seM[2])).padStart(2, "0")}` : `Episode ${epNum}`;
  }
  const off = cleanText(officialTitle || "").trim();
  const isGenericOfficial = !off || /^episode\s*\d+$/i.test(off);
  if (!isGenericOfficial && !base.toLowerCase().includes(off.toLowerCase())) {
    return `${base} — ${off}`;
  }
  return base;
}

function renderEpisodeRows(episodes, seasonLabel = "") {
  const meta = state.currentDetail?.meta || {};
  const epMetaMap = meta.episodeMeta || {};
  const fallbackShots = (meta.screenshots || []).filter((u) => typeof u === "string" && u.startsWith("http"));
  const fallbackBackdrop = meta.background || meta.image || state.currentDetail?.image || "";
  const sMatch = String(seasonLabel || "").match(/season\s*0*(\d+)|s0*(\d+)/i);
  const seasonNum = sMatch ? Number(sMatch[1] || sMatch[2]) : null;
  const showTitle = state.currentDetail?.displayTitle || cleanText(meta.title || state.currentDetail?.title || "");
  const perEpM = String(seasonLabel || "").match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)\s*(?:\/|\bper\b)\s*(?:ep|episode|e)\b/i);
  const perEpSizeHint = perEpM ? `${perEpM[1]} ${perEpM[2].toUpperCase()}` : "";
  const seasonQMatch = String(seasonLabel || "").match(/\b(2160p|4K|1080p|720p|480p|360p)\b/i);
  const seasonRes = seasonQMatch ? seasonQMatch[1].toUpperCase().replace("P", "p") : "";

  const normalized = episodes.map((ep, i) => {
    const rawTitle = cleanText(ep.title || `Episode ${i + 1}`);
    const epNum = _extractEpisodeNum(rawTitle, i);
    const official = (seasonNum && epMetaMap[`s${seasonNum}e${epNum}`]) || epMetaMap[`e${epNum}`] || null;
    const displayTitle = _cleanEpisodeDisplayTitle(rawTitle, epNum, official?.title || "");
    const thumb = official?.thumbnail || (fallbackShots.length ? fallbackShots[i % fallbackShots.length] : fallbackBackdrop);
    const qMeta = _parseQualityMeta(rawTitle, ep.quality || "");
    const sizeText = _formatMirrorSize(ep, qMeta.sizeHint || perEpSizeHint);
    const epResMatch = rawTitle.match(/\b(2160p|4K|1080p|720p|480p|360p)\b/i);
    const epQuality = cleanText(ep.quality || "") || (epResMatch ? epResMatch[1].toUpperCase().replace("P", "p") : seasonRes);
    const seasonText = cleanText(seasonLabel || "").replace(/\s*\(\d+\s*episodes\)/i, "").trim();
    return {
      epNum,
      epBadge: `E${String(epNum).padStart(2, "0")}`,
      title: displayTitle,
      overview: official?.overview || "",
      thumbnail: thumb || fallbackBackdrop || "",
      fallbackThumb: fallbackBackdrop || "",
      link: ep.link,
      size: ep.size || ep.size_bytes || 0,
      sizeText,
      quality: epQuality,
      type: ep.type || "series",
      sub: seasonText,
      fullTitle: `${showTitle} - ${displayTitle}`,
    };
  });

  normalized.sort((a, b) => a.epNum - b.epNum);
  state.currentDetailSeasonTitle = seasonLabel || "";
  state.currentDetailEpisodes = normalized.map((ep, idx) => ({ ...ep, idx }));
  state.episodeQueue = state.currentDetailEpisodes.map((ep) => ({
    link: ep.link,
    title: ep.fullTitle,
    sizeText: ep.sizeText || "",
    type: ep.type,
  }));
  const countEl = document.getElementById("detailEpisodeCount");
  if (countEl) countEl.textContent = String(state.currentDetailEpisodes.length);
  filterDetailEpisodes();
}

function openEpisodePreview(epIdx) {
  const ep = (state.currentDetailEpisodes || []).find((e) => e && e.idx === epIdx);
  const modal = document.getElementById("episodePreviewModal");
  const media = document.getElementById("epPreviewMedia");
  const titleEl = document.getElementById("epPreviewTitle");
  const ovEl = document.getElementById("epPreviewOverview");
  if (!ep || !modal || !media || !titleEl || !ovEl) return;

  const imgSrc = ep.thumbnail || ep.fallbackThumb || "";
  let imgEl = document.getElementById("epPreviewImg");
  if (!imgEl && imgSrc) {
    imgEl = document.createElement("img");
    imgEl.id = "epPreviewImg";
    imgEl.referrerPolicy = "no-referrer";
    imgEl.alt = "Episode Preview";
    imgEl.onerror = function () { fallbackEpisodeThumb(this); };
    media.prepend(imgEl);
  }
  if (imgEl) {
    if (imgSrc) {
      imgEl.dataset.fallback = ep.fallbackThumb || "";
      imgEl.src = imgSrc;
      imgEl.style.display = "block";
    } else {
      imgEl.removeAttribute("src");
      imgEl.style.display = "none";
    }
  }
  media.classList.toggle("no-img", !imgSrc);
  titleEl.textContent = ep.title || `Episode ${ep.epNum}`;
  ovEl.textContent = ep.overview || "No description available.";
  modal.style.display = "flex";
}

function closeEpisodePreview() {
  const modal = document.getElementById("episodePreviewModal");
  if (modal) modal.style.display = "none";
}

function fallbackEpisodeThumb(img) {
  const fb = img.dataset.fallback || "";
  if (fb && img.src !== fb) {
    img.dataset.fallback = "";
    img.src = fb;
  } else {
    img.remove();
  }
}

function filterDetailEpisodes() {
  const list = document.getElementById("detailEpisodes");
  const q = (document.getElementById("detailEpisodeFilter")?.value || "").trim().toLowerCase();
  const rows = (state.currentDetailEpisodes || []).filter((ep) => !q || ep.title.toLowerCase().includes(q) || (ep.overview || "").toLowerCase().includes(q));
  if (!rows.length) {
    list.innerHTML = `<div class="empty-state">No matching episodes found.</div>`;
    return;
  }
  list.innerHTML = rows
    .map((ep) => `<div class="list-row episode-row">
      <div class="episode-row-left" role="button" tabindex="0" onclick='state.episodeIndex=${ep.idx}; resolveDirectLink(${safeJsonAttr(ep.link)}, ${safeJsonAttr(ep.fullTitle)}, ${safeJsonAttr(ep.type)})' onkeydown='if(event.key==="Enter"||event.key===" "){event.preventDefault();state.episodeIndex=${ep.idx};resolveDirectLink(${safeJsonAttr(ep.link)}, ${safeJsonAttr(ep.fullTitle)}, ${safeJsonAttr(ep.type)});}'>
        <div class="episode-thumb-box">
          ${ep.thumbnail ? `<img class="episode-thumb-img" loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(ep.thumbnail)}" data-fallback="${escapeHtml(ep.fallbackThumb || "")}" alt="" onerror="fallbackEpisodeThumb(this)" />` : ""}
          <span class="episode-thumb-badge">${escapeHtml(ep.epBadge)}</span>
          <span class="episode-thumb-play" aria-hidden="true">${ICON_PLAY}</span>
        </div>
        <div class="row-info episode-info">
          <div class="row-title">${escapeHtml(ep.title)} ${ep.quality ? `<span class="badge">${escapeHtml(ep.quality)}</span>` : ""} ${ep.sizeText ? `<span class="badge">Size: ${escapeHtml(ep.sizeText)}</span>` : ""}</div>
          ${ep.overview ? `<div class="episode-overview-wrap"><div class="row-sub episode-overview">${escapeHtml(ep.overview)}</div><button type="button" class="episode-more-btn" onclick="event.stopPropagation(); openEpisodePreview(${ep.idx})" onkeydown="event.stopPropagation()">...more</button></div>` : ""}
          ${ep.sub ? `<div class="row-sub episode-meta-line">${escapeHtml(ep.sub)}</div>` : ""}
        </div>
      </div>
      <div class="row-actions episode-actions">
        <button class="ghost-btn" onclick='resolveForDownload(${safeJsonAttr(ep.link)}, ${safeJsonAttr(ep.fullTitle)}, ${safeJsonAttr(ep.type)}, ${safeJsonAttr(ep.sizeText || "")})'>${ICON_DOWNLOAD}<span>Download</span></button>
        <button class="primary-btn" onclick='state.episodeIndex=${ep.idx}; resolveDirectLink(${safeJsonAttr(ep.link)}, ${safeJsonAttr(ep.fullTitle)}, ${safeJsonAttr(ep.type)})'>${ICON_PLAY}<span>Play</span></button>
      </div>
    </div>`)
    .join("");
}

async function _tryAutoExpandPackLink(packLink, seasonLabel) {
  const packKey = `zippack::${state.currentDetail?.providerUrl || ""}::${state.currentDetail?.scraperValue || ""}::${packLink}`;
  const hit = uiCache.episodes.get(packKey);
  if (hit && Date.now() - hit.at < UI_CACHE_TTL_MS && Array.isArray(hit.data) && hit.data.length > 1) {
    renderEpisodeRows(hit.data, seasonLabel);
    return true;
  }
  try {
    const res = await api("/api/movies/resolve-stream", {
      method: "POST",
      body: JSON.stringify({
        provider_url: state.currentDetail.providerUrl,
        scraper: state.currentDetail.scraperValue,
        link: packLink,
        type: "series",
        meta: state.currentDetail.meta,
      }),
    });
    const streams = res?.streams || [];
    const zipSrv = streams.find(_isZipStream);
    if (!zipSrv) return false;

    const zRes = await api("/api/zip/inspect", {
      method: "POST",
      body: JSON.stringify({ token: zipSrv.token || "", url: zipSrv.link, headers: zipSrv.headers || {} }),
    });
    const entries = zRes?.entries || [];
    if (entries.length > 1) {
      const epList = entries.map((e) => ({
        title: e.title,
        size: e.size || 0,
        link: e.stream_url,
        downloadUrl: e.download_url,
        type: "series",
        isDirectProxy: true,
      }));
      uiCache.episodes.set(packKey, { data: epList, at: Date.now() });
      renderEpisodeRows(epList, `${seasonLabel || "Season Pack"} (${entries.length} episodes)`);
      return true;
    }
  } catch {}
  return false;
}

async function renderSelectedSeason(serverIdx) {
  const meta = state.currentDetail?.meta;
  const srv = meta?.linkList?.[serverIdx];
  const wrap = document.getElementById("detailEpisodesWrap");
  const list = document.getElementById("detailEpisodes");
  if (!srv) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";

  const dLinks = (srv.directLinks || []).filter((d) => d && d.link);
  const epLink = (srv.episodesLink || "").trim();

  // Case 1: Already has multiple individual episode links
  if (dLinks.length > 1) {
    renderEpisodeRows(dLinks, srv.title || "");
    return;
  }

  // Case 2: Has episodesLink -> fetch from extension; if <= 1 returned, auto-expand ZIP pack
  if (epLink) {
    await loadServerEpisodes(serverIdx, dLinks);
    if (state.currentDetailEpisodes.length === 1 && state.currentDetailEpisodes[0]?.link) {
      const singleLink = state.currentDetailEpisodes[0].link;
      list.innerHTML = `<span class="skel skel-row"></span><span class="skel skel-row"></span><span class="skel skel-row"></span>`;
      const expanded = await _tryAutoExpandPackLink(singleLink, srv.title || "");
      if (!expanded) renderEpisodeRows(state.currentDetailEpisodes, srv.title || "");
    }
    return;
  }

  // Case 3: Single directLink (very often a .zip season pack!) -> auto-expand all episodes immediately!
  if (dLinks.length === 1) {
    list.innerHTML = `<span class="skel skel-row"></span><span class="skel skel-row"></span><span class="skel skel-row"></span>`;
    const expanded = await _tryAutoExpandPackLink(dLinks[0].link, srv.title || "");
    if (!expanded) {
      renderEpisodeRows(dLinks, srv.title || "");
    }
    return;
  }

  state.currentDetailEpisodes = [];
  list.innerHTML = `<div class="empty-state">No episodes found for this season.</div>`;
}

async function loadServerEpisodes(serverIdx, fallbackDirectLinks = []) {
  const srv = state.currentDetail?.meta?.linkList?.[serverIdx];
  if (!srv || !srv.episodesLink) return;
  const wrap = document.getElementById("detailEpisodesWrap");
  const list = document.getElementById("detailEpisodes");
  wrap.style.display = "block";
  list.innerHTML = `<div class="empty-state">Loading episodes...</div>`;
  try {
    const params = new URLSearchParams({
      provider_url: state.currentDetail.providerUrl,
      scraper: state.currentDetail.scraperValue,
      url: srv.episodesLink,
    });
    const epKey = `${state.currentDetail.providerUrl}::${state.currentDetail.scraperValue}::${srv.episodesLink}`;
    const epHit = uiCache.episodes.get(epKey);
    const { episodes } = (epHit && Date.now() - epHit.at < UI_CACHE_TTL_MS)
      ? { episodes: epHit.data }
      : await api(`/api/movies/episodes?${params.toString()}`).then((d) => {
          if (d?.episodes?.length) uiCache.episodes.set(epKey, { data: d.episodes, at: Date.now() });
          return d;
        });
    const realEps = (episodes || [])
      .filter((ep) => ep && (ep.link || (ep.directLinks && ep.directLinks[0]?.link)))
      .map((ep, i) => {
        const dl0 = ep.directLinks?.[0] || {};
        return {
          title: ep.title || dl0.title || `Episode ${i + 1}`,
          link: ep.link || dl0.link || "",
          size: ep.size || dl0.size || 0,
          size_bytes: ep.size_bytes || dl0.size_bytes || 0,
          size_hint: ep.size_hint || dl0.size_hint || "",
          quality: ep.quality || dl0.quality || "",
          type: ep.type || dl0.type || "series",
        };
      });
    if (realEps.length) {
      renderEpisodeRows(realEps, srv.title || "");
    } else if (fallbackDirectLinks && fallbackDirectLinks.length) {
      renderEpisodeRows(fallbackDirectLinks, srv.title || "");
    } else {
      state.currentDetailEpisodes = [];
      list.innerHTML = `<div class="empty-state">No episodes found for this season.</div>`;
    }
  } catch (err) {
    if (fallbackDirectLinks && fallbackDirectLinks.length) {
      renderEpisodeRows(fallbackDirectLinks, srv.title || "");
    } else {
      list.innerHTML = `<div class="empty-state">Failed: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function _getPrimaryDetailTarget() {
  if (state.currentDetailEpisodes && state.currentDetailEpisodes.length) {
    const first = state.currentDetailEpisodes[0];
    return { link: first.link, title: first.fullTitle, type: first.type || "series", isEpisode: true };
  }
  const meta = state.currentDetail?.meta;
  const firstSrv = (meta?.linkList || []).find((s) => (s.directLinks || []).some((d) => d && d.link));
  const dl = firstSrv?.directLinks?.find((d) => d && d.link);
  if (dl) {
    return {
      link: dl.link,
      title: state.currentDetail?.displayTitle || cleanText(meta?.title || state.currentDetail?.title || "Video"),
      type: dl.type || meta?.type || "movie",
      isEpisode: false,
    };
  }
  return null;
}

function quickPlayCurrentDetail() {
  const target = _getPrimaryDetailTarget();
  if (!target) return showToast("No playable source ready yet");
  if (target.isEpisode) state.episodeIndex = 0;
  resolveDirectLink(target.link, target.title, target.type);
}

function quickDownloadCurrentDetail() {
  const target = _getPrimaryDetailTarget();
  if (!target) return showToast("No downloadable source ready yet");
  resolveForDownload(target.link, target.title, target.type);
}

function resolveAndPlayServer(serverIdx) {
  const srv = state.currentDetail?.meta?.linkList?.[serverIdx];
  const dl = srv?.directLinks?.[0];
  if (!dl) return showToast("No direct stream link on this server");
  resolveDirectLink(dl.link, state.currentDetail.displayTitle || state.currentDetail.meta?.title || state.currentDetail.title, dl.type || state.currentDetail.meta?.type || "movie");
}


function _isZipStream(s) {
  if (!s) return false;
  if (s.is_zip_pack) return true;
  const u = decodeURIComponent(String(s.link || "")).toLowerCase();
  return u.includes(".zip") || /\bpack\b/i.test(String(s.server || ""));
}

async function expandZipPackIntoDetail(zipStream, showTitle) {
  const overlay = document.getElementById("resolvingOverlay");
  const statusEl = document.getElementById("resolvingStatusText");
  if (overlay) overlay.style.display = "flex";
  if (statusEl) statusEl.textContent = "Reading episodes inside season ZIP pack (instant Range scan)...";
  try {
    const res = await api("/api/zip/inspect", {
      method: "POST",
      body: JSON.stringify({ token: zipStream.token || "", url: zipStream.link, headers: zipStream.headers || {} }),
    });
    const entries = res.entries || [];
    if (!entries.length) {
      showToast(res.error || "No video episodes found inside this ZIP pack.");
      return false;
    }
    const wrap = document.getElementById("detailEpisodesWrap");
    if (wrap) wrap.style.display = "block";
    const epList = entries.map((e) => ({
      title: e.title,
      filename: e.filename || "",
      size: e.size || 0,
      link: e.stream_url,
      downloadUrl: e.download_url,
      type: "series",
      isDirectProxy: true,
    }));
    renderEpisodeRows(epList, `ZIP Season Pack (${entries.length} episodes)`);
    showToast(`Found all ${entries.length} episodes inside the season pack!`);
    wrap?.scrollIntoView({ behavior: "smooth", block: "start" });
    return true;
  } catch (err) {
    showToast(`ZIP pack read failed: ${err.message}`);
    return false;
  } finally {
    if (overlay) overlay.style.display = "none";
  }
}

function _buildResolvePayload(link, title, mediaType) {
  const matchedEp = (state.currentDetailEpisodes || []).find((e) => e && e.link === link);
  return {
    provider_url: state.currentDetail.providerUrl,
    scraper: state.currentDetail.scraperValue,
    link,
    type: mediaType,
    title: matchedEp?.title || title || "",
    season_title: state.currentDetailSeasonTitle || matchedEp?.sub || "",
    movie_title: state.currentDetail?.displayTitle || state.currentDetail?.meta?.title || state.currentDetail?.title || "",
    meta: state.currentDetail.meta,
  };
}

async function resolveDirectLink(link, title, mediaType) {
  const overlay = document.getElementById("resolvingOverlay");
  const statusEl = document.getElementById("resolvingStatusText");
  overlay.style.display = "flex";
  statusEl.textContent = "Probing live servers & filtering dead links...";
  try {
    if (String(link || "").startsWith("/api/zip/stream")) {
      const tcLink = link + (link.includes("?") ? "&" : "?") + "transcode=1";
      openPlayer(title, "ZIP Pack Stream", [
        { server: "Direct Stream", link, headers: {}, alreadyProxied: true },
        { server: "Browser Compatible (MP4)", link: tcLink, headers: {}, alreadyProxied: true },
      ], mediaType, {
        poster: state.currentDetail?.displayPoster || state.currentDetail?.image || state.currentDetail?.meta?.image || "",
        provider_url: state.currentDetail?.providerUrl || "",
        scraper_value: state.currentDetail?.scraperValue || "",
        meta_link: state.currentDetail?.link || "",
      });
      return;
    }
    const res = await api("/api/movies/resolve-stream", {
      method: "POST",
      body: JSON.stringify(_buildResolvePayload(link, title, mediaType)),
    });
    if (!res.streams || !res.streams.length) {
      showToast(res.error || "No playable streams found");
      return;
    }
    const zipSrv = res.streams.find(_isZipStream);
    const nonZip = res.streams.filter((s) => !_isZipStream(s));
    if (zipSrv && (!nonZip.length || /pack|season/i.test(title || ""))) {
      const expanded = await expandZipPackIntoDetail(zipSrv, title);
      if (expanded) return;
    }
    if (res.is_fallback) showToast(`Auto-switched to ${res.server_title}`);
    openPlayer(title, res.server_title || "", nonZip.length ? nonZip : res.streams, mediaType, {
      poster: state.currentDetail.displayPoster || state.currentDetail.image || state.currentDetail.meta?.image || "",
      provider_url: state.currentDetail.providerUrl,
      scraper_value: state.currentDetail.scraperValue,
      meta_link: state.currentDetail.link,
    });
  } catch (err) {
    showToast(`Stream error: ${err.message}`);
  } finally {
    overlay.style.display = "none";
  }
}

function _buildDownloadHref(streamOrLink, title, headers = {}) {
  const s = streamOrLink && typeof streamOrLink === "object" ? streamOrLink : null;
  if (s && s.token) {
    return `/api/download?t=${encodeURIComponent(s.token)}&filename=${encodeURIComponent(title || "video")}`;
  }
  const raw = String(s ? (s.link || "") : (streamOrLink || "")).trim();
  if (raw.startsWith("/api/zip/stream")) {
    const u = new URL(raw, window.location.origin);
    u.searchParams.delete("transcode");
    u.searchParams.set("download", "1");
    return `${u.pathname}${u.search}`;
  }
  if (raw.startsWith("/api/proxy")) {
    try {
      const u = new URL(raw, window.location.origin);
      const tok = u.searchParams.get("t");
      if (tok) {
        return `/api/download?t=${encodeURIComponent(tok)}&filename=${encodeURIComponent(title || "video")}`;
      }
      const target = u.searchParams.get("url");
      if (target) {
        let hdrs = headers || {};
        const rawHdrs = u.searchParams.get("headers");
        if (rawHdrs) {
          try { hdrs = JSON.parse(rawHdrs); } catch {}
        }
        return downloadUrl(target, title, hdrs);
      }
    } catch {}
  }
  return downloadUrl(raw, title, headers || {});
}

function _formatMirrorSize(s, fallbackHint = "") {
  return (
    _formatBytes(s?.size_bytes || (typeof s?.size === "number" ? s.size : 0)) ||
    (typeof s?.size === "string" ? cleanText(s.size) : "") ||
    cleanText(s?.size_hint || fallbackHint || "")
  );
}

function _parseQualityMeta(srvTitle, explicitQuality = "") {
  const combined = `${explicitQuality || ""} ${srvTitle || ""}`.trim();
  const low = combined.toLowerCase();
  let rank = 9000;
  if (/(2160p|\b4k\b|\buhd\b)/i.test(low)) rank = 2160;
  else if (/\b1080p?\b/i.test(low)) rank = 1080;
  else if (/\b720p?\b/i.test(low)) rank = 720;
  else if (/\b480p?\b/i.test(low)) rank = 480;
  else if (/\b360p\b/i.test(low)) rank = 360;
  if (/(10-?bit|\bhevc\b|\bx265\b|\bh265\b)/i.test(low)) rank += 5;

  const specs = [];
  const rules = [
    [/\b(2160p|4k|uhd)\b/i, null],
    [/\b1080p?\b/i, "1080p"],
    [/\b720p?\b/i, "720p"],
    [/\b480p?\b/i, "480p"],
    [/\b360p\b/i, "360p"],
    [/\b10[- ]?bit\b/i, "10bit"],
    [/\bhdr10\+?\b/i, null],
    [/\b(?:dolby\s*vision|dv)\b/i, "DV"],
    [/\bsdr\b/i, "SDR"],
    [/\bhdr\b/i, "HDR"],
    [/\bweb[- ]?dl\b/i, "WEB-DL"],
    [/\bwebrip\b/i, "WEBRip"],
    [/\bblu[- ]?ray\b/i, "BluRay"],
    [/\bhdrip\b/i, "HDRip"],
    [/\bhdtc\b/i, "HDTC"],
    [/\b(hevc|x265|h265)\b/i, null],
    [/\b(x264|h264)\b/i, null],
  ];
  for (const [re, lbl] of rules) {
    const m = combined.match(re);
    if (m) {
      const tok = lbl || m[0].toUpperCase();
      if (!specs.includes(tok)) specs.push(tok);
    }
  }
  const sizeM = String(combined).match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)/i);
  const sizeHint = sizeM ? `${sizeM[1]} ${sizeM[2].toUpperCase()}` : "";
  return {
    rank,
    label: specs.length ? specs.join(" • ") : cleanText(explicitQuality || srvTitle || "Standard"),
    sizeHint,
  };
}

function _extractStrictEpisodeNum(text) {
  const s = String(text || "").trim();
  const resNums = new Set([240, 360, 480, 540, 720, 1080, 1440, 2160]);
  const m = s.match(/\b(?:s\d{1,2}\s*[-._ ]*)?(?:episode|ep\.?|e)\s*[-._ ]*0*(\d{1,4})\b(?:\s*[-–—]\s*0*(\d{1,4})\b)?/i);
  if (m) {
    const first = Number(m[1]);
    const second = m[2] ? Number(m[2]) : null;
    if (second !== null && second > first && second <= 200 && !resNums.has(second) && !(second >= 1900 && second <= 2100)) {
      return null;
    }
    return first;
  }
  const m2 = s.match(/^0*(\d{1,4})\s*(?:[-–—:].*)?$/);
  return m2 ? Number(m2[1]) : null;
}

function _extractSeasonNum(text) {
  const m = String(text || "").match(/\b(?:season|s)\s*[-._ ]*0*(\d{1,2})\b/i);
  return m ? Number(m[1]) : null;
}

function _collectDownloadQualityOptions(link, title, mediaType) {
  const meta = state.currentDetail?.meta;
  const linkList = meta?.linkList || [];
  if (!linkList.length) return [];

  const isSeries = String(mediaType || meta?.type || "").toLowerCase() === "series";
  const matchedEp = (state.currentDetailEpisodes || []).find((e) => e && e.link === link);
  const epTitle = matchedEp?.title || title || "";
  const targetEpNum = isSeries ? _extractStrictEpisodeNum(epTitle) : null;
  const targetSeason = _extractSeasonNum(state.currentDetailSeasonTitle || epTitle);
  const options = [];
  const seen = new Set();

  linkList.forEach((srv, sIdx) => {
    if (!srv) return;
    const srvTitle = cleanText(srv.title || `Quality ${sIdx + 1}`);
    const srvQ = cleanText(srv.quality || "");
    if (isSeries && targetSeason !== null) {
      const srvSeason = _extractSeasonNum(srvTitle);
      if (srvSeason !== null && srvSeason !== targetSeason) return;
    }

    if (isSeries) {
      const dls = (srv.directLinks || []).filter((d) => d && d.link);
      const dlHit = targetEpNum !== null ? dls.find((d) => _extractStrictEpisodeNum(d.title) === targetEpNum) : null;
      const epLink = (srv.episodesLink || "").trim();
      const activeSeason = state.currentDetailSeasonTitle && cleanText(srvTitle) === cleanText(state.currentDetailSeasonTitle);
      const resolvedLink = activeSeason ? link : (dlHit?.link || "");
      const dedupeKey = resolvedLink || epLink;
      if (!dedupeKey || seen.has(dedupeKey)) return;
      if (!resolvedLink && (!epLink || targetEpNum === null)) return;
      seen.add(dedupeKey);
      const qMeta = _parseQualityMeta(srvTitle, srvQ);
      options.push({
        idx: options.length,
        rank: qMeta.rank,
        label: qMeta.label,
        sizeHint: qMeta.sizeHint,
        serverTitle: srvTitle,
        link: resolvedLink,
        episodesLink: resolvedLink ? "" : epLink,
        type: dlHit?.type || mediaType || "series",
        targetEpNum,
        epTitle,
      });
    } else {
      const dls = (srv.directLinks || []).filter((d) => d && d.link);
      dls.forEach((dl) => {
        if (seen.has(dl.link)) return;
        seen.add(dl.link);
        const dlTitle = cleanText(dl.title || "");
        const combined = dlTitle && !/^(movie|watch|download)$/i.test(dlTitle) ? `${srvTitle} ${dlTitle}` : srvTitle;
        const qMeta = _parseQualityMeta(combined, dl.quality || srvQ);
        options.push({
          idx: options.length,
          rank: qMeta.rank,
          label: qMeta.label,
          sizeHint: qMeta.sizeHint,
          serverTitle: combined || srvTitle,
          link: dl.link,
          episodesLink: "",
          type: dl.type || mediaType || "movie",
          targetEpNum: null,
          epTitle: "",
        });
      });
    }
  });

  options.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  return options;
}

function _setDownloadModalHeader(heading, sub) {
  const titleEl = document.getElementById("detailDownloadTitle");
  if (titleEl) {
    titleEl.textContent = heading;
    const subEl = titleEl.parentElement?.querySelector("p.muted");
    if (subEl && sub) subEl.textContent = sub;
  }
}

function _renderDownloadRow(s, idx, title, fallbackSizeHint = "") {
  const isHls = Boolean(s.is_hls) || (s.link || "").toLowerCase().includes(".m3u8") || (s.type || "").toLowerCase() === "m3u8";
  const qTag = s.quality || "";
  const fname = `${cleanText(title)}${qTag ? " " + qTag : ""}`.trim();
  const dlHref = _buildDownloadHref(s, fname, s.headers || {});
  const sizeText = _formatMirrorSize(s, fallbackSizeHint);
  return `<div class="list-row">
    <div class="row-info">
      <div class="row-title">${escapeHtml(s.server || `Mirror ${idx + 1}`)} ${s.quality ? `<span class="badge">${escapeHtml(s.quality)}</span>` : ""} ${sizeText ? `<span class="badge">Size: ${escapeHtml(sizeText)}</span>` : ""} ${isHls ? `<span class="badge">HLS</span>` : ""}</div>
      <div class="row-sub">${isHls ? "HLS playlist stream" : "Ready to download"}</div>
    </div>
    <div class="row-actions">
      <a class="primary-btn" style="text-decoration:none;" href="${escapeHtml(dlHref)}" download onclick='showToast("Starting download...")'>${ICON_DOWNLOAD}<span>Download</span></a>
    </div>
  </div>`;
}

function _renderDownloadMirrors(title, streams, fallbackSizeHint = "", showBackToQualities = false) {
  const list = document.getElementById("detailDownloadList");
  if (!list) return;
  _setDownloadModalHeader(`Download: ${cleanText(title)}`, "Choose a server below to download directly to your device.");
  if (!streams || !streams.length) {
    list.innerHTML = `<div class="empty-state">No downloadable mirrors found for this source.</div>`;
    return;
  }
  const backBar = showBackToQualities
    ? `<div style="margin-bottom:8px;"><button class="ghost-btn" onclick="_renderDownloadQualityPicker()">← Change Video Quality</button></div>`
    : "";
  list.innerHTML = backBar + streams.map((s, idx) => _renderDownloadRow(s, idx, title, fallbackSizeHint)).join("");
}

function _renderDownloadQualityPicker() {
  const sess = state._downloadQualitySession;
  const list = document.getElementById("detailDownloadList");
  const modal = document.getElementById("downloadModal");
  if (!sess || !list || !modal) return;
  _setDownloadModalHeader(`Select Video Quality: ${cleanText(sess.title)}`, "Choose a video quality below to fetch its download mirrors.");
  list.innerHTML = sess.options
    .map((opt, idx) => `<div class="list-row" style="cursor:pointer;" onclick="_resolveSelectedDownloadQuality(${idx})">
      <div class="row-info">
        <div class="row-title">${escapeHtml(opt.label)} ${opt.sizeHint ? `<span class="badge">Size: ${escapeHtml(opt.sizeHint)}</span>` : ""}</div>
        <div class="row-sub">${escapeHtml(opt.serverTitle)}</div>
      </div>
      <div class="row-actions">
        <button class="primary-btn" onclick="event.stopPropagation(); _resolveSelectedDownloadQuality(${idx})">${ICON_DOWNLOAD}<span>Select</span></button>
      </div>
    </div>`)
    .join("");
  modal.style.display = "flex";
}

async function _resolveSelectedDownloadQuality(optIdx) {
  const sess = state._downloadQualitySession;
  const opt = sess?.options?.[optIdx];
  if (!sess || !opt) return;

  const modal = document.getElementById("downloadModal");
  const overlay = document.getElementById("resolvingOverlay");
  const statusEl = document.getElementById("resolvingStatusText");
  if (modal) modal.style.display = "none";
  if (overlay) overlay.style.display = "flex";
  if (statusEl) statusEl.textContent = `Fetching ${opt.label ? opt.label + " " : ""}download mirrors...`;

  try {
    let targetLink = opt.link;
    if (!targetLink && opt.episodesLink) {
      const epKey = `${state.currentDetail.providerUrl}::${state.currentDetail.scraperValue}::${opt.episodesLink}`;
      const epHit = uiCache.episodes.get(epKey);
      let eps = epHit && Date.now() - epHit.at < UI_CACHE_TTL_MS ? epHit.data : null;
      if (!eps) {
        const params = new URLSearchParams({
          provider_url: state.currentDetail.providerUrl,
          scraper: state.currentDetail.scraperValue,
          url: opt.episodesLink,
        });
        const epRes = await api(`/api/movies/episodes?${params.toString()}`);
        eps = epRes?.episodes || [];
        if (eps.length) uiCache.episodes.set(epKey, { data: eps, at: Date.now() });
      }
      const matched = eps.find((e) => e && _extractStrictEpisodeNum(e.title) === opt.targetEpNum);
      targetLink = matched?.link || matched?.directLinks?.[0]?.link || "";
    }
    if (!targetLink) {
      showToast(`No Episode ${opt.targetEpNum || ""} link found for ${opt.label}`);
      if (sess.options.length > 1) _renderDownloadQualityPicker();
      return;
    }

    const payload = _buildResolvePayload(targetLink, opt.epTitle || sess.title, opt.type || sess.mediaType);
    if (!payload.title && opt.epTitle) payload.title = opt.epTitle;
    const res = await api("/api/movies/resolve-stream", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const streams = res.streams || [];
    if (!streams.length) {
      showToast(res.error || `No downloadable mirrors found for ${opt.label || "this source"}.`);
      if (sess.options.length > 1) _renderDownloadQualityPicker();
      return;
    }
    _renderDownloadMirrors(opt.label ? `${sess.title} (${opt.label})` : sess.title, streams, opt.sizeHint || "", sess.options.length > 1);
    if (modal) modal.style.display = "flex";
  } catch (err) {
    showToast(`Download error: ${err.message}`);
    if (sess.options.length > 1) _renderDownloadQualityPicker();
  } finally {
    if (overlay) overlay.style.display = "none";
  }
}

async function resolveForDownload(link, title, mediaType, fallbackSizeHint = "", directSource = false) {
  const modal = document.getElementById("downloadModal");
  if (String(link || "").startsWith("/api/zip/stream")) {
    const matchedEp = (state.currentDetailEpisodes || []).find((e) => e && e.link === link);
    _renderDownloadMirrors(title, [{ server: "ZIP Episode Direct", link, headers: {}, size_bytes: matchedEp?.size || 0 }]);
    if (modal) modal.style.display = "flex";
    return;
  }

  const options = directSource ? [] : _collectDownloadQualityOptions(link, title, mediaType);
  if (options.length > 1) {
    state._downloadQualitySession = { link, title, mediaType, options };
    _renderDownloadQualityPicker();
    return;
  }

  const matchedOpt = directSource ? _collectDownloadQualityOptions(link, title, mediaType).find((o) => o.link === link) : options[0];
  const singleOpt = matchedOpt || {
    idx: 0,
    label: "",
    sizeHint: fallbackSizeHint || "",
    serverTitle: title,
    link,
    episodesLink: "",
    type: mediaType,
    targetEpNum: _extractStrictEpisodeNum(title),
    epTitle: title,
  };
  state._downloadQualitySession = { link, title, mediaType, options: [singleOpt] };
  await _resolveSelectedDownloadQuality(0);
}

function downloadCurrentStream() {
  if (!state.currentStreamUrl) return showToast("No active stream to download");
  const title = cleanText(state.playerMeta?.title || "video");
  const streams = (state.playerStreams && state.playerStreams.length)
    ? state.playerStreams
    : [{ server: "Current Stream", link: state.currentStreamUrl, headers: {} }];
  const modal = document.getElementById("downloadModal");
  _renderDownloadMirrors(title, streams);
  if (modal) modal.style.display = "flex";
}

async function syncDetailBookmarkButton(link) {
  const btn = document.getElementById("detailBookmarkBtn");
  if (!btn || !link) return;
  try {
    const { bookmarks } = await api("/api/bookmarks");
    const isSaved = (bookmarks || []).some((b) => b.item_key === link || b.meta_link === link);
    btn.classList.toggle("active-bookmark", isSaved);
    const sp = btn.querySelector("span");
    if (sp) sp.textContent = isSaved ? "Bookmarked" : "Bookmark";
  } catch {}
}

async function toggleCurrentBookmark() {
  if (!state.currentDetail) return;
  const res = await api("/api/bookmarks", {
    method: "POST",
    body: JSON.stringify({
      item_key: state.currentDetail.link,
      title: state.currentDetail.displayTitle || state.currentDetail.meta?.title || state.currentDetail.title,
      poster: state.currentDetail.displayPoster || state.currentDetail.image || state.currentDetail.meta?.image || "",
      media_type: state.currentDetail.meta?.type || "movie",
      provider_url: state.currentDetail.providerUrl,
      scraper_value: state.currentDetail.scraperValue,
      meta_link: state.currentDetail.link,
    }),
  });
  const btn = document.getElementById("detailBookmarkBtn");
  if (btn) {
    btn.classList.toggle("active-bookmark", Boolean(res.bookmarked));
    const sp = btn.querySelector("span");
    if (sp) sp.textContent = res.bookmarked ? "Bookmarked" : "Bookmark";
  }
  showToast(res.bookmarked ? "Added to Bookmarks" : "Removed from Bookmarks");
}

