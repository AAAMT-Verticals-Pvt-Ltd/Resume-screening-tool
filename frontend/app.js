const API_BASE = "";
const ALLOWED = [".pdf", ".docx", ".txt"];
let currentUser = null;

const fileStore = {
  "single-jd": [],
  "single-resumes": [],
  "bulk-jds": [],
  "bulk-resumes": [],
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function toast(message, type = "error") {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add("hidden"), 5000);
}

function formatError(detail) {
  if (!detail) return "Request failed";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => d.msg || JSON.stringify(d)).join("; ");
  if (detail.message) return detail.message;
  return JSON.stringify(detail);
}

async function request(path, options) {
  const res = await fetch(API_BASE + path, options);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  if (res.status === 401) {
    location.replace("login.html");
    throw new Error("Please log in");
  }
  if (!res.ok) throw new Error(formatError(data?.detail) || `HTTP ${res.status}`);
  return data;
}

function postJson(path, body, method = "POST") {
  return request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// ---------- Health ----------
async function checkHealth() {
  const el = $("health");
  try {
    await request("/health");
    el.className = "health ok";
    $("health-text").textContent = "API online";
  } catch {
    el.className = "health down";
    $("health-text").textContent = "API offline";
  }
}

// ---------- Tabs ----------
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `panel-${tab.dataset.tab}`);
    });
    if (tab.dataset.tab === "admin") loadUsers();
    if (tab.dataset.tab === "history") loadHistory();
  });
});

// ---------- File inputs ----------
function renderFileList(key) {
  const list = $(`${key}-list`);
  list.innerHTML = fileStore[key]
    .map((f, i) => `<li><span>${escapeHtml(f.name)}</span><button type="button" data-key="${key}" data-index="${i}" title="Remove">✕</button></li>`)
    .join("");
}

function addFiles(key, files, multiple) {
  const accepted = [];
  for (const file of files) {
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (ALLOWED.includes(ext)) accepted.push(file);
    else toast(`Skipped unsupported file: ${file.name}`);
  }
  fileStore[key] = multiple ? [...fileStore[key], ...accepted] : accepted.slice(0, 1);
  renderFileList(key);
}

document.querySelectorAll(".dropzone").forEach((zone) => {
  const key = zone.dataset.input;
  const input = $(key);

  zone.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    addFiles(key, input.files, input.multiple);
    input.value = "";
  });
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drag");
    addFiles(key, e.dataTransfer.files, input.multiple);
  });
});

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".file-list button");
  if (!btn) return;
  fileStore[btn.dataset.key].splice(Number(btn.dataset.index), 1);
  renderFileList(btn.dataset.key);
});

["single", "bulk"].forEach((mode) => {
  const slider = $(`${mode}-threshold`);
  slider.addEventListener("input", () => { $(`${mode}-threshold-val`).textContent = slider.value; });
});

document.querySelectorAll(".mode-toggle").forEach((toggle) => {
  const container = toggle.closest(".label-row").parentElement;
  toggle.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-mode]");
    if (!btn) return;
    toggle.dataset.active = btn.dataset.mode;
    toggle.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    container.querySelectorAll("[data-mode-panel]").forEach((panel) => {
      panel.classList.toggle("hidden", panel.dataset.modePanel !== btn.dataset.mode);
    });
  });
});

const singleJdMode = () => document.querySelector('.mode-toggle[data-target="single-jd"]').dataset.active || "file";

function setLoading(button, loading, label) {
  button.disabled = loading;
  button.innerHTML = loading ? `<span class="spinner"></span>${label}` : label;
}

// ---------- Rendering ----------
function scoreColor(score, threshold) {
  if (score >= threshold) return "var(--green)";
  if (score >= threshold * 0.7) return "var(--amber)";
  return "var(--red)";
}

function chips(items, cls) {
  if (!items?.length) return `<span class="muted" style="font-size:.8rem">None</span>`;
  return items.map((s) => `<span class="chip ${cls}">${escapeHtml(s)}</span>`).join("");
}

const BREAKDOWN = [
  ["skills_score", "Skills", 40],
  ["experience_score", "Experience", 30],
  ["qualifications_score", "Qualifications", 30],
];

function renderBreakdown(breakdown) {
  if (!breakdown) return "";
  return `<div class="breakdown">${BREAKDOWN.map(([key, label, max]) => {
    const value = breakdown[key] ?? 0;
    return `<div class="bd-row">
      <span class="bd-label">${label}</span>
      <div class="bd-bar"><div style="width:${(value / max) * 100}%"></div></div>
      <span class="bd-val">${value}/${max}</span>
    </div>`;
  }).join("")}</div>`;
}

function renderCore(c) {
  if (!c.core_requirement) return "";
  return c.core_requirement_met
    ? `<div class="core ok">✓ Core requirement met: <strong>${escapeHtml(c.core_requirement)}</strong></div>`
    : `<div class="core no">✗ Core requirement missing: <strong>${escapeHtml(c.core_requirement)}</strong> (score capped at 50)</div>`;
}

function renderMustHave(c) {
  if (c.must_have_missing?.length) {
    return `<div class="core no">✗ Missing must-have: <strong>${c.must_have_missing.map(escapeHtml).join(", ")}</strong> (not shortlisted)</div>`;
  }
  if (c.must_have?.length) {
    return `<div class="core ok">✓ Has all must-have skills: <strong>${c.must_have.map(escapeHtml).join(", ")}</strong></div>`;
  }
  return "";
}

function renderGaps(c) {
  if (!c.career_gaps?.length) return "";
  return `<div class="core gap">⏳ Career gap: <strong>${c.career_gaps.map(escapeHtml).join("; ")}</strong></div>`;
}

function renderQuestions(c) {
  if (!c.interview_questions?.length) return "";
  return `<details class="questions">
    <summary>💬 Interview questions (${c.interview_questions.length})</summary>
    <ol>${c.interview_questions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")}</ol>
  </details>`;
}

function searchText(r) {
  const c = r.comparison || {};
  return [
    r.filename, c.candidate?.name, c.candidate?.email,
    ...(c.matching_skills || []), ...(c.missing_skills || []),
  ].filter(Boolean).join(" ").toLowerCase();
}

function resultAttrs(r) {
  return `data-search="${escapeHtml(searchText(r))}" data-score="${r.status === "failed" ? -1 : r.score}" data-matched="${r.matched ? 1 : 0}"`;
}

function downloadButton(url, label = "Download shortlisted resumes (.zip)") {
  if (!url) return "";
  return `<a class="btn download" href="${API_BASE}${escapeHtml(url)}">⬇ ${label}</a>`;
}

function excelButton(jobId) {
  if (!jobId) return "";
  return `<a class="btn excel" href="${API_BASE}/export/${encodeURIComponent(jobId)}">📊 Download Excel report</a>`;
}

function actionButtons(jobId, downloadUrl, zipLabel) {
  return `<div class="action-row">${excelButton(jobId)}${downloadButton(downloadUrl, zipLabel)}</div>`;
}

function renderCandidate(candidate) {
  if (!candidate) return "";
  const items = [];
  if (candidate.email) items.push(`✉ <a href="mailto:${escapeHtml(candidate.email)}">${escapeHtml(candidate.email)}</a>`);
  if (candidate.phone) items.push(`☎ ${escapeHtml(candidate.phone)}`);
  if (candidate.years_experience != null) {
    items.push(`💼 ${escapeHtml(candidate.years_experience)} yr${candidate.years_experience === 1 ? "" : "s"} experience`);
  }
  return items.length ? `<div class="contact">${items.join("<span class=\"sep\">·</span>")}</div>` : "";
}

function renderResult(r, threshold) {
  if (r.status === "failed") {
    return `<div class="result failed" ${resultAttrs(r)}>
      <div>
        <div class="result-head"><h3>${escapeHtml(r.filename)}</h3><span class="badge warn">Failed</span></div>
        <p class="reason">${escapeHtml(r.error)}</p>
      </div>
    </div>`;
  }
  const c = r.comparison || {};
  const name = c.candidate?.name;
  return `<div class="result ${r.matched ? "matched" : "rejected"}" ${resultAttrs(r)}>
    <div class="ring" style="--p:${r.score};--c:${scoreColor(r.score, threshold)}"><span>${Math.round(r.score)}</span></div>
    <div>
      <div class="result-head">
        <div>
          <h3>${escapeHtml(name || r.filename)}</h3>
          ${name ? `<div class="filename">📄 ${escapeHtml(r.filename)}</div>` : ""}
        </div>
        <span class="badge ${r.matched ? "ok" : "no"}">${r.matched ? "Shortlisted" : "Not shortlisted"}</span>
      </div>
      ${renderCandidate(c.candidate)}
      ${renderCore(c)}
      ${renderMustHave(c)}
      ${renderGaps(c)}
      <p class="reason">${escapeHtml(c.reason)}</p>
      ${renderBreakdown(c.score_breakdown)}
      <div class="chips-label">Matching skills</div>
      <div class="chips">${chips(c.matching_skills, "match")}</div>
      <div class="chips-label">Missing skills</div>
      <div class="chips">${chips(c.missing_skills, "miss")}</div>
      ${renderQuestions(c)}
    </div>
  </div>`;
}

function sortResults(results) {
  return [...results].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

// ---------- Search & filter ----------
function filterBar() {
  return `<div class="filter-bar card">
    <input type="search" class="f-search" placeholder="🔍 Search name, email, file or skill" />
    <label class="f-field">Min score
      <select class="f-min">
        <option value="0">Any</option>
        <option value="50">50+</option>
        <option value="60">60+</option>
        <option value="70">70+</option>
        <option value="80">80+</option>
        <option value="90">90+</option>
      </select>
    </label>
    <label class="f-check"><input type="checkbox" class="f-shortlisted" /> Shortlisted only</label>
    <span class="f-count muted"></span>
  </div>`;
}

function withFilters(resultsHtml) {
  return `<div class="results-area">${filterBar()}<div class="results-body">${resultsHtml}</div></div>`;
}

function applyFilters(area) {
  const query = area.querySelector(".f-search").value.trim().toLowerCase();
  const minScore = Number(area.querySelector(".f-min").value);
  const onlyShortlisted = area.querySelector(".f-shortlisted").checked;
  const words = query.split(/\s+/).filter(Boolean);
  const cards = area.querySelectorAll(".result");
  let shown = 0;

  cards.forEach((card) => {
    const visible =
      words.every((w) => card.dataset.search.includes(w)) &&
      (minScore === 0 || Number(card.dataset.score) >= minScore) &&
      (!onlyShortlisted || card.dataset.matched === "1");
    card.classList.toggle("hidden", !visible);
    if (visible) shown += 1;
  });

  const filtering = words.length || minScore || onlyShortlisted;
  area.querySelectorAll(".jd-group").forEach((group) => {
    const visibleInGroup = group.querySelectorAll(".result:not(.hidden)").length;
    group.classList.toggle("hidden", filtering && visibleInGroup === 0);
  });
  area.querySelector(".f-count").textContent = filtering
    ? `${shown} of ${cards.length} shown`
    : `${cards.length} result${cards.length === 1 ? "" : "s"}`;
  let empty = area.querySelector(".f-empty");
  if (filtering && shown === 0) {
    if (!empty) {
      empty = document.createElement("p");
      empty.className = "f-empty muted";
      empty.textContent = "No resumes match these filters.";
      area.querySelector(".results-body").prepend(empty);
    }
  } else if (empty) {
    empty.remove();
  }
}

function initFilters(container) {
  container.querySelectorAll(".results-area").forEach(applyFilters);
}

document.addEventListener("input", (e) => {
  const area = e.target.closest(".filter-bar")?.closest(".results-area");
  if (area) applyFilters(area);
});
document.addEventListener("change", (e) => {
  const area = e.target.closest(".filter-bar")?.closest(".results-area");
  if (area) applyFilters(area);
});

function renderStats(stats) {
  return `<div class="summary">${stats
    .map(([num, lbl]) => `<div class="stat"><div class="num">${num}</div><div class="lbl">${lbl}</div></div>`)
    .join("")}</div>`;
}

// ---------- Single upload ----------
$("single-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pasteMode = singleJdMode() === "text";
  const jdText = $("single-jd-text").value.trim();
  if (pasteMode && !jdText) return toast("Please paste the job description text.");
  if (!pasteMode && !fileStore["single-jd"].length) return toast("Please add a job description.");
  if (!fileStore["single-resumes"].length) return toast("Please add at least one resume.");

  const threshold = Number($("single-threshold").value);
  const form = new FormData();
  if (pasteMode) form.append("job_description_text", jdText);
  else form.append("job_description", fileStore["single-jd"][0]);
  fileStore["single-resumes"].forEach((f) => form.append("resumes", f));
  form.append("threshold", threshold);
  form.append("must_have", $("single-must-have").value);

  const btn = $("single-submit");
  setLoading(btn, true, "Analyzing resumes…");
  $("single-results").innerHTML = "";

  try {
    const data = await request("/upload", { method: "POST", body: form });
    const results = data.results || [];
    const shortlisted = results.filter((r) => r.matched).length;
    const failed = results.filter((r) => r.status === "failed").length;

    let html = renderStats([
      [data.total_resumes, "Resumes uploaded"],
      [shortlisted, "Shortlisted"],
      [results.length - shortlisted - failed, "Not shortlisted"],
      [data.threshold, "Threshold"],
    ]);
    if (data.unsupported_files?.length) {
      html += `<div class="notice">Unsupported files skipped: ${data.unsupported_files.map(escapeHtml).join(", ")}</div>`;
    }
    html += actionButtons(data.job_id, data.download_url);
    html += `<h2 class="section-title">Results for ${escapeHtml(data.job_description)}</h2>`;
    html += withFilters(sortResults(results).map((r) => renderResult(r, data.threshold)).join(""));
    $("single-results").innerHTML = html;
    initFilters($("single-results"));
  } catch (err) {
    toast(err.message);
  } finally {
    setLoading(btn, false, "Screen Resumes");
  }
});

// ---------- Bulk upload ----------
const lastBulkJobKey = () => `lastBulkJobId:${currentUser?.id}`;
const FINAL_STATUSES = ["completed", "completed_with_errors", "failed", "interrupted"];
let pollTimer = null;

$("bulk-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const jdText = $("bulk-jd-text").value.trim();
  if (!fileStore["bulk-jds"].length && !jdText) {
    return toast("Please add at least one job description (file or pasted text).");
  }
  if (!fileStore["bulk-resumes"].length) return toast("Please add at least one resume.");

  const threshold = Number($("bulk-threshold").value);
  const form = new FormData();
  fileStore["bulk-jds"].forEach((f) => form.append("job_descriptions", f));
  if (jdText) form.append("job_description_text", jdText);
  fileStore["bulk-resumes"].forEach((f) => form.append("resumes", f));
  form.append("threshold", threshold);
  form.append("must_have", $("bulk-must-have").value);

  const btn = $("bulk-submit");
  setLoading(btn, true, "Uploading…");
  $("bulk-results").innerHTML = "";
  clearInterval(pollTimer);

  try {
    const data = await request("/bulk-upload", { method: "POST", body: form });

    let notices = "";
    if (data.unsupported_files?.length) {
      notices += `<div class="notice">Unsupported files skipped: ${data.unsupported_files.map(escapeHtml).join(", ")}</div>`;
    }
    if (data.extraction_errors?.length) {
      notices += `<div class="notice">Could not read: ${data.extraction_errors.map((x) => escapeHtml(x.filename)).join(", ")}</div>`;
    }
    $("bulk-results").innerHTML = notices;

    $("bulk-progress").classList.remove("hidden");
    updateProgress({ status: data.status, progress: 0, completed_comparisons: 0, total_comparisons: data.total_comparisons });
    setLoading(btn, true, "Processing…");
    localStorage.setItem(lastBulkJobKey(), data.job_id);
    pollStatus(data.job_id, threshold, notices, btn);
  } catch (err) {
    toast(err.message);
    setLoading(btn, false, "Start Bulk Screening");
  }
});

function updateProgress(job) {
  $("bulk-status-text").textContent = (job.status || "").replace(/_/g, " ");
  $("bulk-progress-text").textContent = `${Math.round(job.progress || 0)}%`;
  $("bulk-progress-bar").style.width = `${job.progress || 0}%`;
  $("bulk-counts").textContent =
    `${job.completed_comparisons ?? 0} of ${job.total_comparisons ?? 0} comparisons done` +
    (job.failed_comparisons ? ` · ${job.failed_comparisons} failed` : "");
}

function pollStatus(jobId, threshold, notices, btn) {
  const finish = () => {
    clearInterval(pollTimer);
    setLoading(btn, false, "Start Bulk Screening");
  };

  const check = async () => {
    try {
      const job = await request(`/bulk-status/${jobId}`);
      updateProgress(job);
      if (FINAL_STATUSES.includes(job.status)) {
        finish();
        if (job.error) toast(job.error);
        const groups = job.results || [];
        $("bulk-results").innerHTML =
          notices +
          (groups.length ? actionButtons(jobId, job.download_url, "Download all shortlisted resumes (.zip)") : "") +
          (groups.length ? withFilters(renderGroups(groups, job.threshold ?? threshold)) : "");
        initFilters($("bulk-results"));
      }
    } catch (err) {
      finish();
      localStorage.removeItem(lastBulkJobKey());
      toast(err.message);
    }
  };

  check();
  pollTimer = setInterval(check, 1500);
}

function restoreLastBulkJob() {
  const jobId = localStorage.getItem(lastBulkJobKey());
  if (!jobId) return;
  $("bulk-progress").classList.remove("hidden");
  const btn = $("bulk-submit");
  setLoading(btn, true, "Processing…");
  pollStatus(jobId, Number($("bulk-threshold").value), "", btn);
}

function renderGroups(groups, threshold) {
  return groups.map((group, i) => {
    const shortlisted = group.results.filter((r) => r.matched).length;
    return `<details class="jd-group" ${i === 0 ? "open" : ""}>
      <summary><span>📄 ${escapeHtml(group.job_description)}</span><span class="muted">${shortlisted} / ${group.results.length} shortlisted</span></summary>
      ${sortResults(group.results).map((r) => renderResult(r, threshold)).join("")}
    </details>`;
  }).join("");
}

// ---------- History ----------
const STATUS_LABELS = {
  completed: ["Completed", "ok"],
  completed_with_errors: ["Completed with errors", "warn"],
  processing: ["Processing…", "neutral"],
  queued: ["Queued", "neutral"],
  failed: ["Failed", "no"],
  interrupted: ["Interrupted", "warn"],
};

function statusBadge(status) {
  const [label, cls] = STATUS_LABELS[status] || [status, "neutral"];
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

function formatDateTime(seconds) {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

async function loadHistory() {
  $("history-detail").classList.add("hidden");
  $("history-list").classList.remove("hidden");
  $("history-table").innerHTML = `<p class="muted">Loading…</p>`;
  try {
    const jobs = await request("/history");
    if (!jobs.length) {
      $("history-table").innerHTML = `<p class="muted">No screenings yet. Results from Single Job and Bulk Screening will appear here.</p>`;
      return;
    }
    $("history-table").innerHTML = `<table class="users-table history-table">
      <thead><tr><th>Date</th><th>Type</th><th>Job description</th><th>Resumes</th><th>Shortlisted</th><th>Status</th><th></th></tr></thead>
      <tbody>${jobs.map((j) => {
        const done = !["processing", "queued"].includes(j.status);
        return `<tr>
          <td class="muted">${formatDateTime(j.created_at)}</td>
          <td>${j.kind === "bulk" ? `Bulk (${j.jd_count} JDs)` : "Single"}</td>
          <td><strong>${escapeHtml(j.title)}</strong></td>
          <td>${j.resume_count ?? "-"}</td>
          <td>${j.shortlisted_count ?? "-"}</td>
          <td>${statusBadge(j.status)}</td>
          <td class="actions"><div class="action-stack">
            <button class="btn small secondary" data-action="view" data-id="${j.job_id}">View</button>
            ${done ? `<a class="btn small secondary" href="${API_BASE}/export/${j.job_id}">Excel</a>` : ""}
            ${done ? `<button class="btn small danger" data-action="delete" data-id="${j.job_id}">Delete</button>` : ""}
          </div></td>
        </tr>`;
      }).join("")}</tbody>
    </table>`;
  } catch (err) {
    $("history-table").innerHTML = "";
    toast(err.message);
  }
}

async function showHistoryJob(jobId) {
  try {
    const job = await request(`/history/${jobId}`);
    const results = job.groups.flatMap((g) => g.results);
    const failed = results.filter((r) => r.status === "failed").length;

    let html = `<div class="card history-head">
      <div>
        <h2 class="card-title">${escapeHtml(job.title)}</h2>
        <div class="muted">${formatDateTime(job.created_at)} · ${job.kind === "bulk" ? "Bulk screening" : "Single job"} · Threshold ${job.threshold}${job.must_have?.length ? ` · Must-have: ${job.must_have.map(escapeHtml).join(", ")}` : ""}</div>
      </div>
      ${statusBadge(job.status)}
    </div>`;

    if (!job.groups.length) {
      html += `<div class="notice">No results were saved for this screening${job.status === "interrupted" ? " because the server restarted while it was running" : ""}.</div>`;
    } else {
      html += renderStats([
        [job.resume_count, "Resumes"],
        [job.jd_count, job.jd_count === 1 ? "Job description" : "Job descriptions"],
        [job.shortlisted_count ?? 0, "Shortlisted"],
        [failed, "Failed"],
      ]);
      html += actionButtons(job.job_id, job.download_url, "Download shortlisted resumes (.zip)");
      if (!job.download_url && job.shortlisted_count) {
        html += `<div class="notice">Resume files were deleted after 7 days. The scores and the Excel report are still available.</div>`;
      }
      html += withFilters(renderGroups(job.groups, job.threshold));
    }

    $("history-detail-body").innerHTML = html;
    initFilters($("history-detail-body"));
    $("history-list").classList.add("hidden");
    $("history-detail").classList.remove("hidden");
    window.scrollTo({ top: 0 });
  } catch (err) {
    toast(err.message);
  }
}

$("history-back").addEventListener("click", loadHistory);

$("history-table").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id } = btn.dataset;

  if (action === "view") return showHistoryJob(id);
  if (action === "delete") {
    if (!confirm("Delete this screening and its files? This cannot be undone.")) return;
    try {
      await postJson(`/history/${id}`, undefined, "DELETE");
      toast("Screening deleted", "success");
      loadHistory();
    } catch (err) {
      toast(err.message);
    }
  }
});

// ---------- Account ----------
$("logout-btn").addEventListener("click", async () => {
  try { await postJson("/auth/logout"); } catch { /* already logged out */ }
  location.replace("login.html");
});

const pwModal = $("change-pw-modal");
$("change-pw-open").addEventListener("click", () => {
  $("change-pw-form").reset();
  pwModal.classList.remove("hidden");
  $("current-pw").focus();
});
$("change-pw-cancel").addEventListener("click", () => pwModal.classList.add("hidden"));

$("change-pw-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await postJson("/auth/change-password", {
      current_password: $("current-pw").value,
      new_password: $("new-pw").value,
    });
    pwModal.classList.add("hidden");
    toast("Password changed", "success");
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Admin ----------
function formatDate(seconds) {
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    day: "numeric", month: "short", year: "numeric",
  });
}

async function loadUsers() {
  try {
    const users = await request("/admin/users");
    $("users-body").innerHTML = users.map((u) => {
      const isMe = u.id === currentUser.id;
      return `<tr>
        <td><strong>${escapeHtml(u.username)}</strong>${isMe ? ' <span class="muted">(you)</span>' : ""}</td>
        <td><span class="badge ${u.is_admin ? "ok" : "neutral"}">${u.is_admin ? "Admin" : "Recruiter"}</span></td>
        <td class="muted">${formatDate(u.created_at)}</td>
        <td class="actions">
          <button class="btn small secondary" data-action="reset" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Reset password</button>
          ${isMe ? "" : `<button class="btn small danger" data-action="delete" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Delete</button>`}
        </td>
      </tr>`;
    }).join("");
  } catch (err) {
    toast(err.message);
  }
}

$("create-user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const user = await postJson("/admin/users", {
      username: $("new-username").value.trim(),
      password: $("new-password").value,
      is_admin: $("new-is-admin").checked,
    });
    $("create-user-form").reset();
    toast(`Account "${user.username}" created`, "success");
    loadUsers();
  } catch (err) {
    toast(err.message);
  }
});

$("users-body").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id, name } = btn.dataset;

  try {
    if (action === "delete") {
      if (!confirm(`Delete the account "${name}"? They will no longer be able to log in.`)) return;
      await postJson(`/admin/users/${id}`, undefined, "DELETE");
      toast(`Account "${name}" deleted`, "success");
    } else if (action === "reset") {
      const password = prompt(`New password for "${name}" (min 8 characters):`);
      if (password === null) return;
      await postJson(`/admin/users/${id}/reset-password`, { password });
      toast(`Password for "${name}" was reset`, "success");
    }
    loadUsers();
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Start ----------
async function init() {
  try {
    currentUser = await request("/auth/me");
  } catch {
    return;
  }
  $("user-name").textContent = `👤 ${currentUser.username}`;
  $("admin-tab").classList.toggle("hidden", !currentUser.is_admin);
  document.body.classList.remove("auth-pending");
  checkHealth();
  restoreLastBulkJob();
}

init();
