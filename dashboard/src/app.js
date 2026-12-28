(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtNum = (n) => new Intl.NumberFormat('en-US').format(Number(n) || 0);
  const fmtTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  };
  const timeAgo = (iso) => {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '—';
    const m = Math.floor((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    return h < 24 ? h + 'h ago' : Math.floor(h / 24) + 'd ago';
  };
  const fmtDur = (s) => {
    s = Number(s) || 0;
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm';
  };

  /* Inline SVG icon library (zero external CDN dependency) */
  const ICO = {
    check:   '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></svg>',
    block:   '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/></svg>',
    eye:     '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    shield:  '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/></svg>',
    warn:    '<svg viewBox="0 0 24 24"><path d="M12 9v4m0 4h.01"/><path d="M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.5L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
    lock:    '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    arrowUp: '<svg viewBox="0 0 24 24"><path d="M7 17 17 7M9 7h8v8"/></svg>',
    up:      '<svg viewBox="0 0 24 24"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>',
    down:    '<svg viewBox="0 0 24 24"><path d="M12 5v14m0 0 6-6m-6 6-6-6"/></svg>',
    chart:   '<svg viewBox="0 0 24 24"><path d="M3 12h4l2.5-7 4 14L16 12h5"/></svg>',
    globe:   '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
    swap:    '<svg viewBox="0 0 24 24"><path d="M7 10V4l-4 4 4 4M17 14v6l4-4-4-4M3 8h13M21 16H8"/></svg>',
    search:  '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    more:    '<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="19" r="1.5" fill="currentColor"/></svg>',
    close:   '<svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>'
  };

  function statusPill(decision, labelOverride) {
    if (decision === 'allowed' || decision === 'pass' || decision === 'connected') {
      return '<span class="status-pill lime">' + ICO.check + esc(labelOverride || (decision === 'allowed' ? 'Allowed' : decision === 'pass' ? 'Pass' : 'Connected')) + '</span>';
    }
    if (decision === 'blocked' || decision === 'fail' || decision === 'disconnected' || decision === 'error') {
      return '<span class="status-pill coral">' + ICO.block + esc(labelOverride || (decision === 'blocked' ? 'Blocked' : decision === 'fail' ? 'Fail' : 'Offline')) + '</span>';
    }
    if (decision === 'would_block' || decision === 'warn' || decision === 'observe') {
      return '<span class="status-pill amber">' + ICO.eye + esc(labelOverride || (decision === 'would_block' ? 'Would block' : decision === 'warn' ? 'Warn' : 'Observe')) + '</span>';
    }
    if (decision === 'enforce' || decision === 'beta') {
      return '<span class="status-pill violet">' + ICO.shield + esc(labelOverride || (decision === 'enforce' ? 'Enforce' : 'Beta')) + '</span>';
    }
    return '<span class="status-pill neutral">' + ICO.lock + esc(labelOverride || 'Read-only') + '</span>';
  }

  /* ============================================================
     Tauri 2 IPC Bridge (Original 15-command contract)
     ============================================================ */
  const hasTauri = () => !!(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function');
  const api = {
    call(cmd, args = {}) {
      if (!hasTauri()) throw new Error('BACKEND_UNAVAILABLE');
      return window.__TAURI__.core.invoke(cmd, args);
    },
    getDashboardSnapshot() { return this.call('get_dashboard_snapshot'); },
    listActivityEvents(filters) { return this.call('list_activity_events', { filters }); },
    getEventDetails(id) { return this.call('get_event_details', { id }); },
    getPolicySummary() { return this.call('get_policy_summary'); },
    updatePolicy(patch) { return this.call('update_policy', { patch }); },
    reloadPolicy() { return this.call('reload_policy'); },
    setEnforcementMode(mode) { return this.call('set_enforcement_mode', { mode }); },
    getConnections() { return this.call('get_connections'); },
    runConnectionDiagnostics() { return this.call('run_connection_diagnostics'); },
    getUsageSummary(range) { return this.call('get_usage_summary', { range }); },
    getSettings() { return this.call('get_settings'); },
    saveSettings(settings) { return this.call('save_settings', { settings }); },
    testEngineConnection(url, inspectionToken) { return this.call('test_engine_connection', { url, inspectionToken }); },
    getDiagnosticsLogs() { return this.call('get_diagnostics_logs'); },
    exportActivity(filters) { return this.call('export_activity', { filters }); }
  };

  /* ============================================================
     Labelled Preview Dataset (only when Tauri bridge absent)
     ============================================================ */
  function buildPreviewData() {
    const now = Date.now();
    const agents = ['research-agent','code-agent','ops-agent','finance-agent','support-agent','analyst-agent'];
    const routes = ['/v1/chat/completions','/v1/messages','/v1/embeddings','/v1/files','/mcp/tools/call','/mcp/tools/list'];
    const tools = ['fs:read_file','github:create_issue','web:search','db:query','slack:post_message','stripe:create_charge'];
    const reasons = {
      route_not_allowlisted: 'Route not allowlisted',
      rate_limit_exceeded: 'Rate limit exceeded',
      duplicate_write: 'Duplicate write',
      loop_detected: 'Loop detected',
      mcp_tool_write_blocked: 'MCP write tool blocked',
      mcp_tool_read_only: 'MCP read-only allowed',
      allowed_by_policy: 'Allowed by policy'
    };
    const rKeys = ['route_not_allowlisted','rate_limit_exceeded','duplicate_write','loop_detected','mcp_tool_write_blocked'];
    let seed = 20261227;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];

    const events = [];
    for (let i = 0; i < 64; i++) {
      const r = rnd();
      const decision = r < 0.74 ? 'allowed' : r < 0.88 ? 'blocked' : 'would_block';
      const agent = pick(agents);
      const route = pick(routes);
      const isMcp = route.startsWith('/mcp/');
      const tool = isMcp ? pick(tools) : null;
      const reason = decision === 'allowed' ? (isMcp ? 'mcp_tool_read_only' : 'allowed_by_policy') : pick(rKeys);
      const ts = new Date(now - (i * 23 + Math.floor(rnd() * 19)) * 60000).toISOString();
      const id = 'req_' + (0x100000 + Math.floor(rnd() * 0x8fffff)).toString(16);
      const latencyMs = 6 + Math.floor(rnd() * 24);
      events.push({
        id, timestamp: ts, agent, route, tool, decision, reason,
        reasonLabel: reasons[reason] || reason,
        latencyMs,
        policySource: decision === 'allowed' ? 'global.default.allow' : 'global.enforcement.' + reason.split('_')[0],
        request: {
          id, method: route.includes('list') ? 'GET' : 'POST', path: route,
          headers: { 'content-type':'application/json', 'x-agent-id': agent, 'authorization':'Bearer ••••••••' },
          bodyPreview: isMcp
            ? JSON.stringify({ jsonrpc:'2.0', id, method:'tools/call', params:{ name: tool, arguments:{ limit: 20 } } }, null, 2)
            : JSON.stringify({ model:'gpt-4.1-mini', messages:[{ role:'user', content:'Summarize report.' }], max_tokens: 600 }, null, 2),
          responseStatus: decision === 'blocked' ? 403 : 200
        },
        evidence: decision === 'allowed'
          ? [{ label:'Matched rule', value:'global.default.allow' }]
          : [{ label:'Matched rule', value:'global.enforcement.' + reason.split('_')[0] }, { label:'Action', value: decision === 'blocked' ? 'Blocked before upstream' : 'Logged only (observe mode)' }]
      });
    }
    events.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    /* Heatmap: 6 hour rows x 7 days (Mon..Sun) */
    const heatmap = [
      [1,1,2,3,2,1,0],
      [1,2,3,4,4,2,1],
      [2,4,4,5,4,3,1],
      [2,3,3,5,4,2,1],
      [2,2,3,4,5,2,1],
      [1,1,1,2,2,1,0]
    ];

    return {
      engine: {
        status:'connected', mode:'enforce', version:'0.9.4',
        url:'http://127.0.0.1:8787', latencyMs:12, uptimeSeconds:184320,
        lastHandshake:new Date(now - 9000).toISOString(), authenticated:true,
        nodeVersion:'v22.11.0', pid:4821
      },
      metrics: {
        requestsProcessed:18432, allowed:16904, blocked:742, wouldBlock:786,
        activeAgents:6, apiRequests:12840, mcpRequests:5592, deltaPct:12.6
      },
      budget: {
        monthlyLimitUsd:500, spentUsd:312.48,
        rateLimit:{ limit:1200, window:'1m', current:348 },
        tokens:{ limit:2000000, used:1240000 }
      },
      heatmap,
      events,
      policies: {
        routePermissions:[
          { route:'/v1/chat/completions', methods:['POST'], agents:['*'], action:'allow', source:'global.routes' },
          { route:'/v1/messages', methods:['POST'], agents:['*'], action:'allow', source:'global.routes' },
          { route:'/v1/files', methods:['POST','DELETE'], agents:['research-agent'], action:'block', source:'global.routes' },
          { route:'/mcp/tools/list', methods:['GET','POST'], agents:['*'], action:'allow', source:'mcp.discovery' },
          { route:'/mcp/tools/call', methods:['POST'], agents:['*'], action:'allow', source:'mcp.tool_policy' }
        ],
        rateLimits:[
          { id:'rl-global', scope:'global', limit:1200, window:'1m', current:348, action:'block', source:'global.limits' },
          { id:'rl-files', scope:'route:/v1/files', limit:30, window:'1m', current:12, action:'block', source:'route.overrides' }
        ],
        budgets:[
          { id:'b-global', scope:'global', limitUsd:500, spentUsd:312.48, window:'monthly', action:'block', source:'global.budget' }
        ],
        loopDetection:{ enabled:true, threshold:6, windowSeconds:60, action:'block', keyBy:'agent + route' },
        writeDedup:{ enabled:true, ttlSeconds:300, key:'agent + method + path + body_hash', action:'block' },
        mcpTools:[
          { name:'fs:read_file', server:'filesystem', readOnly:true, action:'allow', calls:1840 },
          { name:'web:search', server:'web', readOnly:true, action:'allow', calls:920 },
          { name:'github:create_issue', server:'github', readOnly:false, action:'block', calls:620 },
          { name:'stripe:create_charge', server:'stripe', readOnly:false, action:'block', calls:310 },
          { name:'slack:post_message', server:'slack', readOnly:false, action:'block', calls:840 }
        ],
        modes:{
          observe:{ description:'Evaluate policy and log would-block events without blocking traffic.', active:false },
          enforce:{ description:'Block disallowed traffic at the Node.js engine boundary.', active:true }
        }
      },
      connections: {
        api:{ status:'connected', baseUrl:'http://127.0.0.1:8787', routes:8, lastDiscovery:new Date(now - 86000).toISOString(), discovery:'beta' },
        mcp:{ status:'connected', transport:'HTTP', endpoint:'http://127.0.0.1:8788/mcp', tools:5, lastDiscovery:new Date(now - 74000).toISOString(), discovery:'beta' },
        health:[
          { name:'Engine HTTP reachability', status:'pass', detail:'127.0.0.1:8787 responded in 12 ms' },
          { name:'Inspection authentication', status:'pass', detail:'Token accepted' },
          { name:'API route discovery', status:'warn', detail:'Beta — 8 routes discovered, 1 unverified' },
          { name:'MCP tool discovery', status:'warn', detail:'Beta — 5 tools discovered' },
          { name:'Audit log writable', status:'pass', detail:'/var/lib/agentguard/events.jsonl' }
        ],
        routes:[
          { route:'/v1/chat/completions', methods:'POST', source:'http-api', discovery:'confirmed', requests:8420 },
          { route:'/v1/messages', methods:'POST', source:'http-api', discovery:'confirmed', requests:3120 },
          { route:'/v1/files', methods:'POST, DELETE', source:'http-api', discovery:'confirmed', requests:1490 },
          { route:'/v1/batches', methods:'POST', source:'http-api', discovery:'unverified', requests:980 },
          { route:'/mcp/tools/call', methods:'POST', source:'http-mcp', discovery:'confirmed', requests:2482 }
        ]
      },
      usage: {
        ranges: {
          today: { label:'Today', labels:['00','04','08','12','16','20'], primary:[120,165,240,310,285,220], compare:[90,130,180,210,195,160], verifiedPrevented:54, potentialPrevented:48, duplicateWrites:16, loopBlocks:7 },
          '7d':  { label:'7d',    labels:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], primary:[420,510,480,690,610,540,490], compare:[310,360,340,420,390,330,290], verifiedPrevented:148, potentialPrevented:162, duplicateWrites:44, loopBlocks:19 },
          '30d': { label:'30d',   labels:['Mar','Apr','May','Jun','Jul','Aug'], primary:[480,690,920,640,510,740], compare:[320,460,590,410,390,480], verifiedPrevented:498, potentialPrevented:528, duplicateWrites:142, loopBlocks:62 },
          all:   { label:'All',   labels:['Q1','Q2','Q3','Q4'], primary:[2400,3100,3800,4500], compare:[1800,2200,2600,2950], verifiedPrevented:742, potentialPrevented:786, duplicateWrites:214, loopBlocks:96 }
        },
        byAgent:[
          { name:'research-agent', prevented:412 },
          { name:'code-agent', prevented:286 },
          { name:'ops-agent', prevented:198 },
          { name:'finance-agent', prevented:144 }
        ],
        byRoute:[
          { name:'/v1/chat/completions', prevented:338 },
          { name:'/mcp/tools/call', prevented:264 },
          { name:'/v1/files', prevented:198 },
          { name:'/v1/batches', prevented:121 }
        ],
        byTool:[
          { name:'github:create_issue', prevented:142 },
          { name:'stripe:create_charge', prevented:96 },
          { name:'slack:post_message', prevented:78 },
          { name:'fs:read_file', prevented:44 }
        ]
      },
      settings: {
        engineUrl:'http://127.0.0.1:8787',
        authConfigured:true,
        authTokenMasked:'ag_inspect_••••••7f3a',
        refreshInterval:5,
        appearance:{ density:'comfortable' },
        logLevel:'info',
        configPath:'/etc/agentguard/policy.yaml',
        dbPath:'/var/lib/agentguard/events.jsonl',
        logs:[
          { ts:new Date(now - 60000).toISOString(), level:'info', msg:'Attached to engine http://127.0.0.1:8787' },
          { ts:new Date(now - 34000).toISOString(), level:'warn', msg:'Route discovery is beta: 1 route unverified' },
          { ts:new Date(now - 8000).toISOString(), level:'info', msg:'Snapshot loaded cleanly' }
        ]
      }
    };
  }

  /* ============================================================
     State
     ============================================================ */
  const state = {
    screen: 'overview',
    range: '30d',
    filter: 'all',
    search: '',
    policyTab: 'routes',
    previewBanner: true,
    backend: { available: false, status: 'boot', preview: false, error: null },
    settingsDraft: null
  };
  let DATA = null;

  /* ============================================================
     Toast / Modal / Drawer
     ============================================================ */
  function toast(msg, tone = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + tone;
    el.textContent = msg;
    $('#toastRoot').appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }

  function openModal({ title, body, confirmLabel = 'Confirm', danger = false, onConfirm }) {
    $('#modalRoot').innerHTML =
      '<div class="overlay" data-modal-bg><div class="modal" role="dialog" aria-modal="true">' +
        '<div class="modal-head"><h3>' + esc(title) + '</h3>' +
        '<button class="mini-circle" data-modal-close aria-label="Close">' + ICO.close + '</button></div>' +
        '<p class="small" style="color:var(--text-2);line-height:1.55">' + body + '</p>' +
        '<div class="modal-error" id="modalErr"></div>' +
        '<div class="modal-actions">' +
          '<button class="btn btn-sm" data-modal-close>Cancel</button>' +
          '<button class="btn btn-sm ' + (danger ? 'btn-danger' : 'btn-lime') + '" data-modal-ok>' + esc(confirmLabel) + '</button>' +
        '</div></div></div>';
    document.body.classList.add('no-scroll');
    const close = () => { $('#modalRoot').innerHTML = ''; document.body.classList.remove('no-scroll'); };
    $$('[data-modal-close]').forEach((b) => b.onclick = close);
    $('[data-modal-bg]').onmousedown = (e) => { if (e.target.hasAttribute('data-modal-bg')) close(); };
    $('[data-modal-ok]').onclick = async () => {
      try { await onConfirm(); close(); }
      catch (err) {
        const er = $('#modalErr');
        er.textContent = err.message || String(err);
        er.classList.add('show');
      }
    };
  }

  function openDrawer(title, html) {
    $('#drawerRoot').innerHTML =
      '<div class="overlay drawer-overlay" data-drawer-bg><aside class="drawer" role="dialog" aria-modal="true">' +
        '<div class="modal-head"><h3>' + esc(title) + '</h3>' +
        '<button class="mini-circle" data-drawer-close aria-label="Close">' + ICO.close + '</button></div>' +
        html +
      '</aside></div>';
    document.body.classList.add('no-scroll');
    const close = () => {
      const ov = $('#drawerRoot .drawer-overlay');
      if (!ov) { $('#drawerRoot').innerHTML = ''; document.body.classList.remove('no-scroll'); return; }
      ov.classList.add('closing');
      setTimeout(() => { $('#drawerRoot').innerHTML = ''; document.body.classList.remove('no-scroll'); }, 190);
    };
    $('[data-drawer-close]').onclick = close;
    $('[data-drawer-bg]').onmousedown = (e) => { if (e.target.hasAttribute('data-drawer-bg')) close(); };
  }

  async function openEventDrawer(id) {
    const e = (DATA.events || []).find((x) => x.id === id);
    if (!e) return;
    let detail = null;
    if (state.backend.available) {
      try { detail = await api.getEventDetails(id); }
      catch (err) { toast('Could not load event evidence: ' + String(err), 'coral'); }
    }
    const raw = detail && detail.event ? detail.event : {};
    const r = { ...(e.request || {}), ...((detail && detail.request) || {}) };
    const evidence = (detail && detail.evidence) || e.evidence || [];
    const evidenceHtml = evidence.length
      ? '<h4 class="small muted" style="margin:14px 0 8px">Decision evidence</h4><div class="kv">' +
        evidence.map((item) => '<div class="kv-row"><span class="k">' + esc(item.label) + '</span><span class="v">' + esc(item.value) + '</span></div>').join('') +
        '</div>'
      : '';
    openDrawer('Event ' + e.id,
      '<div style="margin-bottom:14px">' + statusPill(e.decision) + '</div>' +
      '<div class="detail-grid">' +
        '<div><span class="k">Agent</span><span class="v mono">' + esc(e.agent || raw.agentId || 'unverified') + '</span></div>' +
        '<div><span class="k">Time</span><span class="v mono">' + esc(fmtTime(e.timestamp)) + '</span></div>' +
        '<div><span class="k">Route</span><span class="v mono">' + esc(e.route || raw.path || '—') + '</span></div>' +
        '<div><span class="k">Method</span><span class="v mono">' + esc(r.method || raw.method || '—') + '</span></div>' +
        '<div><span class="k">Reason</span><span class="v">' + esc(e.reasonLabel || e.reason || raw.reason || '—') + '</span></div>' +
        '<div><span class="k">Policy source</span><span class="v mono">' + esc(e.policySource || raw.routeKey || '—') + '</span></div>' +
      '</div>' + evidenceHtml +
      '<h4 style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-3);margin:14px 0 8px">Request payload</h4>' +
      '<pre class="code">' + esc((r.method || 'GET') + ' ' + (r.path || e.route || '/') + '\n\n' + (r.bodyPreview || 'Body preview not retained by the audit store.')) + '</pre>'
    );
  }

  /* ============================================================
     Charts: Dual-line SVG + Purple Heatmap Grid
     ============================================================ */
  function renderDualChart(el, rangeObj) {
    if (!el || !rangeObj) return;
    const labels = rangeObj.labels || rangeObj.series?.labels || [];
    const pVals = rangeObj.primary || rangeObj.series?.primary || [];
    const cVals = rangeObj.compare || rangeObj.series?.compare || [];
    if (labels.length < 2 || pVals.length < 2 || cVals.length < 2) {
      el.innerHTML = '<div class="note">Historical time-series data is not collected by this engine. The counters below are all-time audit totals.</div>';
      return;
    }
    const W = 420, H = 190, padL = 12, padR = 12, padT = 16, padB = 26;
    const maxV = Math.max(...pVals, ...cVals, 1) * 1.12;
    const xFor = (i) => padL + (i * (W - padL - padR)) / Math.max(1, labels.length - 1);
    const yFor = (v) => padT + (1 - v / maxV) * (H - padT - padB);
    const smoothPath = (vals) => {
      const pts = vals.map((v, i) => [xFor(i), yFor(v)]);
      if (pts.length < 2) return '';
      let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
      for (let i = 0; i < pts.length - 1; i++) {
        const cx = ((pts[i][0] + pts[i + 1][0]) / 2).toFixed(1);
        d += ' C ' + cx + ' ' + pts[i][1].toFixed(1) + ', ' + cx + ' ' + pts[i + 1][1].toFixed(1) + ', ' + pts[i + 1][0].toFixed(1) + ' ' + pts[i + 1][1].toFixed(1);
      }
      return d;
    };
    const areaFor = (line) => line + ' L ' + xFor(pVals.length - 1).toFixed(1) + ' ' + (H - padB) + ' L ' + padL + ' ' + (H - padB) + ' Z';
    const pZero = pVals.map(() => 0);
    const cZero = cVals.map(() => 0);
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const initP = smoothPath(reduceMotion ? pVals : pZero);
    const initC = smoothPath(reduceMotion ? cVals : cZero);
    const initArea = areaFor(initP);
    const gradId = 'limeGlow_' + Math.random().toString(36).slice(2, 7);
    const xLbls = labels.map((l, i) => '<text x="' + xFor(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" fill="#6c6f82" font-size="10" font-family="Inter,sans-serif">' + esc(l) + '</text>').join('');

    el.innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
        '<defs><linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="#d5ff66" stop-opacity=".22"/>' +
          '<stop offset="100%" stop-color="#d5ff66" stop-opacity="0"/>' +
        '</linearGradient></defs>' +
        '<path class="chart-area-path" d="' + initArea + '" fill="url(#' + gradId + ')"/>' +
        '<path class="chart-line-cmp" d="' + initC + '" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="1.5" stroke-dasharray="4 4"/>' +
        '<path class="chart-line-pri" d="' + initP + '" fill="none" stroke="#d5ff66" stroke-width="2.1" stroke-linecap="round"/>' +
        '<line id="cl" x1="0" y1="' + padT + '" x2="0" y2="' + (H - padB) + '" stroke="rgba(255,255,255,.2)" stroke-dasharray="3 3" opacity="0"/>' +
        '<circle id="cp" r="4" fill="#d5ff66" stroke="#121216" stroke-width="2" opacity="0"/>' +
        '<circle id="cc" r="3.5" fill="#fff" stroke="#121216" stroke-width="1.8" opacity="0"/>' +
        xLbls +
      '</svg>' +
      '<div class="chart-tip" id="ctip"></div>';

    const svg = el.querySelector('svg');
    const tip = el.querySelector('#ctip');
    const cl = el.querySelector('#cl'), cp = el.querySelector('#cp'), cc = el.querySelector('#cc');
    svg.addEventListener('pointermove', (ev) => {
      const rect = svg.getBoundingClientRect();
      const rx = ((ev.clientX - rect.left) / rect.width) * W;
      const idx = Math.max(0, Math.min(labels.length - 1, Math.round(((rx - padL) / (W - padL - padR)) * (labels.length - 1))));
      const px = xFor(idx), py = yFor(pVals[idx]), cy = yFor(cVals[idx]);
      cl.setAttribute('x1', px); cl.setAttribute('x2', px); cl.setAttribute('opacity', '1');
      cp.setAttribute('cx', px); cp.setAttribute('cy', py); cp.setAttribute('opacity', '1');
      cc.setAttribute('cx', px); cc.setAttribute('cy', cy); cc.setAttribute('opacity', '1');
      tip.innerHTML = '<div class="t-sub">' + esc(labels[idx]) + '</div>' +
        '<div class="t-row"><span class="t-bar" style="background:#d5ff66"></span>' + fmtNum(pVals[idx]) + ' allowed</div>' +
        '<div class="t-row"><span class="t-bar" style="background:#9ca3af"></span>' + fmtNum(cVals[idx]) + ' flagged</div>';
      tip.style.left = ((px / W) * rect.width) + 'px';
      tip.style.top = ((py / H) * rect.height) + 'px';
      tip.classList.add('show');
    });
    svg.addEventListener('pointerleave', () => {
      cl.setAttribute('opacity', '0'); cp.setAttribute('opacity', '0'); cc.setAttribute('opacity', '0');
      tip.classList.remove('show');
    });

    // Animate both curves smoothly from 0 baseline up to current values (~950ms)
    if (!reduceMotion) {
      const pri = svg.querySelector('.chart-line-pri');
      const cmp = svg.querySelector('.chart-line-cmp');
      const area = svg.querySelector('.chart-area-path');
      const dur = 950;
      const delay = 140;
      const t0 = performance.now() + delay;
      const easeOut = (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t));
      function frame(now) {
        if (!el.isConnected) return;
        if (now < t0) { requestAnimationFrame(frame); return; }
        const p = Math.min(1, (now - t0) / dur);
        const e = easeOut(p);
        const curP = pVals.map((v) => v * e);
        const curC = cVals.map((v) => v * e);
        const pStr = smoothPath(curP);
        if (pri) pri.setAttribute('d', pStr);
        if (area) area.setAttribute('d', areaFor(pStr));
        if (cmp) cmp.setAttribute('d', smoothPath(curC));
        if (p < 1) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }
  }

  function renderHeatmap(el, matrix) {
    if (!el) return;
    if (!Array.isArray(matrix) || matrix.length === 0) {
      el.innerHTML = '<div class="small muted">Hourly activity history is not collected by the current engine.</div>';
      return;
    }
    const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
    const hours = ['1 pm','2 pm','3 pm','4 pm','5 pm','6 pm'];
    let html = '<div></div>' + days.map((d) => '<div class="hm-day">' + d + '</div>').join('');
    matrix.forEach((row, rIdx) => {
      html += '<div class="hm-hour">' + hours[rIdx] + '</div>';
      row.forEach((lvl, cIdx) => {
        const count = (lvl * 64) + ((rIdx + 1) * (cIdx + 3) * 5);
        const hd = 320 + ((rIdx + cIdx) * 28);
        html += '<div class="hm-cell hm-' + lvl + '" style="--hd:' + hd + 'ms" data-hm="' + days[cIdx] + ' · ' + hours[rIdx] + ' — ' + fmtNum(count) + ' reqs" title="' + days[cIdx] + ' ' + hours[rIdx] + ': ' + fmtNum(count) + ' requests"></div>';
      });
    });
    el.innerHTML = html;
  }

  /* ============================================================
     Chrome & Screens
     ============================================================ */
  function updateChrome() {
    $$('.nav-pill').forEach((b) => b.classList.toggle('active', b.dataset.nav === state.screen));
    const m = DATA && DATA.engine ? DATA.engine.mode : '—';
    const mp = $('#topbarMode');
    if (mp) {
      mp.className = 'status-pill ' + (m === 'enforce' ? 'violet' : 'amber') + ' hide-sm';
      mp.innerHTML = (m === 'enforce' ? ICO.shield : ICO.eye) + esc(m.charAt(0).toUpperCase() + m.slice(1) + ' mode');
    }
    const fe = $('#footerEngine');
    if (fe && DATA && DATA.engine) fe.textContent = DATA.engine.url + ' · v' + DATA.engine.version + ' · ' + DATA.engine.latencyMs + 'ms';
  }

  function renderPreviewBanner() {
    if (!state.backend.preview || !state.previewBanner) return '';
    return '<div class="banner"><div class="banner-left">' + ICO.warn +
      '<span><strong>Preview data</strong> — no Tauri engine detected. Mutating actions call the IPC contract and report unavailable honestly.</span></div>' +
      '<button data-action="dismiss-banner" aria-label="Dismiss">' + ICO.close + '</button></div>';
  }

  function renderOverview() {
    const d = DATA, m = d.metrics, e = d.engine;
    const rangeObj = state.backend.preview ? (d.usage.ranges[state.range] || d.usage.ranges['30d']) : d.usage.ranges.all;
    const total = Math.max(1, m.requestsProcessed);
    const allowedPct = ((m.allowed / total) * 100).toFixed(1);
    const wouldBlockPct = ((m.wouldBlock / total) * 100).toFixed(1);
    const blockedPct = ((m.blocked / total) * 100).toFixed(1);
    const rangeControl = state.backend.preview
      ? '<div class="segmented" role="group" aria-label="Range">' + [['today','Today'],['7d','Week'],['30d','Month'],['all','Year']].map(([id,lbl]) => '<button class="' + (state.range === id ? 'active' : '') + '" data-range="' + id + '">' + lbl + '</button>').join('') + '</div>'
      : '<div class="segmented"><button class="active" disabled>All-time</button></div>';
    const deltaMarkup = m.deltaPct == null ? '<span class="kpi-delta">No historical baseline</span>' :
      '<span class="kpi-delta" data-count-float="' + m.deltaPct + '" data-prefix="+" data-suffix="%">+' + m.deltaPct + '%</span>';
    const agentMarkup = m.activeAgents == null ? 'Not tracked' : fmtNum(m.activeAgents);
    const recent = (d.events || []).slice(0, 5);

    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row ag-enter" style="--d:0ms">' +
        '<h1 class="welcome-title">Overview <span>Execution safety</span></h1>' +
        rangeControl +
      '</div>' +
      '<section class="kpi-band">' +
        '<div>' +
          '<div class="kpi-label">Requests processed <span class="live-pulse" style="display:inline-flex;border-radius:999px">' + statusPill('connected', 'Engine connected') + '</span></div>' +
          '<div class="kpi-value ag-enter" style="--d:70ms"><span data-count="' + m.requestsProcessed + '">' + fmtNum(m.requestsProcessed) + '</span>' + deltaMarkup + '</div>' +
          '<div class="kpi-sub">Agent attribution: <strong>' + agentMarkup + '</strong> · Uptime: <strong>' + esc(fmtDur(e.uptimeSeconds)) + '</strong></div>' +
          '<div class="kpi-actions">' +
            '<button class="btn btn-white" data-action="diagnostics">' + ICO.up + 'Diagnostics</button>' +
            '<button class="btn btn-lime" data-nav="activity">' + ICO.down + 'Activity</button>' +
            '<button class="glass-circle" data-nav="policies" title="Policies" aria-label="Policies">' + ICO.more + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="breakdown">' +
          '<div class="breakdown-top">' +
            '<div class="breakdown-metric"><div class="m-val" data-count="' + m.allowed + '">' + fmtNum(m.allowed) + '</div><div class="small muted">Allowed</div></div>' +
            '<div class="breakdown-metric"><div class="m-val" data-count="' + m.wouldBlock + '">' + fmtNum(m.wouldBlock) + '</div><div class="small muted">Would block</div></div>' +
            '<div class="breakdown-metric"><div class="m-val" style="color:var(--coral)" data-count="' + m.blocked + '">' + fmtNum(m.blocked) + '</div><div class="small muted">Blocked</div></div>' +
          '</div>' +
          '<div class="breakdown-avg"><span>Decision mix</span></div>' +
          '<div class="breakdown-bars">' +
            '<div class="b-col"><div class="b-meta"><strong>' + allowedPct + '%</strong> Allowed</div><div class="bar-solid"></div></div>' +
            '<div class="b-col"><div class="b-meta"><strong>' + wouldBlockPct + '%</strong> Would block</div><div class="bar-stripes" style="--n:16">' + Array.from({length:16},(_,i)=>'<i style="--sd:'+(220+i*24)+'ms"></i>').join('') + '</div></div>' +
            '<div class="b-col"><div class="b-meta"><strong>' + blockedPct + '%</strong> Blocked</div><div class="bar-stripes dim" style="--n:6">' + Array.from({length:6},(_,i)=>'<i style="--sd:'+(600+i*32)+'ms"></i>').join('') + '</div></div>' +
          '</div>' +
          '<div class="breakdown-dates"><span>All-time audit totals</span><span>Dashboard roundtrip · ' + esc(e.latencyMs) + 'ms</span></div>' +
        '</div>' +
      '</section>' +
      '<section class="bento-3">' +
        '<article class="card ag-enter" style="--d:160ms">' +
          '<div class="card-head"><div class="card-title">' + ICO.chart + 'Analytics</div><button class="mini-circle" data-nav="usage" aria-label="Open usage">' + ICO.arrowUp + '</button></div>' +
          '<div class="chart-wrap" id="ovChart"></div>' +
        '</article>' +
        '<article class="card ag-enter" style="--d:230ms">' +
          '<div class="card-head"><div class="card-title">' + ICO.globe + 'Activity by time</div><button class="mini-circle" data-nav="activity" aria-label="Open activity">' + ICO.arrowUp + '</button></div>' +
          '<div class="heatmap-wrap"><div class="heatmap" id="ovHeatmap"></div></div>' +
        '</article>' +
        '<article class="card ag-enter" style="--d:300ms">' +
          '<div class="card-head"><div class="card-title">' + ICO.swap + 'Recent events</div><button class="mini-circle" data-action="quick-search" aria-label="Search events">' + ICO.search + '</button></div>' +
          '<div class="recent-list">' +
            recent.map((ev, idx) =>
              '<div class="recent-row" style="--rd:' + (380 + idx * 55) + 'ms" data-event-id="' + esc(ev.id) + '">' +
                '<div class="recent-main"><div class="recent-name">' + esc(ev.tool || ev.route) + '</div><div class="recent-sub">' + esc(ev.agent) + '</div></div>' +
                statusPill(ev.decision) +
                '<div class="recent-val">' + esc(timeAgo(ev.timestamp)) + '</div>' +
              '</div>'
            ).join('') +
          '</div>' +
        '</article>' +
      '</section>';

    renderDualChart($('#ovChart'), rangeObj);
    renderHeatmap($('#ovHeatmap'), d.heatmap);
    runCountUps($('#main'));
  }

  function runCountUps(root) {
    if (!root) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dur = 880;
    const t0 = performance.now();
    const ints = [...root.querySelectorAll('[data-count]')].map((el) => ({
      el, target: Number(el.dataset.count) || 0
    }));
    const flts = [...root.querySelectorAll('[data-count-float]')].map((el) => ({
      el,
      target: Number(el.dataset.countFloat) || 0,
      pre: el.dataset.prefix || '',
      suf: el.dataset.suffix || '',
      dec: (String(el.dataset.countFloat).split('.')[1] || '').length
    }));
    if (!ints.length && !flts.length) return;
    const ease = (p) => (p === 1 ? 1 : 1 - Math.pow(2, -10 * p));
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const e = ease(p);
      ints.forEach(({ el, target }) => { el.textContent = fmtNum(Math.round(target * e)); });
      flts.forEach(({ el, target, pre, suf, dec }) => {
        el.textContent = pre + (target * e).toFixed(dec) + suf;
      });
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function renderActivity() {
    const q = state.search.trim().toLowerCase();
    const rows = (DATA.events || []).filter((e) => {
      if (state.filter !== 'all' && e.decision !== state.filter) return false;
      if (!q) return true;
      return [e.agent, e.route, e.tool || '', e.reasonLabel || '', e.id].some((v) => String(v).toLowerCase().includes(q));
    });

    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row">' +
        '<h1 class="welcome-title">Activity <span>Decision log</span></h1>' +
        '<button class="btn btn-sm" data-action="export-csv">' + ICO.down + 'Export CSV</button>' +
      '</div>' +
      '<div class="card toolbar">' +
        '<div class="search-box">' + ICO.search + '<input class="input" id="actSearch" type="search" placeholder="Search agent, route, tool or request ID…" value="' + esc(state.search) + '" /></div>' +
        '<div class="segmented" role="tablist">' +
          '<button class="' + (state.filter === 'all' ? 'active' : '') + '" data-filter="all">All</button>' +
          '<button class="' + (state.filter === 'allowed' ? 'active' : '') + '" data-filter="allowed">' + ICO.check + 'Allowed</button>' +
          '<button class="' + (state.filter === 'blocked' ? 'active' : '') + '" data-filter="blocked">' + ICO.block + 'Blocked</button>' +
          '<button class="' + (state.filter === 'would_block' ? 'active' : '') + '" data-filter="would_block">' + ICO.eye + 'Would block</button>' +
        '</div>' +
      '</div>' +
      '<div class="card table-card">' +
        '<div class="card-head"><div class="card-title">' + ICO.chart + 'Events (' + fmtNum(rows.length) + ')</div></div>' +
        '<div class="table-scroll"><table><thead><tr><th>Time</th><th>Agent</th><th>Route / Tool</th><th>Decision</th><th>Reason</th><th>Latency</th></tr></thead><tbody>' +
          (rows.length ? rows.map((e) =>
            '<tr class="row-click" data-event-id="' + esc(e.id) + '">' +
              '<td class="mono nowrap">' + esc(timeAgo(e.timestamp)) + '</td>' +
              '<td class="mono" style="color:#fff">' + esc(e.agent) + '</td>' +
              '<td class="mono">' + esc(e.route) + (e.tool ? '<div class="small muted">' + esc(e.tool) + '</div>' : '') + '</td>' +
              '<td>' + statusPill(e.decision) + '</td>' +
              '<td>' + esc(e.reasonLabel || e.reason) + '</td>' +
              '<td class="mono">' + (e.latencyMs == null ? '—' : esc(e.latencyMs) + 'ms') + '</td>' +
            '</tr>'
          ).join('') : '<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-3)">No events match your filters.</td></tr>') +
        '</tbody></table></div>' +
      '</div>';
  }

  function renderPolicies() {
    const p = DATA.policies;
    const activeMode = DATA.engine.mode;
    let body = '';
    if (state.policyTab === 'routes') {
      body = '<div class="card table-card"><div class="card-head"><div class="card-title">Route permissions</div>' + statusPill('neutral', 'Read-only') + '</div>' +
        '<div class="table-scroll"><table><thead><tr><th>Route</th><th>Methods</th><th>Agents</th><th>Action</th><th>Source</th></tr></thead><tbody>' +
        (p.routePermissions.length ? p.routePermissions.map((r) => '<tr><td class="mono" style="color:#fff">' + esc(r.route) + '</td><td class="mono">' + esc(r.methods.join(', ')) + '</td><td>' + esc(r.agents.join(', ')) + '</td><td>' + statusPill(r.action === 'allow' ? 'allowed' : 'blocked', r.action === 'allow' ? 'Allow' : 'Block') + '</td><td class="mono">' + esc(r.source) + '</td></tr>').join('') :
          '<tr><td colspan="5" style="text-align:center;padding:28px;color:var(--text-3)">No explicit route allow rules. Unmatched requests follow the default policy: ' + esc(p.defaultPolicy || 'deny') + '.</td></tr>') +
        '</tbody></table></div></div>';
    } else if (state.policyTab === 'mcp') {
      body = '<div class="card"><div class="card-head"><div class="card-title">MCP tool discovery</div>' + statusPill('neutral', 'Not implemented') + '</div>' +
        '<p class="note">AgentGuard can protect configured HTTP MCP paths, but this desktop build does not enumerate MCP servers or tools. No tool-level allow/block claims are shown.</p></div>';
    } else {
      body = '<div class="bento-2">' +
        '<div class="card"><div class="card-head"><div class="card-title">Loop detection</div><button class="switch ' + (p.loopDetection.enabled ? 'on' : '') + '" data-toggle-policy="loopDetection.enabled" aria-label="Toggle loop detection"></button></div>' +
          '<div class="kv"><div class="kv-row"><span class="k">Threshold</span><span class="v">' + Math.round(p.loopDetection.threshold * 100) + '% similarity</span></div><div class="kv-row"><span class="k">Window</span><span class="v">' + p.loopDetection.windowSeconds + 's</span></div><div class="kv-row"><span class="k">Key</span><span class="v">' + esc(p.loopDetection.keyBy) + '</span></div></div></div>' +
        '<div class="card"><div class="card-head"><div class="card-title">Write deduplication</div><button class="switch ' + (p.writeDedup.enabled ? 'on' : '') + '" data-toggle-policy="writeDedup.enabled" aria-label="Toggle write deduplication"></button></div>' +
          '<div class="kv"><div class="kv-row"><span class="k">TTL</span><span class="v">' + p.writeDedup.ttlSeconds + 's</span></div><div class="kv-row"><span class="k">Key</span><span class="v">' + esc(p.writeDedup.key) + '</span></div><div class="kv-row"><span class="k">Action</span><span class="v">' + esc(p.writeDedup.action) + '</span></div></div></div>' +
      '</div>';
    }

    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row">' +
        '<h1 class="welcome-title">Policies <span>Enforcement rules</span></h1>' +
        '<button class="btn btn-sm" data-action="reload-policy">Reload policy</button>' +
      '</div>' +
      '<div class="mode-grid">' +
        '<button class="mode-card ' + (activeMode === 'observe' ? 'active' : '') + '" data-set-mode="observe"><strong>' + ICO.eye + 'Observe mode</strong><span>' + esc(p.modes.observe.description) + '</span></button>' +
        '<button class="mode-card ' + (activeMode === 'enforce' ? 'active' : '') + '" data-set-mode="enforce"><strong>' + ICO.shield + 'Enforce mode</strong><span>' + esc(p.modes.enforce.description) + '</span></button>' +
      '</div>' +
      '<div class="tabs">' +
        [['routes','Route permissions'],['mcp','MCP tools'],['guards','Loop & Dedup']].map(([id, lbl]) =>
          '<button class="btn btn-sm ' + (state.policyTab === id ? 'btn-white' : '') + '" data-policy-tab="' + id + '">' + lbl + '</button>'
        ).join('') +
      '</div>' + body +
      '<div class="note">Controls that mutate policy call the Rust Tauri IPC commands (<code>update_policy</code>, <code>set_enforcement_mode</code>, <code>reload_policy</code>) and never fake success when no engine is attached.</div>';
  }

  function renderConnections() {
    const c = DATA.connections, e = DATA.engine;
    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row">' +
        '<h1 class="welcome-title">Connections <span>Engine &amp; discovery</span></h1>' +
        '<button class="btn btn-lime btn-sm" data-action="diagnostics">' + ICO.shield + 'Run diagnostics</button>' +
      '</div>' +
      '<div class="bento-3">' +
        '<div class="card"><div class="card-head"><div class="card-title">Engine</div>' + statusPill(e.status) + '</div><div class="kv"><div class="kv-row"><span class="k">URL</span><span class="v">' + esc(e.url) + '</span></div><div class="kv-row"><span class="k">Version</span><span class="v">' + esc(e.version) + '</span></div><div class="kv-row"><span class="k">Node runtime</span><span class="v">' + esc(e.nodeVersion || 'Not reported') + '</span></div></div></div>' +
        '<div class="card"><div class="card-head"><div class="card-title">HTTP API</div>' + statusPill(c.api.status, 'Configured') + '</div><div class="kv"><div class="kv-row"><span class="k">Base URL</span><span class="v">' + esc(c.api.baseUrl) + '</span></div><div class="kv-row"><span class="k">Routes</span><span class="v">' + fmtNum(c.api.routes) + ' configured</span></div><div class="kv-row"><span class="k">Discovery</span><span class="v">Unavailable</span></div></div></div>' +
        '<div class="card"><div class="card-head"><div class="card-title">HTTP MCP</div>' + statusPill(c.mcp.status, c.mcp.status === 'disabled' ? 'Disabled' : 'Configured') + '</div><div class="kv"><div class="kv-row"><span class="k">Endpoint</span><span class="v">' + esc(c.mcp.endpoint) + '</span></div><div class="kv-row"><span class="k">Tools</span><span class="v">Discovery unavailable</span></div><div class="kv-row"><span class="k">Transport</span><span class="v">' + esc(c.mcp.transport || 'Streamable HTTP') + '</span></div></div></div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">Health &amp; diagnostics</div></div>' +
        c.health.map((h) => '<div class="health-row">' + statusPill(h.status) + '<div><div style="color:#fff;font-weight:500">' + esc(h.name) + '</div><div class="small muted">' + esc(h.detail) + '</div></div></div>').join('') +
      '</div>';
  }

  function renderUsage() {
    const r = state.backend.preview ? (DATA.usage.ranges[state.range] || DATA.usage.ranges['30d']) : DATA.usage.ranges.all;
    const rangeControl = state.backend.preview
      ? '<div class="segmented">' + [['today','Today'],['7d','7d'],['30d','30d'],['all','All']].map(([id,lbl]) => '<button class="' + (state.range === id ? 'active' : '') + '" data-range="' + id + '">' + lbl + '</button>').join('') + '</div>'
      : '<div class="segmented"><button class="active" disabled>All-time</button></div>';
    const barCard = (title, items) => {
      if (!items || !items.length) return '<div class="card"><div class="card-head"><div class="card-title">' + esc(title) + '</div></div><div class="note">Agent and tool attribution is not exposed by the current audit API.</div></div>';
      const mx = Math.max(...items.map((x) => x.prevented), 1);
      return '<div class="card"><div class="card-head"><div class="card-title">' + esc(title) + '</div></div><div class="bar-list">' +
        items.map((x) => '<div class="bar-row"><span class="name">' + esc(x.name) + '</span><span class="track"><i style="width:' + Math.max(4, Math.round((x.prevented / mx) * 100)) + '%"></i></span><span class="val">' + fmtNum(x.prevented) + '</span></div>').join('') +
      '</div></div>';
    };
    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row">' +
        '<h1 class="welcome-title">Usage <span>Prevented work</span></h1>' +
        rangeControl +
      '</div>' +
      '<div class="note">Counts are all-time audit totals. Historical day/week/month slicing, cost attribution and per-agent breakdowns are not currently collected.</div>' +
      '<div class="bento-4">' +
        '<div class="card stat-mini"><span class="k">Verified prevented</span><span class="v" style="color:var(--lime)" data-count="' + r.verifiedPrevented + '">' + fmtNum(r.verifiedPrevented) + '</span><span class="s">Blocked in enforce mode</span></div>' +
        '<div class="card stat-mini"><span class="k">Potential prevented</span><span class="v" style="color:var(--amber)" data-count="' + r.potentialPrevented + '">' + fmtNum(r.potentialPrevented) + '</span><span class="s">Would-block in observe</span></div>' +
        '<div class="card stat-mini"><span class="k">Duplicate writes</span><span class="v" data-count="' + r.duplicateWrites + '">' + fmtNum(r.duplicateWrites) + '</span><span class="s">Blocked by dedup</span></div>' +
        '<div class="card stat-mini"><span class="k">Loop blocks</span><span class="v" style="color:var(--violet-2)" data-count="' + r.loopBlocks + '">' + fmtNum(r.loopBlocks) + '</span><span class="s">Blocked by loop guard</span></div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">Prevented requests — ' + esc(r.label) + '</div>' + statusPill('neutral', 'Counts only · unpriced') + '</div><div class="chart-wrap tall" id="usChart"></div></div>' +
      '<div class="bento-3">' + barCard('By agent', DATA.usage.byAgent) + barCard('By route', DATA.usage.byRoute) + barCard('By tool', DATA.usage.byTool) + '</div>';
    renderDualChart($('#usChart'), r);
  }

  function renderSettings() {
    if (!state.settingsDraft) state.settingsDraft = clone(DATA.settings);
    const s = state.settingsDraft;
    $('#main').innerHTML =
      renderPreviewBanner() +
      '<div class="welcome-row"><h1 class="welcome-title">Settings <span>Engine &amp; auth</span></h1></div>' +
      '<div class="bento-2">' +
        '<div class="card" style="display:flex;flex-direction:column;gap:14px">' +
          '<div class="card-head"><div class="card-title">Connection</div>' + statusPill(s.authConfigured ? 'allowed' : 'would_block', s.authConfigured ? 'Token set' : 'No token') + '</div>' +
          '<div class="field"><label for="sUrl">Engine URL</label><input class="input" id="sUrl" value="' + esc(s.engineUrl) + '" /></div>' +
          '<div class="field"><label for="sTok">Replacement inspection token</label><input class="input" id="sTok" type="password" placeholder="•••••••• (leave blank to keep)" /></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button class="btn btn-lime btn-sm" data-action="save-settings">Save changes</button>' +
            '<button class="btn btn-sm" data-action="test-conn">Test connection</button>' +
          '</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><div class="card-title">Paths &amp; logs</div>' + statusPill('neutral', 'Read-only') + '</div>' +
          '<div class="kv">' +
            '<div class="kv-row"><span class="k">Policy path</span><span class="v">' + esc(s.configPath) + '</span></div>' +
            '<div class="kv-row"><span class="k">Audit log</span><span class="v">' + esc(s.dbPath) + '</span></div>' +
            '<div class="kv-row"><span class="k">Log level</span><span class="v">' + esc(s.logLevel) + '</span></div>' +
          '</div>' +
          '<div style="margin-top:14px"><button class="btn btn-sm" data-action="view-logs">View log availability</button></div>' +
        '</div>' +
      '</div>';
  }

  function renderAll() {
    updateChrome();
    if (state.screen === 'settings' && DATA) { renderSettings(); return; }
    if (state.backend.status === 'error' || state.backend.status === 'unauthorized') {
      $('#main').innerHTML = '<div class="blocking"><h2>' + (state.backend.status === 'unauthorized' ? 'Inspection token required' : 'Engine unreachable') + '</h2>' +
        '<p>' + esc(state.backend.error || 'No fake preview data is shown when Tauri IPC is active.') + '</p>' +
        '<div style="display:flex;gap:8px"><button class="btn btn-lime" data-action="retry">Retry</button></div></div>';
      return;
    }
    if (state.screen === 'overview') renderOverview();
    else if (state.screen === 'activity') renderActivity();
    else if (state.screen === 'policies') renderPolicies();
    else if (state.screen === 'connections') renderConnections();
    else if (state.screen === 'usage') renderUsage();
    else if (state.screen === 'settings') renderSettings();
    animateScreen($('#main'));
  }

  function animateScreen(root) {
    if (!root) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Stagger cards, mode-cards, welcome-row, tabs, notes (skip Overview ones already tagged)
    const blocks = root.querySelectorAll('.welcome-row:not(.ag-enter), .mode-card, .tabs, .card:not(.ag-enter), .note');
    blocks.forEach((el, i) => {
      el.classList.add('ag-enter');
      el.style.setProperty('--d', Math.min(i * 55, 360) + 'ms');
    });
    // Cascade table rows (capped to keep snappy < 0.7s)
    root.querySelectorAll('tbody tr').forEach((tr, i) => {
      tr.classList.add('ag-row-anim');
      tr.style.setProperty('--d', (120 + Math.min(i, 12) * 32) + 'ms');
    });
    // Cascade health diagnostic rows
    root.querySelectorAll('.health-row').forEach((hr, i) => {
      hr.style.setProperty('--d', (160 + i * 50) + 'ms');
    });
    // Stagger horizontal usage bar fills
    root.querySelectorAll('.bar-row .track i').forEach((bar, i) => {
      bar.style.setProperty('--bd', (180 + Math.min(i, 10) * 45) + 'ms');
    });
    // Trigger count-ups on non-overview screens (e.g. Usage)
    if (state.screen !== 'overview') runCountUps(root);
  }


  let activityRequestSeq = 0;
  let activitySearchTimer = null;
  async function refreshActivity() {
    if (!state.backend.available) { renderActivity(); return; }
    const seq = ++activityRequestSeq;
    const hadFocus = document.activeElement && document.activeElement.id === 'actSearch';
    const cursor = hadFocus ? document.activeElement.selectionStart : null;
    const result = await api.listActivityEvents({
      search: state.search || null,
      decision: state.filter === 'all' ? null : state.filter,
      limit: 100
    });
    if (seq !== activityRequestSeq) return;
    DATA.events = result.events || [];
    if (state.screen === 'activity') {
      renderActivity();
      if (hadFocus) {
        const input = $('#actSearch');
        if (input) { input.focus(); input.setSelectionRange(cursor, cursor); }
      }
    }
  }

  function navigate(screen, focusSearch = false) {
    state.screen = screen;
    renderAll();
    if (state.backend.available && screen === 'activity') {
      const focusActivitySearch = () => {
        if (!focusSearch || state.screen !== 'activity') return;
        const input = $('#actSearch');
        if (input) input.focus();
      };
      refreshActivity()
        .then(focusActivitySearch)
        .catch((err) => { toast(String(err), 'coral'); focusActivitySearch(); });
    }
    if (state.backend.available && screen === 'settings') {
      api.getSettings().then((settings) => {
        DATA.settings = settings;
        state.settingsDraft = clone(settings);
        if (state.screen === 'settings') renderSettings();
      }).catch((err) => toast(String(err), 'coral'));
    }
    const main = $('#main');
    if (main) {
      main.classList.remove('view-enter');
      void main.offsetWidth;
      main.classList.add('view-enter');
    }
  }

  /* ============================================================
     Events
     ============================================================ */
  document.addEventListener('click', async (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) { navigate(nav.dataset.nav); return; }

    const rng = e.target.closest('[data-range]');
    if (rng) { state.range = rng.dataset.range; renderAll(); return; }

    const flt = e.target.closest('[data-filter]');
    if (flt) { state.filter = flt.dataset.filter; if (state.backend.available) await refreshActivity().catch((err) => toast(String(err), 'coral')); else renderActivity(); return; }

    const ptab = e.target.closest('[data-policy-tab]');
    if (ptab) { state.policyTab = ptab.dataset.policyTab; renderPolicies(); return; }

    const evRow = e.target.closest('[data-event-id]');
    if (evRow) { openEventDrawer(evRow.dataset.eventId); return; }

    const modeBtn = e.target.closest('[data-set-mode]');
    if (modeBtn) {
      const next = modeBtn.dataset.setMode;
      if (next === DATA.engine.mode) return;
      openModal({
        title: 'Switch to ' + next + ' mode?',
        body: next === 'enforce' ? 'Disallowed traffic will be blocked at the Node.js engine boundary.' : 'Decisions will be logged without blocking traffic.',
        confirmLabel: 'Switch to ' + next,
        danger: next === 'enforce',
        onConfirm: async () => {
          if (!state.backend.available) throw new Error('AgentGuard engine not connected. Mode was not changed.');
          await api.setEnforcementMode(next);
          DATA.engine.mode = next;
          renderAll();
          toast('Mode updated to ' + next, 'lime');
        }
      });
      return;
    }

    const tog = e.target.closest('[data-toggle-policy]');
    if (tog) {
      const key = tog.dataset.togglePolicy;
      const cur = key === 'loopDetection.enabled' ? DATA.policies.loopDetection.enabled : DATA.policies.writeDedup.enabled;
      openModal({
        title: (!cur ? 'Enable ' : 'Disable ') + (key.includes('loop') ? 'loop detection' : 'write deduplication') + '?',
        body: 'This requests a live update from the Node.js engine through Tauri IPC.',
        confirmLabel: !cur ? 'Enable' : 'Disable',
        danger: cur,
        onConfirm: async () => {
          if (!state.backend.available) throw new Error('AgentGuard engine not connected. Policy was not modified.');
          const patch = key === 'loopDetection.enabled'
            ? { loopDetection: { enabled: !cur } }
            : { writeDedup: { enabled: !cur } };
          await api.updatePolicy(patch);
          DATA.policies = await api.getPolicySummary();
          renderPolicies();
          toast('Policy updated', 'lime');
        }
      });
      return;
    }

    const act = e.target.closest('[data-action]');
    if (!act) return;
    const a = act.dataset.action;
    if (a === 'dismiss-banner') { state.previewBanner = false; renderAll(); }
    else if (a === 'quick-search') { navigate('activity', true); }
    else if (a === 'refresh') { await bootstrap(); toast('Refreshed', state.backend.available ? 'lime' : ''); }
    else if (a === 'retry') { await bootstrap(); }
    else if (a === 'diagnostics') {
      if (!state.backend.available) { toast('Diagnostics unavailable — engine not connected.', 'coral'); return; }
      const res = await api.runConnectionDiagnostics();
      DATA.connections.health = (res && res.health) || [];
      navigate('connections');
      const failed = DATA.connections.health.filter((h) => h.status === 'fail').length;
      const warned = DATA.connections.health.filter((h) => h.status === 'warn').length;
      if (failed) toast('Diagnostics found ' + failed + ' failing check(s)', 'coral');
      else if (warned) toast('Diagnostics completed with warnings', 'amber');
      else toast('All diagnostics passed', 'lime');
    } else if (a === 'reload-policy') {
      if (!state.backend.available) { toast('Reload unavailable — engine not connected.', 'coral'); return; }
      await api.reloadPolicy();
      DATA = await api.getDashboardSnapshot();
      renderAll();
      toast('Policy reloaded from engine config', 'lime');
    } else if (a === 'test-conn') {
      if (!state.backend.available) { toast('Test unavailable — Tauri IPC not attached.', 'coral'); return; }
      const r = await api.testEngineConnection($('#sUrl').value.trim(), $('#sTok').value.trim() || null);
      toast(r && r.ok ? 'Engine reachable (' + r.latencyMs + 'ms)' : 'Connection failed', r && r.ok ? 'lime' : 'coral');
    } else if (a === 'save-settings') {
      openModal({
        title: 'Save settings?',
        body: 'Sends updated engine URL and optional replacement token to the Rust IPC layer.',
        confirmLabel: 'Save',
        onConfirm: async () => {
          if (!state.backend.available) throw new Error('AgentGuard engine not connected. Settings were not saved.');
          await api.saveSettings({ engineUrl: $('#sUrl').value.trim(), inspectionToken: $('#sTok').value.trim() || null });
          DATA = await api.getDashboardSnapshot();
          state.settingsDraft = null;
          toast('Settings saved', 'lime');
          renderAll();
        }
      });
    } else if (a === 'view-logs') {
      const logs = state.backend.available ? await api.getDiagnosticsLogs() : { entries: [], note: 'Logs require the live engine.' };
      const entries = (logs.entries || []).map((l) => l.ts + '  ' + String(l.level || 'info').toUpperCase() + '  ' + l.msg).join('\n');
      openDrawer('Diagnostics logs', '<p class="note">' + esc(logs.note || 'No retained diagnostic entries.') + '</p><pre class="code">' + esc(entries || 'No retained entries.') + '</pre>');
    } else if (a === 'export-csv') {
      if (state.backend.available) {
        api.exportActivity({ search: state.search, decision: state.filter === 'all' ? null : state.filter }).then(() => toast('Export started', 'lime')).catch((err) => toast(String(err), 'coral'));
      } else {
        const csv = ['timestamp,agent,route,tool,decision,reason'].concat(DATA.events.map((x) => [x.timestamp,x.agent,x.route,x.tool||'',x.decision,x.reason].map((v) => '"' + String(v).replace(/"/g,'""') + '"').join(','))).join('\n');
        const blob = new Blob([csv], { type:'text/csv' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob); link.download = 'agentguard-activity-preview.csv'; link.click();
        toast('Exported preview CSV', 'lime');
      }
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'actSearch') {
      state.search = e.target.value;
      if (state.backend.available) {
        if (activitySearchTimer) clearTimeout(activitySearchTimer);
        activitySearchTimer = setTimeout(() => refreshActivity().catch((err) => toast(String(err), 'coral')), 220);
      } else {
        const cursor = e.target.selectionStart;
        renderActivity();
        const inp = $('#actSearch');
        if (inp) { inp.focus(); inp.setSelectionRange(cursor, cursor); }
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('#modalRoot').innerHTML = '';
      const ov = $('#drawerRoot .drawer-overlay');
      if (ov) {
        ov.classList.add('closing');
        setTimeout(() => { $('#drawerRoot').innerHTML = ''; document.body.classList.remove('no-scroll'); }, 190);
      } else {
        $('#drawerRoot').innerHTML = '';
        document.body.classList.remove('no-scroll');
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); navigate('activity', true); }
  });

  async function bootstrap() {
    if (hasTauri()) {
      try {
        DATA = await api.getDashboardSnapshot();
        state.backend = { available: true, status: 'connected', preview: false, error: null };
      } catch (err) {
        const msg = String((err && err.message) || err);
        state.backend = { available: false, status: /unauthor/i.test(msg) ? 'unauthorized' : 'error', preview: false, error: msg };
        DATA = null;
      }
    } else {
      DATA = buildPreviewData();
      state.backend = { available: false, status: 'preview', preview: true, error: null };
    }
    renderAll();
  }

  bootstrap();
  let refreshInFlight = false;
  let lastRefreshAt = Date.now();
  setInterval(async () => {
    const refreshMs = Math.max(1000, Math.min(60000, Number(DATA && DATA.settings && DATA.settings.refreshInterval || 10) * 1000));
    if (!hasTauri() || !state.backend.available || refreshInFlight || document.hidden || Date.now() - lastRefreshAt < refreshMs) return;
    lastRefreshAt = Date.now();
    refreshInFlight = true;
    try {
      DATA = await api.getDashboardSnapshot();
      if (state.screen !== 'settings') renderAll();
    } catch (err) {
      const msg = String((err && err.message) || err);
      state.backend = { available: false, status: /unauthor/i.test(msg) ? 'unauthorized' : 'error', preview: false, error: msg };
      renderAll();
    } finally {
      refreshInFlight = false;
    }
  }, 1000);
})();
