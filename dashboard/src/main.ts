import "./style.css";
import { invoke, isTauri } from "@tauri-apps/api/core";

type Settings = { engineUrl: string; pollIntervalMs: number };
type Health = { ok: boolean; name: string; version: string; mode: string; uptimeSec: number };
type Stats = { allowed: number; blocked: number; wouldBlock: number; byReason: Record<string, number>; totalSpendUsd: number; totalEvents: number };
type Event = { id: number; ts: number; agentId: string; identity: string; method: string; path: string; routeKey: string; verdict: string; reason: string; spendUsd: number; detail?: string };
type Snapshot = { health: Health; stats: Stats; events: Event[]; fetchedAtMs: number };

const root = document.querySelector<HTMLDivElement>("#app")!;
root.innerHTML = `
<div class="app-shell">
  <aside class="rail">
    <a class="brand" href="#" aria-label="AgentGuard home"><span class="brand-symbol"><i></i><i></i><i></i><i></i></span><span class="brand-name">agentguard<span>.</span></span></a>
    <div class="rail-caption">WORKSPACE</div>
    <nav class="rail-nav">
      <button class="rail-link is-active" data-view="overview"><span class="rail-glyph">⌂</span><span>Overview</span><kbd>01</kbd></button>
      <button class="rail-link" id="activity-nav" data-view="activity"><span class="rail-glyph">≋</span><span>Activity log</span><kbd>02</kbd></button>
    </nav>
    <div class="rail-spacer"></div>
    <div class="rail-connection"><span class="connection-orb" id="side-pulse"></span><div><b id="side-status">Not connected</b><small id="side-version">Local engine</small></div><span class="rail-more">···</span></div>
    <div class="rail-foot"><span class="local-lock">⌑</span><span>LOCAL INSTANCE<br><small>NO CLOUD ACCOUNT</small></span></div>
  </aside>

  <main class="workspace">
    <header class="masthead">
      <div class="crumbs"><span>WORKSPACE</span><b>/</b><span>OVERVIEW</span></div>
      <div class="masthead-right"><span class="local-indicator"><i></i> LOCAL ONLY</span><span class="masthead-divider"></span><span class="status-pill" id="status-pill"><i></i><span>Disconnected</span></span><button class="avatar-button" id="settings-toggle" title="Connection settings">⚙</button></div>
    </header>

    <section class="page-intro">
      <div><div class="date-kicker">AGENTGUARD <span>·</span> OPERATIONS</div><h1>Control, without<br><em>the guesswork.</em></h1><p>Live visibility into the requests your agents make, and the decisions made at the edge.</p></div>
      <div class="intro-meta"><span class="meta-label">ENGINE STATUS</span><div class="intro-status"><span class="status-led" id="intro-led"></span><strong id="intro-state">Awaiting connection</strong></div><span class="meta-sub" id="last-updated">No recent sync</span></div>
    </section>

    <section class="connect-panel" id="connect-panel">
      <div class="connect-heading"><div><span class="section-index">01 / CONNECTION</span><h2>Connect your local engine</h2><p>Reads the running AgentGuard instance. It never starts another proxy or changes policy.</p></div><span class="loopback-stamp">↗ &nbsp; LOOPBACK ONLY</span></div>
      <div class="connect-fields">
        <label>ENGINE ADDRESS<input id="engine-url" value="http://127.0.0.1:8080" spellcheck="false"></label>
        <label>INSPECTION TOKEN<input id="inspection-token" type="password" placeholder="Paste inspection token" autocomplete="off"></label>
        <button class="connect-button" id="connect-btn">Connect <span>↗</span></button>
      </div>
      <div class="connect-note" id="connect-note">Your inspection token stays in app memory and is never written to dashboard settings.</div>
    </section>

    <section class="error-panel hidden" id="error-panel"><span class="error-mark">!</span><div><b id="error-title">Engine unavailable</b><p id="error-message">Start AgentGuard and check your connection settings.</p></div><button id="retry-btn">Try again <span>↗</span></button></section>

    <section class="overview-grid">
      <article class="feature-card total-card">
        <div class="card-topline"><span class="section-index">02 / TRAFFIC</span><span class="card-context">RETAINED AUDIT WINDOW</span></div>
        <div class="total-copy"><div><span class="metric-caption">Requests inspected</span><div class="feature-number" id="metric-total">—</div></div><div class="total-mark"><span>AG</span><small>EDGE<br>CONTROL</small></div></div>
        <div class="traffic-track"><span class="track-allowed" id="traffic-allowed"></span><span class="track-blocked" id="traffic-blocked"></span><span class="track-would" id="traffic-would"></span></div>
        <div class="traffic-legend"><span><i class="legend-allow"></i>Allowed <b id="legend-allowed">—</b></span><span><i class="legend-block"></i>Blocked <b id="legend-blocked">—</b></span><span><i class="legend-would"></i>Would block <b id="legend-would">—</b></span></div>
      </article>

      <article class="metric-tile allowed-tile"><div class="tile-head"><span class="tile-icon">↗</span><span class="tile-label">ALLOWED</span></div><strong id="metric-allowed">—</strong><p>Forwarded by policy</p><div class="tile-accent allow-accent"></div></article>
      <article class="metric-tile blocked-tile"><div class="tile-head"><span class="tile-icon">⊘</span><span class="tile-label">BLOCKED</span></div><strong id="metric-blocked">—</strong><p>Stopped before upstream</p><div class="tile-accent block-accent"></div></article>
      <article class="metric-tile observe-tile"><div class="tile-head"><span class="tile-icon">◷</span><span class="tile-label">WOULD BLOCK</span></div><strong id="metric-would">—</strong><p>Observe mode · still forwarded</p><div class="tile-accent observe-accent"></div></article>

      <article class="surface activity-surface" id="activity-section">
        <div class="surface-heading"><div><span class="section-index">03 / AUDIT TRAIL</span><h2>Recent activity</h2></div><div class="surface-meta"><span id="event-count">Latest 50 events</span><span class="live-dot"></span></div></div>
        <div class="table-scroll"><table><thead><tr><th>REQUEST</th><th>AGENT</th><th>DECISION</th><th>POLICY REASON</th><th>TIME</th></tr></thead><tbody id="events-body"><tr><td colspan="5" class="empty">Connect to an engine to load audit events.</td></tr></tbody></table></div>
      </article>

      <aside class="insight-column">
        <article class="surface mode-surface"><div class="surface-heading"><div><span class="section-index">04 / POLICY</span><h2>Enforcement mode</h2></div><span class="mode-symbol">◈</span></div><div class="mode-display"><span class="mode-led" id="mode-dot"></span><strong id="mode-value">—</strong></div><p id="mode-description">Connect to inspect the active engine mode.</p><div class="mode-details"><div><span>Engine version</span><b id="engine-version">—</b></div><div><span>Uptime</span><b id="engine-uptime">—</b></div></div></article>
        <article class="surface reasons-surface"><div class="surface-heading"><div><span class="section-index">05 / SIGNALS</span><h2>Block reasons</h2></div><span class="reason-total" id="reason-total">—</span></div><div id="reasons-list" class="reasons-list"><div class="empty">No data yet.</div></div></article>
        <div class="scope-note"><span>i</span><p>AgentGuard evaluates traffic routed through its proxy. Requests that bypass it are outside this view.</p></div>
      </aside>
    </section>
    <footer><span>AGENTGUARD DESKTOP <b>·</b> OPTIONAL LOCAL INTERFACE</span><span>BUILT FOR OPERATORS, NOT NOISE.</span></footer>
  </main>
</div>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tauri = isTauri();
let settings: Settings = { engineUrl: "http://127.0.0.1:8080", pollIntervalMs: 3000 };
let token = "";
let pollTimer: number | undefined;
let busy = false;

function setStatus(kind: "connected" | "unauthorized" | "unavailable", label: string) {
  $("status-pill").className = "status-pill " + kind;
  $("status-pill").querySelector("span")!.textContent = label;
  $("side-pulse").className = "connection-orb " + (kind === "connected" ? "is-online" : "");
  $("side-status").textContent = label;
  $("intro-state").textContent = kind === "connected" ? "Engine online" : label;
  $("intro-led").className = "status-led " + kind;
}
function formatTime(ts: number) { const date = new Date(ts); return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }
function duration(seconds: number) { const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60); return h ? h + "h " + m + "m" : m + "m " + (seconds % 60) + "s"; }
function errorMessage(error: unknown): { kind: string; message: string } {
  if (typeof error === "string") { try { const parsed = JSON.parse(error); return { kind: parsed.kind ?? "unavailable", message: parsed.message ?? error }; } catch { return { kind: "unavailable", message: error }; } }
  if (error && typeof error === "object") { const e = error as { kind?: string; message?: string }; return { kind: e.kind ?? "unavailable", message: e.message ?? "The engine request failed." }; }
  return { kind: "unavailable", message: String(error) };
}
function showError(error: unknown) {
  const e = errorMessage(error), unauthorized = e.kind.toLowerCase().includes("unauthorized");
  $("error-title").textContent = unauthorized ? "Inspection token rejected" : "AgentGuard unavailable";
  $("error-message").textContent = e.message;
  $("error-panel").classList.remove("hidden");
  setStatus(unauthorized ? "unauthorized" : "unavailable", unauthorized ? "Unauthorized" : "Disconnected");
  $("side-version").textContent = "Check local engine";
}
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]!); }
function render(snapshot: Snapshot) {
  const s = snapshot.stats;
  $("metric-total").textContent = s.totalEvents.toLocaleString();
  $("metric-allowed").textContent = s.allowed.toLocaleString();
  $("metric-blocked").textContent = s.blocked.toLocaleString();
  $("metric-would").textContent = s.wouldBlock.toLocaleString();
  $("legend-allowed").textContent = s.allowed.toLocaleString();
  $("legend-blocked").textContent = s.blocked.toLocaleString();
  $("legend-would").textContent = s.wouldBlock.toLocaleString();
  const total = Math.max(s.allowed + s.blocked + s.wouldBlock, 1);
  $("traffic-allowed").style.width = (s.allowed / total * 100) + "%";
  $("traffic-blocked").style.width = (s.blocked / total * 100) + "%";
  $("traffic-would").style.width = (s.wouldBlock / total * 100) + "%";
  $("mode-value").textContent = snapshot.health.mode.toUpperCase();
  $("mode-dot").className = "mode-led " + (snapshot.health.mode === "enforce" ? "is-enforce" : "is-observe");
  $("mode-description").textContent = snapshot.health.mode === "observe" ? "Policy violations are recorded as would-block decisions and ordinarily continue upstream. Authentication and protocol hard errors can still block." : "Configured policy violations are blocked before reaching the upstream service.";
  $("engine-version").textContent = snapshot.health.version;
  $("engine-uptime").textContent = duration(snapshot.health.uptimeSec);
  $("side-version").textContent = snapshot.health.version;
  $("event-count").textContent = snapshot.events.length + " recent events · retained history is bounded";
  $("events-body").innerHTML = snapshot.events.length ? snapshot.events.map((event) => {
    const verdict = event.verdict.toLowerCase(), label = verdict === "would_block" ? "WOULD BLOCK" : verdict.toUpperCase();
    return '<tr><td><div class="request-cell"><b>' + escapeHtml(event.method) + '</b><span>' + escapeHtml(event.path) + '</span></div></td><td>' + escapeHtml(event.agentId || "unknown") + '</td><td><span class="verdict ' + verdict + '">' + label + '</span></td><td class="reason-cell" title="' + escapeHtml(event.detail ?? event.reason) + '">' + escapeHtml(event.reason.replaceAll("_", " ")) + '</td><td class="time-cell">' + formatTime(event.ts) + '</td></tr>';
  }).join("") : '<tr><td colspan="5" class="empty">No audit events in the retained window.</td></tr>';
  const reasons = Object.entries(s.byReason ?? {}).sort((a,b) => b[1]-a[1]).slice(0,6);
  const maxReason = Math.max(...reasons.map(([,count]) => count), 1);
  $("reason-total").textContent = reasons.reduce((n,[,count]) => n+count,0).toLocaleString();
  $("reasons-list").innerHTML = reasons.length ? reasons.map(([name,count],i) => '<div class="reason-item"><div class="reason-line"><span>' + escapeHtml(name.replaceAll("_"," ")) + '</span><b>' + count.toLocaleString() + '</b></div><div class="reason-meter"><i style="width:' + (count/maxReason*100) + '%"></i></div></div>').join("") : '<div class="empty">No policy blocks recorded.</div>';
  $("last-updated").textContent = "Synced " + new Date(snapshot.fetchedAtMs).toLocaleTimeString();
  $("error-panel").classList.add("hidden");
  setStatus("connected", "Connected");
}
async function inspect() {
  if (!tauri || !token || busy) return;
  busy = true;
  try { const snapshot = await invoke<Snapshot>("inspect_engine", { baseUrl: settings.engineUrl, token }); render(snapshot); }
  catch (error) { showError(error); } finally { busy = false; }
}
async function connect() {
  if (!tauri) { $("error-title").textContent = "Desktop runtime required"; $("error-message").textContent = "Launch this interface with npm run tauri dev to connect to AgentGuard."; $("error-panel").classList.remove("hidden"); return; }
  const url = $("engine-url") as HTMLInputElement, secret = $("inspection-token") as HTMLInputElement;
  const next = { engineUrl: url.value.trim().replace(/\/$/, ""), pollIntervalMs: settings.pollIntervalMs };
  if (!secret.value.trim()) { showError({ kind: "unauthorized", message: "Enter the inspection token from your AgentGuard configuration." }); return; }
  try {
    settings = await invoke<Settings>("save_settings", { settings: next });
    token = secret.value.trim(); secret.value = "";
    await inspect();
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = window.setInterval(inspect, settings.pollIntervalMs);
  } catch (error) { showError(error); }
}
$("connect-btn").addEventListener("click", connect);
$("retry-btn").addEventListener("click", inspect);
$("settings-toggle").addEventListener("click", () => $("connect-panel").classList.toggle("collapsed"));
$("activity-nav").addEventListener("click", () => $("activity-section").scrollIntoView({ behavior: "smooth", block: "start" }));
if (tauri) {
  invoke<Settings>("load_settings").then((loaded) => { settings = loaded; ($("engine-url") as HTMLInputElement).value = settings.engineUrl; $("connect-note").textContent = "Inspection token is held in memory only. Engine URL and polling interval are stored in local app settings."; }).catch(showError);
} else {
  $("connect-note").textContent = "Preview mode only. Launch with the Tauri desktop runtime to connect to AgentGuard.";
}
