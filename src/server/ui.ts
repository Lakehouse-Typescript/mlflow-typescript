export function renderMlflowHome(reviewUser = "default"): string {
  const reviewUserAttribute = reviewUser
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MLflow Tracking</title>
  <style>
    :root{color-scheme:light;--ink:#182230;--muted:#697586;--line:#e4e8ee;--panel:#fff;--canvas:#f6f8fb;--blue:#315be8;--green:#18865d;--red:#bb3d45}
    *{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--ink);font:14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    button,input{font:inherit}button{cursor:pointer}.topbar{height:64px;background:#fff;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:0 28px;position:sticky;top:0;z-index:2}
    .brand{display:flex;align-items:center;gap:12px;font-size:18px;font-weight:700;letter-spacing:-.03em}.brand-mark{width:28px;height:28px;border-radius:9px;background:linear-gradient(135deg,#5477ff,#883fe8);display:grid;place-items:center;color:white;font-size:16px}
    .top-actions{display:flex;align-items:center;gap:10px}.server-state{color:var(--green);font-size:12px;font-weight:600;display:flex;align-items:center;gap:7px}.server-state:before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
    .layout{display:grid;grid-template-columns:264px minmax(0,1fr);min-height:calc(100vh - 64px)}.sidebar{background:#fff;border-right:1px solid var(--line);padding:22px 14px;display:flex;flex-direction:column;gap:18px}.side-heading{display:flex;align-items:center;justify-content:space-between;padding:0 9px;color:#3d4a5b;font-size:12px;text-transform:uppercase;letter-spacing:.08em;font-weight:700}.side-search{width:100%;border:1px solid var(--line);border-radius:8px;padding:9px 11px;background:#fff;color:var(--ink);outline:none}.side-search:focus,.field:focus{border-color:#91a8ff;box-shadow:0 0 0 3px #315be81a}.experiment-list{display:flex;flex-direction:column;gap:3px;overflow:auto}.experiment-item{display:flex;gap:10px;align-items:center;width:100%;text-align:left;border:0;border-radius:8px;background:transparent;padding:10px;color:#39475a}.experiment-item:hover{background:#f3f5fa}.experiment-item.selected{background:#edf1ff;color:#244bd2;font-weight:600}.experiment-glyph{width:24px;height:24px;display:grid;place-items:center;background:#f0f2f7;border-radius:7px;color:#66758a}.experiment-item.selected .experiment-glyph{background:#dce5ff;color:#315be8}.experiment-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.side-footer{margin-top:auto;border-top:1px solid var(--line);padding:14px 10px 0;color:#8490a1;font-size:12px}
    main{padding:30px clamp(20px,4vw,56px);min-width:0;max-width:1500px;width:100%;margin:0 auto}.toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:26px}.eyebrow{color:var(--muted);font-size:12px;font-weight:600;letter-spacing:.04em}.title{margin:4px 0 0;font-size:28px;letter-spacing:-.04em}.actions{display:flex;gap:9px;align-items:center}.button{border:1px solid var(--line);background:white;border-radius:8px;padding:9px 13px;color:#2e3a4b;font-weight:600}.button:hover{background:#f8f9fb}.button.primary{border-color:var(--blue);background:var(--blue);color:#fff}.button.primary:hover{background:#244bd2}.button.small{padding:7px 10px;font-size:12px}.tabs{display:flex;gap:22px;border-bottom:1px solid var(--line);margin-bottom:20px}.tab{border:0;background:transparent;color:var(--muted);font-weight:600;padding:0 2px 12px;border-bottom:2px solid transparent}.tab.active{color:var(--blue);border-bottom-color:var(--blue)}
    .summary-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-bottom:20px}.summary-card,.panel{background:var(--panel);border:1px solid var(--line);border-radius:11px}.summary-card{padding:17px 18px}.summary-label{font-size:12px;color:var(--muted)}.summary-value{font-size:24px;font-weight:700;letter-spacing:-.04em;margin-top:7px}.panel{overflow:hidden}.panel-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px;border-bottom:1px solid var(--line)}.panel-title{font-weight:700}.panel-subtitle{font-size:12px;color:var(--muted);margin-top:3px}.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}th{text-align:left;padding:10px 18px;color:#758195;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;background:#fbfcfd;border-bottom:1px solid var(--line)}td{padding:12px 18px;border-bottom:1px solid #eef0f4;color:#3d4a5b}tbody tr{cursor:pointer}tbody tr:hover{background:#fafbfe}tbody tr:last-child td{border-bottom:0}.run-name{font-weight:600;color:#263449}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}.status{display:inline-flex;align-items:center;gap:6px;border-radius:99px;padding:4px 8px;background:#edf8f2;color:var(--green);font-size:11px;font-weight:700}.status:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}.status.failed{background:#fff0f0;color:var(--red)}.status.running{background:#fff6e7;color:#a26508}.empty{padding:38px 20px;text-align:center;color:var(--muted)}.empty strong{display:block;color:#364255;margin-bottom:5px}.detail-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;padding:18px}.detail-section h3{font-size:12px;color:#728095;text-transform:uppercase;letter-spacing:.06em;margin:0 0 10px}.kv{display:grid;grid-template-columns:minmax(70px,.8fr) minmax(0,1.2fr);gap:8px 12px;font-size:12px}.kv-key{color:#7a8798;overflow-wrap:anywhere}.kv-value{color:#334155;overflow-wrap:anywhere}.trace-preview{margin:0;padding:10px;background:#f8fafc;border:1px solid var(--line);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;max-height:280px;overflow:auto}.model-list{display:grid;gap:10px;padding:16px}.model-card{border:1px solid var(--line);border-radius:9px;padding:14px 16px;background:#fff;display:flex;align-items:center;justify-content:space-between;gap:12px}.model-name{font-weight:700}.model-description{font-size:12px;color:var(--muted);margin-top:3px}.model-meta{font-size:12px;color:var(--muted)}.notice{color:var(--muted);font-size:12px;margin-top:10px}.error-banner{display:none;background:#fff0f0;border:1px solid #f3c5c8;color:#8f2931;padding:10px 13px;border-radius:8px;margin-bottom:16px}.error-banner.visible{display:block}
    .trace-timeline{position:relative;width:180px;height:8px;border-radius:999px;background:#edf0f5;overflow:hidden}.trace-bar{position:absolute;top:0;height:100%;min-width:2px;border-radius:999px;background:#5477ed}.trace-bar.error{background:var(--red)}.trace-name-cell{min-width:180px;max-width:240px;white-space:normal}.trace-link-list{display:flex;gap:5px;flex-wrap:wrap;max-width:220px}.trace-link{white-space:nowrap}.linked-highlight{background:#eef2ff!important;outline:1px solid #91a8ff}.assessment-list{display:grid;gap:10px;padding:16px}.assessment-card{border:1px solid var(--line);border-radius:9px;padding:14px;background:#fff}.assessment-header{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}.assessment-header strong{color:#263449}.assessment-meta{font-size:12px;color:var(--muted)}
    .prompt-editor{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;padding:18px}.prompt-field{display:grid;gap:6px;color:#536174;font-size:12px;font-weight:600}.field{width:100%;border:1px solid var(--line);border-radius:8px;padding:9px 11px;background:#fff;color:var(--ink);outline:none}.prompt-field textarea{min-height:90px;resize:vertical;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}.prompt-field.wide{grid-column:1/-1}.prompt-version-list{display:grid;gap:8px;padding:14px}.prompt-version-button{width:100%;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);padding:11px 13px;text-align:left;display:flex;justify-content:space-between;gap:10px}.prompt-version-button:hover,.prompt-version-button.selected{border-color:#91a8ff;background:#f7f8ff}.prompt-alias-row{display:flex;gap:8px;padding:12px 14px;align-items:center}.prompt-alias-row .field{max-width:220px}.prompt-preview{margin:0 14px 14px}.prompt-card{cursor:pointer;text-align:left;width:100%}
    @media(max-width:850px){.layout{grid-template-columns:220px minmax(0,1fr)}main{padding:24px 18px}.summary-grid{grid-template-columns:1fr}.detail-grid{grid-template-columns:1fr}.prompt-editor{grid-template-columns:1fr}.prompt-field.wide{grid-column:auto}}
    @media(max-width:620px){.topbar{padding:0 16px}.layout{grid-template-columns:1fr}.sidebar{border-right:0;border-bottom:1px solid var(--line);padding:14px}.side-footer{display:none}.experiment-list{max-height:130px}.toolbar{align-items:flex-start;flex-direction:column}.actions{width:100%}.title{font-size:24px}.summary-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.summary-card{padding:12px}.summary-value{font-size:18px}.summary-label{font-size:10px}.detail-grid{gap:22px}}
</style>
<style>
  .metric-chart-grid{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .metric-chart{min-width:0;border:1px solid var(--line);border-radius:9px;padding:13px 15px;background:#fff}
  .metric-chart-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
  .metric-chart-title{font-size:13px;font-weight:700;overflow-wrap:anywhere}
  .metric-chart-meta{font-size:11px;color:var(--muted);white-space:nowrap}
  .metric-chart-svg{display:block;width:100%;height:auto;overflow:visible}
  .metric-chart-axis{stroke:#e4e8ee;stroke-width:1}
  .metric-chart-label{fill:#8490a1;font:10px ui-monospace,SFMono-Regular,Menlo,monospace}
  .metric-chart-line{fill:none;stroke:#4569e8;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
  .metric-chart-point{fill:#4569e8}
  .run-image-section{grid-column:1/-1}.run-image-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .run-image-card{min-width:0;border:1px solid var(--line);border-radius:9px;padding:13px 15px;background:#fff}
  .run-image-controls{display:flex;align-items:center;gap:10px;margin:8px 0;color:var(--muted);font-size:12px}
  .run-image-controls select{max-width:180px}.run-image-preview{display:block;width:100%;max-height:420px;object-fit:contain;border-radius:7px;background:#f4f6fa}
  @media(max-width:900px){.metric-chart-grid,.run-image-grid{grid-template-columns:1fr}}
    .issue-detail-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;padding:16px}
    .issue-detail-fields .wide{grid-column:1/-1}
    .issue-schedule-actions{display:flex;gap:6px;align-items:center}.issue-schedule-error{white-space:normal;min-width:220px;max-width:360px;overflow-wrap:anywhere}
    @media(max-width:700px){.issue-detail-fields{grid-template-columns:1fr}.issue-detail-fields .wide{grid-column:auto}}
    .review-layout{display:grid;grid-template-columns:minmax(230px,.7fr) minmax(0,1.6fr);gap:16px;align-items:start}
    .review-queue-card{width:100%;text-align:left;cursor:pointer}.review-queue-card.selected{border-color:#91a8ff;background:#f7f8ff}
    .review-question-list{display:grid;gap:12px;padding:16px}.review-question{display:grid;gap:7px;border:1px solid var(--line);border-radius:9px;padding:14px;background:#fff}
    .review-question-title{font-weight:700;color:#2e3a4b}.review-question-hint{font-size:12px;color:var(--muted)}
    .review-trace-preview{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:16px}
    .review-item-actions{display:flex;gap:7px;align-items:center}.review-user-note{font-size:12px;color:var(--muted)}
    @media(max-width:900px){.review-layout{grid-template-columns:1fr}.review-trace-preview{grid-template-columns:1fr}}
    .custom-view-toolbar{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.custom-view-toolbar select{max-width:190px}
    .custom-view-editor{border-bottom:1px solid var(--line);padding:16px}.custom-view-editor-fields{display:grid;grid-template-columns:1fr;gap:12px}.custom-view-help{font-size:12px;color:var(--muted);line-height:1.5}
    .custom-view-content{display:grid;gap:14px;padding:18px}.custom-view-row{display:flex;align-items:stretch;gap:12px;flex-wrap:wrap}.custom-view-column{display:flex;flex-direction:column;gap:12px;min-width:0}.custom-view-card,.custom-view-stat,.custom-view-kv,.custom-view-assessment{border:1px solid var(--line);border-radius:9px;padding:14px;background:#fff;min-width:0;overflow-wrap:anywhere}.custom-view-card{background:#fbfcfe}.custom-view-stat{flex:1 1 140px}.custom-view-stat-value{font-size:21px;font-weight:700;letter-spacing:-.03em}.custom-view-stat-label{font-size:12px;color:var(--muted);margin-top:3px}.custom-view-kv-label{font-size:12px;font-weight:700;color:#697586;margin-bottom:8px}.custom-view-kv pre{margin:0;max-height:340px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}.custom-view-heading{margin:0;color:#263449}.custom-view-assessment{border-left:4px solid #8b96a8}.custom-view-assessment.positive{border-left-color:var(--green)}.custom-view-assessment.negative,.custom-view-assessment.error{border-left-color:var(--red)}.custom-view-assessment-value{font-weight:700}.custom-view-markdown{white-space:pre-wrap;overflow-wrap:anywhere}.custom-view-markdown h1,.custom-view-markdown h2,.custom-view-markdown h3{margin:12px 0 6px}.custom-view-empty{padding:18px;color:var(--muted);text-align:center}.custom-view-image{max-width:100%;max-height:420px;border-radius:8px;border:1px solid var(--line)}
    .custom-feedback-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.custom-feedback-row .button[aria-pressed="true"]{box-shadow:0 0 0 2px #315be833}.review-option{display:flex;gap:8px;align-items:center;padding:4px 0;font-size:13px}
    .workspace-admin-grid{display:grid;grid-template-columns:minmax(260px,.7fr) minmax(0,1.5fr);gap:16px;align-items:start}
    .workspace-entry{width:100%;border:1px solid transparent;border-radius:8px;background:#fff;padding:12px;text-align:left;color:var(--ink)}
    .workspace-entry:hover,.workspace-entry.selected{border-color:#91a8ff;background:#f7f8ff}
    .workspace-entry-name{font-weight:700}.workspace-entry-meta{display:block;color:var(--muted);font-size:12px;margin-top:3px;overflow-wrap:anywhere}
    .workspace-token-secret{margin:0 16px 16px;padding:12px;background:#f7f8ff;border:1px solid #cbd5ff;border-radius:8px;overflow-wrap:anywhere;white-space:pre-wrap}
    @media(max-width:850px){.workspace-admin-grid{grid-template-columns:1fr}}
</style>
</head>
<body data-review-user="${reviewUserAttribute}">
  <header class="topbar"><div class="brand"><span class="brand-mark">M</span><span>MLflow</span><span style="color:#8a95a5;font-weight:500">Tracking</span></div><div class="top-actions"><button id="open-workspaces" class="button small" hidden>Workspaces</button><button id="open-gateway" class="button small">AI Gateway</button><button id="open-reviews" class="button small">Reviews</button><button id="open-issues" class="button small">Issues</button><span class="server-state">Server ready</span></div></header>
  <div class="layout">
    <aside class="sidebar">
      <div class="side-heading"><span>Experiments</span><button id="new-experiment" class="button small" aria-label="Create experiment">+</button></div>
      <input id="experiment-search" class="side-search" type="search" placeholder="Find an experiment" aria-label="Find an experiment">
      <nav id="experiment-list" class="experiment-list" aria-label="Experiments"></nav>
      <div class="side-footer">Local tracking workspace</div>
    </aside>
    <main>
      <div id="error-banner" class="error-banner" role="alert"></div>
      <section id="tracking-view">
        <div class="toolbar"><div><div class="eyebrow">EXPERIMENT</div><h1 id="experiment-title" class="title">Loading…</h1></div><div class="actions"><button id="refresh-runs" class="button">Refresh</button><button id="new-run" class="button primary">Create run</button></div></div>
        <div class="tabs"><button class="tab active" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Runs shown</div><div id="run-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Experiment ID</div><div id="experiment-id" class="summary-value mono">—</div></article><article class="summary-card"><div class="summary-label">Lifecycle</div><div id="experiment-lifecycle" class="summary-value">—</div></article></div>
        <section id="trace-archival-controls" class="panel" style="margin-bottom:16px" hidden>
          <div class="panel-header"><div><div class="panel-title">Trace archival</div><div id="trace-archival-effective" class="panel-subtitle">Retention follows the server policy.</div></div></div>
          <div class="prompt-editor">
            <label class="prompt-field">Experiment retention override<input id="trace-archival-retention" class="field" placeholder="Inherit workspace or server policy"></label>
            <div class="actions prompt-field"><button id="save-trace-archival-retention" class="button">Save retention</button><span class="notice">Use a duration such as 7d or 12h. Leave blank to inherit.</span></div>
            <label class="prompt-field">Archive now for traces older than<input id="trace-archive-now-older-than" class="field" placeholder="Leave blank for all eligible traces"></label>
            <div class="actions prompt-field"><button id="request-trace-archive-now" class="button primary">Archive now</button><button id="clear-trace-archive-now" class="button">Clear request</button></div>
          </div>
        </section>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Runs</div><div class="panel-subtitle">Metrics, parameters, and status for each execution</div></div></div><div class="table-wrap"><table><thead><tr><th>Run</th><th>Status</th><th>Started</th><th>Duration</th><th>Metrics</th></tr></thead><tbody id="runs-body"></tbody></table><div id="runs-empty" class="empty" hidden><strong>No runs yet</strong>Create a run to start tracking model results.</div></div></section>
        <section id="run-detail" class="panel" style="margin-top:16px" hidden><div class="panel-header"><div><div id="detail-title" class="panel-title">Run details</div><div id="detail-id" class="panel-subtitle mono"></div></div><button id="close-detail" class="button small">Close</button></div><div id="detail-content" class="detail-grid"></div></section>
      </section>
      <section id="models-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">MODEL MANAGEMENT</div><h1 class="title">Model registry</h1></div><div class="actions"><button id="new-model" class="button primary">Register model</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab active" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button></div>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Registered models</div><div class="panel-subtitle">Versions and model aliases</div></div></div><div id="model-list" class="model-list"></div></section>
      </section>
      <section id="logged-models-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">MODEL DEVELOPMENT</div><h1 class="title">Logged models</h1></div><div class="actions"><button id="refresh-logged-models" class="button">Refresh</button><button id="new-logged-model" class="button primary">Create logged model</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab active" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Models shown</div><div id="logged-model-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Ready</div><div id="logged-model-ready-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Experiment ID</div><div id="logged-model-experiment-id" class="summary-value mono">—</div></article></div>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Model checkpoints</div><div class="panel-subtitle">Model state, linked metrics, and training run</div></div></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Model type</th><th>Status</th><th>Created</th><th>Source run</th><th>Metrics</th></tr></thead><tbody id="logged-models-body"></tbody></table><div id="logged-models-empty" class="empty" hidden><strong>No logged models yet</strong>Create a logged model to store checkpoints and review its metrics.</div></div></section>
        <section id="logged-model-detail" class="panel" style="margin-top:16px" hidden><div class="panel-header"><div><div id="logged-model-detail-title" class="panel-title">Logged model details</div><div id="logged-model-detail-id" class="panel-subtitle mono"></div></div><div class="actions"><button id="mark-logged-model-ready" class="button small">Mark ready</button><button id="mark-logged-model-failed" class="button small">Mark upload failed</button><button id="close-logged-model-detail" class="button small">Close</button></div></div><div id="logged-model-detail-content" class="detail-grid"></div><section class="panel" style="margin:0 16px 16px"><div class="panel-header"><div><div class="panel-title">Artifacts</div><div id="logged-model-artifact-path" class="panel-subtitle mono">/</div></div><button id="logged-model-artifact-up" class="button small">Up</button></div><div id="logged-model-artifacts" class="model-list"></div></section></section>
      </section>
      <section id="traces-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">OBSERVABILITY</div><h1 class="title">Traces</h1></div><div class="actions"><button id="refresh-traces" class="button">Refresh traces</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab active" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Traces shown</div><div id="trace-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Errors</div><div id="trace-error-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Experiment ID</div><div id="trace-experiment-id" class="summary-value mono">—</div></article></div>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Trace activity</div><div class="panel-subtitle">Requests, status, and execution time</div></div></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Trace ID</th><th>State</th><th>Started</th><th>Duration</th></tr></thead><tbody id="traces-body"></tbody></table><div id="traces-empty" class="empty" hidden><strong>No traces yet</strong>Send an OpenTelemetry trace to this experiment to inspect it here.</div></div></section>
        <section id="trace-detail" class="panel" style="margin-top:16px" hidden>
          <div class="panel-header"><div><div id="trace-detail-title" class="panel-title">Trace details</div><div id="trace-detail-id" class="panel-subtitle mono"></div></div><div class="custom-view-toolbar"><select id="trace-view-select" class="field" aria-label="Trace view"><option value="default">Default view</option></select><button id="create-trace-view" class="button small">Create view</button><button id="edit-trace-view" class="button small" hidden>Edit definition</button><button id="rename-trace-view" class="button small" hidden>Rename</button><button id="delete-trace-view" class="button small" hidden>Delete</button><button id="close-trace-detail" class="button small">Close</button></div></div>
          <div id="trace-view-editor" class="custom-view-editor" hidden><div class="custom-view-editor-fields"><label class="prompt-field">View name<input id="trace-view-name" class="field" maxlength="100" placeholder="Quality review"></label><label class="prompt-field">Component template (JSON)<textarea id="trace-view-template" class="field" rows="18" spellcheck="false"></textarea></label><div class="custom-view-help">Edit the A2UI v0.9 message template. Use layout, text, metric, assessment, image, audio, and feedback components. Bind reusable trace data with markers such as {"$source":"spanField","spanRef":"root","field":"outputs"}.</div><div class="actions"><button id="save-trace-view" class="button primary">Save view</button><button id="cancel-trace-view" class="button">Cancel</button></div></div></div>
          <div id="trace-custom-view" class="custom-view-content" hidden></div>
          <div id="trace-default-content"><div class="detail-grid"><section class="detail-section"><h3>Request</h3><pre id="trace-request" class="trace-preview">No request preview</pre></section><section class="detail-section"><h3>Response</h3><pre id="trace-response" class="trace-preview">No response preview</pre></section><section class="detail-section"><h3>Trace metadata</h3><div id="trace-metadata" class="kv"></div></section></div><section class="panel" style="margin:0 16px 16px"><div class="panel-header"><div><div class="panel-title">Assessments</div><div class="panel-subtitle">Feedback, expectations, and review history</div></div></div><div id="trace-assessments" class="assessment-list"></div><div id="trace-assessments-empty" class="empty" hidden>No assessments have been added to this trace.</div></section><section class="panel" style="margin:0 16px 16px"><div class="panel-header"><div><div class="panel-title">Spans</div><div class="panel-subtitle">Operations recorded during this request, including links to related spans</div></div></div><div class="table-wrap"><table><thead><tr><th>Span</th><th>Type</th><th>Status</th><th>Duration</th><th>Timeline</th><th>Attributes</th><th>Links</th></tr></thead><tbody id="trace-spans-body"></tbody></table><div id="trace-spans-empty" class="empty" hidden>No spans are available for this trace.</div></div></section></div>
        </section>
      </section>
      <section id="issues-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">OBSERVABILITY</div><h1 class="title">Issue triage</h1></div><div class="actions"><button id="refresh-issues" class="button">Refresh</button><button id="open-issue-detection" class="button">Detect issues</button><button id="open-issue-schedules" class="button">Schedules</button><button id="new-issue" class="button primary">Create issue</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button><button class="tab active" data-view="issues">Issues</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Issues matched</div><div id="issue-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Pending shown</div><div id="issue-pending-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Experiment ID</div><div id="issue-experiment-id" class="summary-value mono">—</div></article></div>
        <section id="issue-detection-panel" class="panel" style="margin-bottom:16px" hidden><div class="panel-header"><div><div class="panel-title">Detect issues from traces</div><div class="panel-subtitle">Run the built-in error detector or a configured custom detector over a sampled trace set</div></div><button id="close-issue-detection" class="button small">Close</button></div><div class="issue-detail-fields"><label class="prompt-field">Model<input id="issue-detection-model" class="field" value="rules:/trace-errors" required></label><label class="prompt-field">Trace filter<input id="issue-detection-filter" class="field" placeholder="status = 'ERROR'"></label><div class="actions"><button id="start-issue-detection" class="button primary">Start detection</button><button id="cancel-issue-detection" class="button" hidden>Cancel run</button></div><div id="issue-detection-status" class="notice wide" hidden></div></div></section>
        <section id="issue-detection-schedules-panel" class="panel" style="margin-bottom:16px" hidden><div class="panel-header"><div><div class="panel-title">Scheduled detection</div><div class="panel-subtitle">Run the built-in error detector or a configured custom detector on a recurring interval</div></div><button id="close-issue-schedules" class="button small">Close</button></div><div class="prompt-editor"><label class="prompt-field">Model<input id="issue-schedule-model" class="field" value="rules:/trace-errors" required></label><label class="prompt-field">Trace filter<input id="issue-schedule-filter" class="field" placeholder="status = 'ERROR'"></label><label class="prompt-field">Interval (minutes)<input id="issue-schedule-interval" class="field" type="number" min="1" max="525600" step="1" value="60" required></label><div class="actions prompt-field"><button id="create-issue-schedule" class="button primary">Create schedule</button><span class="notice">The built-in detector runs automatically unless a custom detector is configured.</span></div></div><div class="table-wrap"><table><thead><tr><th>Model</th><th>Filter</th><th>Interval</th><th>Next run</th><th>Last run</th><th>Status</th><th>Last error</th><th>Actions</th></tr></thead><tbody id="issue-schedules-body"></tbody></table><div id="issue-schedules-empty" class="empty" hidden><strong>No schedules yet</strong>Create a schedule to run issue detection for this experiment.</div></div></section>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Find issues</div><div class="panel-subtitle">Filter by name, status, severity, or category</div></div><button id="search-issues" class="button small">Apply filters</button></div><div class="prompt-editor"><label class="prompt-field">Name<input id="issue-filter-name" class="field" type="search" placeholder="Search issue names"></label><label class="prompt-field">Status<select id="issue-filter-status" class="field"><option value="">All statuses</option><option value="pending">Pending</option><option value="rejected">Rejected</option><option value="resolved">Resolved</option></select></label><label class="prompt-field">Severity<select id="issue-filter-severity" class="field"><option value="">All severities</option><option value="not_an_issue">Not an issue</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label><label class="prompt-field">Categories<input id="issue-filter-categories" class="field" placeholder="correctness, latency"></label></div><div class="table-wrap"><table><thead><tr><th>Issue</th><th>Status</th><th>Severity</th><th>Categories</th><th>Traces</th><th>Last seen</th></tr></thead><tbody id="issues-body"></tbody></table><div id="issues-empty" class="empty" hidden><strong>No issues found</strong>Create an issue or adjust the filters to review findings for this experiment.</div></div><div style="padding:12px;text-align:center"><button id="load-more-issues" class="button small" hidden>Load more issues</button></div></section>
        <section id="issue-create-panel" class="panel" style="margin-top:16px" hidden><div class="panel-header"><div><div class="panel-title">Create an issue</div><div class="panel-subtitle">Record a quality or operational finding for this experiment</div></div><button id="cancel-create-issue" class="button small">Close</button></div><div class="issue-detail-fields"><label class="prompt-field">Name<input id="issue-create-name" class="field" maxlength="250" required></label><label class="prompt-field">Severity<select id="issue-create-severity" class="field"><option value="">Unassigned</option><option value="not_an_issue">Not an issue</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label><label class="prompt-field wide">Description<textarea id="issue-create-description" class="field" rows="4" required></textarea></label><label class="prompt-field wide">Categories<input id="issue-create-categories" class="field" placeholder="correctness, grounding"></label><div class="actions wide"><button id="save-new-issue" class="button primary">Save issue</button></div></div></section>
        <section id="issue-detail-panel" class="panel" style="margin-top:16px" hidden><div class="panel-header"><div><div id="issue-detail-title" class="panel-title">Issue details</div><div id="issue-detail-id" class="panel-subtitle mono"></div></div><button id="close-issue-detail" class="button small">Close</button></div><div class="issue-detail-fields"><label class="prompt-field">Name<input id="issue-detail-name" class="field" maxlength="250"></label><label class="prompt-field">Status<select id="issue-detail-status" class="field"><option value="pending">Pending</option><option value="rejected">Rejected</option><option value="resolved">Resolved</option></select></label><label class="prompt-field">Severity<select id="issue-detail-severity" class="field"><option value="">Keep current</option><option value="not_an_issue">Not an issue</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label><label class="prompt-field">Categories<input id="issue-detail-categories" class="field" placeholder="correctness, latency"></label><label class="prompt-field wide">Description<textarea id="issue-detail-description" class="field" rows="4"></textarea></label><label class="prompt-field wide">Metadata (JSON)<textarea id="issue-detail-metadata" class="field" rows="4" spellcheck="false">{}</textarea></label><label class="prompt-field">Updated by<input id="issue-detail-actor" class="field" placeholder="reviewer"></label><div class="actions"><button id="save-issue" class="button primary">Save changes</button></div></div><div id="issue-detail-meta" class="notice" style="padding:0 16px 16px"></div></section>
      </section>
      <section id="reviews-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">HUMAN REVIEW</div><h1 class="title">Review queues</h1></div><div class="actions"><span id="review-current-user" class="review-user-note"></span><button id="refresh-review-queues" class="button">Refresh</button><button id="new-review-queue" class="button primary">Create queue</button></div></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Queues</div><div id="review-queue-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Items shown</div><div id="review-item-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Pending shown</div><div id="review-pending-count" class="summary-value">—</div></article></div>
        <section id="review-queue-create-panel" class="panel" style="margin-bottom:16px" hidden>
          <div class="panel-header"><div><div class="panel-title">Create a review queue</div><div class="panel-subtitle">Choose questions and reviewers for traces from this experiment</div></div><button id="cancel-review-queue-create" class="button small">Close</button></div>
          <div class="prompt-editor">
            <label class="prompt-field">Queue type<select id="review-queue-type" class="field"><option value="CUSTOM">Custom team queue</option><option value="USER">Personal queue</option></select></label>
            <label class="prompt-field">Queue name<input id="review-queue-name" class="field" maxlength="250" required></label>
            <label id="review-queue-users-field" class="prompt-field">Reviewers<input id="review-queue-users" class="field" placeholder="reviewer@example.com, teammate@example.com"></label>
            <label id="review-queue-schemas-field" class="prompt-field">Questions<select id="review-queue-schemas" class="field" multiple size="4"></select></label>
            <div class="actions prompt-field wide"><button id="save-review-queue" class="button primary">Create queue</button><span class="notice">Questions come from this experiment's label schemas.</span></div>
          </div>
        </section>
        <div class="review-layout">
          <section class="panel"><div class="panel-header"><div><div class="panel-title">Experiment queues</div><div class="panel-subtitle">Select a queue to work through its traces</div></div></div><div id="review-queue-list" class="model-list"></div><div id="review-queues-empty" class="empty" hidden><strong>No review queues yet</strong>Create a queue to start collecting human feedback on traces.</div></section>
          <div class="review-workspace">
            <section id="review-queue-detail" class="panel" hidden>
              <div class="panel-header"><div><div id="review-queue-detail-title" class="panel-title">Review queue</div><div id="review-queue-detail-subtitle" class="panel-subtitle mono"></div></div><div class="actions"><button id="delete-review-queue" class="button small">Delete</button></div></div>
              <div id="review-queue-edit-fields" class="prompt-editor">
                <label class="prompt-field">Queue name<input id="review-edit-name" class="field" maxlength="250"></label>
                <label class="prompt-field">Reviewers<input id="review-edit-users" class="field" placeholder="reviewer@example.com, teammate@example.com"></label>
                <label class="prompt-field wide">Questions<select id="review-edit-schemas" class="field" multiple size="4"></select></label>
                <div class="actions prompt-field wide"><button id="save-review-queue-settings" class="button small">Save queue settings</button></div>
              </div>
              <div class="panel-header"><div><div class="panel-title">Add traces</div><div class="panel-subtitle">Select recent traces from this experiment</div></div><button id="refresh-review-traces" class="button small">Refresh traces</button></div>
              <div class="prompt-editor"><label class="prompt-field wide">Traces<select id="review-trace-selector" class="field" multiple size="5"></select></label><div class="actions prompt-field wide"><button id="add-review-traces" class="button small">Add selected traces</button><span class="notice">Trace membership is scoped to this experiment.</span></div></div>
              <div class="panel-header"><div><div class="panel-title">Queue items</div><div class="panel-subtitle">Shared review status across assigned reviewers</div></div><label class="prompt-field">Status<select id="review-item-status-filter" class="field"><option value="">All items</option><option value="PENDING">Pending</option><option value="COMPLETE">Complete</option><option value="DECLINED">Declined</option></select></label></div>
              <div class="table-wrap"><table><thead><tr><th>Trace</th><th>Status</th><th>Reviewer</th><th>Updated</th><th>Action</th></tr></thead><tbody id="review-items-body"></tbody></table><div id="review-items-empty" class="empty" hidden>This queue has no matching traces.</div></div>
              <div style="padding:12px;text-align:center"><button id="load-more-review-items" class="button small" hidden>Load more items</button></div>
            </section>
            <section id="review-item-detail" class="panel" style="margin-top:16px" hidden>
              <div class="panel-header"><div><div id="review-item-detail-title" class="panel-title">Trace review</div><div id="review-item-detail-id" class="panel-subtitle mono"></div></div><button id="close-review-item-detail" class="button small">Close</button></div>
              <div class="review-trace-preview"><section class="detail-section"><h3>Request</h3><pre id="review-trace-request" class="trace-preview">No request preview</pre></section><section class="detail-section"><h3>Response</h3><pre id="review-trace-response" class="trace-preview">No response preview</pre></section></div>
              <div id="review-question-form" class="review-question-list"></div>
              <div class="panel-header"><div><div class="panel-title">Save review</div><div class="panel-subtitle">Answers are recorded as trace assessments.</div></div><div class="actions"><button id="decline-review-item" class="button small">Decline</button><button id="reopen-review-item" class="button small" hidden>Move to pending</button><button id="save-review-answers" class="button primary">Save answers and complete</button></div></div>
            </section>
          </div>
        </div>
      </section>
      <section id="prompts-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">PROMPT MANAGEMENT</div><h1 class="title">Prompt registry</h1></div><div class="actions"><button id="refresh-prompts" class="button">Refresh</button><button id="new-prompt" class="button primary">Create prompt</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab active" data-view="prompts">Prompts</button><button class="tab" data-view="datasets">Evaluation datasets</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Prompts shown</div><div id="prompt-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Selected prompt</div><div id="selected-prompt-name" class="summary-value mono">—</div></article><article class="summary-card"><div class="summary-label">Selected version</div><div id="selected-prompt-version" class="summary-value">—</div></article></div>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Prompts</div><div class="panel-subtitle">Versioned text and chat templates with aliases</div></div></div><div id="prompt-list" class="model-list"></div></section>
        <section id="prompt-detail" class="panel" style="margin-top:16px" hidden>
          <div class="panel-header"><div><div id="prompt-detail-title" class="panel-title">Prompt details</div><div id="prompt-detail-subtitle" class="panel-subtitle"></div></div><div class="actions"><button id="delete-prompt" class="button small">Delete prompt</button></div></div>
          <div class="prompt-editor">
            <label class="prompt-field">Name<input id="prompt-name" class="field" autocomplete="off"></label>
            <label class="prompt-field">Template type<select id="prompt-template-type" class="field"><option value="text">Text</option><option value="chat">Chat messages (JSON)</option></select></label>
            <label class="prompt-field wide">Template<textarea id="prompt-template" class="field" rows="7" spellcheck="false"></textarea></label>
            <label class="prompt-field">Description<input id="prompt-description" class="field"></label>
            <label class="prompt-field">Commit message<input id="prompt-commit-message" class="field"></label>
            <label class="prompt-field">Tags (JSON)<textarea id="prompt-tags" class="field" rows="3">{}</textarea></label>
            <label class="prompt-field">Model configuration (JSON)<textarea id="prompt-model-config" class="field" rows="3">{}</textarea></label>
            <div class="actions prompt-field wide"><button id="save-prompt-version" class="button primary">Create version</button><button id="clear-prompt-editor" class="button">Clear</button></div>
          </div>
          <div class="panel-header"><div><div class="panel-title">Versions</div><div class="panel-subtitle">Select a version to review or point an alias to it</div></div></div>
          <div class="prompt-alias-row"><input id="prompt-alias" class="field" value="production" aria-label="Prompt alias"><button id="set-prompt-alias" class="button small">Set alias to selected version</button><span id="prompt-alias-status" class="notice"></span></div>
          <div id="prompt-version-list" class="prompt-version-list"></div>
          <pre id="prompt-version-preview" class="trace-preview prompt-preview">Select a version to view its template.</pre>
        </section>
      </section>
      <section id="datasets-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">EVALUATION</div><h1 class="title">Evaluation datasets</h1></div><div class="actions"><button id="refresh-datasets" class="button">Refresh</button><button id="new-dataset" class="button primary">Create dataset</button></div></div>
        <div class="tabs"><button class="tab" data-view="tracking">Runs</button><button class="tab" data-view="traces">Traces</button><button class="tab" data-view="logged-models">Logged models</button><button class="tab" data-view="models">Model registry</button><button class="tab" data-view="prompts">Prompts</button><button class="tab active" data-view="datasets">Evaluation datasets</button></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Datasets shown</div><div id="dataset-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Selected dataset</div><div id="selected-dataset-name" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Records</div><div id="selected-dataset-record-count" class="summary-value">—</div></article></div>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Datasets for this experiment</div><div class="panel-subtitle">Persistent inputs and expectations used in evaluation</div></div></div><div id="dataset-list" class="model-list"></div></section>
        <section id="dataset-detail" class="panel" style="margin-top:16px" hidden>
          <div class="panel-header"><div><div id="dataset-detail-title" class="panel-title">Dataset details</div><div id="dataset-detail-id" class="panel-subtitle mono"></div></div><button id="delete-dataset" class="button small">Delete dataset</button></div>
          <div id="dataset-detail-content" class="detail-grid"></div>
          <section class="panel" style="margin:0 16px 16px"><div class="panel-header"><div><div class="panel-title">Records</div><div class="panel-subtitle">Inputs, expectations, tags, and saved outputs</div></div></div><div class="table-wrap"><table><thead><tr><th>Record ID</th><th>Inputs</th><th>Expectations</th><th>Tags</th><th>Outputs</th><th>Updated</th><th></th></tr></thead><tbody id="dataset-records-body"></tbody></table><div id="dataset-records-empty" class="empty" hidden>This dataset has no records yet.</div></div></section>
          <div class="prompt-editor"><label class="prompt-field wide">Add or update records (JSON array)<textarea id="dataset-records-input" class="field" rows="6" spellcheck="false">[
  {"inputs": {}, "expectations": {}}
]</textarea></label><div class="actions prompt-field wide"><button id="save-dataset-records" class="button primary">Save records</button><span class="notice">Rows with matching inputs merge their expectations and tags.</span></div></div>
        </section>
      </section>
      <section id="gateway-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">MODEL ACCESS</div><h1 class="title">AI Gateway</h1></div><div class="actions"><button id="refresh-gateway" class="button">Refresh</button></div></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Endpoints</div><div id="gateway-endpoint-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Model definitions</div><div id="gateway-model-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Provider connections</div><div id="gateway-secret-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Guardrails</div><div id="gateway-guardrail-count" class="summary-value">—</div></article></div>
        <section class="panel" style="margin-bottom:16px">
          <div class="panel-header"><div><div class="panel-title">Create an endpoint</div><div class="panel-subtitle">Save provider credentials and give applications one stable model name</div></div></div>
          <div class="prompt-editor">
            <label class="prompt-field">Endpoint name<input id="gateway-endpoint-name" class="field" maxlength="256" placeholder="customer-support" required></label>
            <label class="prompt-field">Provider<select id="gateway-provider" class="field"><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Google Gemini</option><option value="openai-compatible">OpenAI-compatible</option></select></label>
            <label class="prompt-field">Provider connection name<input id="gateway-secret-name" class="field" maxlength="256" placeholder="production-provider" required></label>
            <label class="prompt-field">Provider model<input id="gateway-model-name" class="field" maxlength="512" placeholder="gpt-4o-mini" required></label>
            <label class="prompt-field">Provider API key<input id="gateway-api-key" class="field" type="password" autocomplete="new-password" placeholder="Paste a provider key" required></label>
            <label class="prompt-field">API base URL<input id="gateway-api-base" class="field" type="url" placeholder="https://api.example.com/v1"></label>
            <label class="prompt-field wide"><span><input id="gateway-usage-tracking" type="checkbox" checked> Record Gateway requests as MLflow traces</span></label>
            <div class="actions prompt-field wide"><button id="save-gateway-endpoint" class="button primary">Create endpoint</button><span class="notice">Provider credentials are encrypted at rest and masked in resource responses.</span></div>
          </div>
        </section>
        <section class="panel" style="margin-bottom:16px"><div class="panel-header"><div><div class="panel-title">Endpoints</div><div class="panel-subtitle">Stable names for model requests and provider routing</div></div></div><div class="table-wrap"><table><thead><tr><th>Endpoint</th><th>Provider model</th><th>Routing</th><th>Usage traces</th><th></th></tr></thead><tbody id="gateway-endpoints-body"></tbody></table><div id="gateway-endpoints-empty" class="empty" hidden><strong>No endpoints yet</strong>Create an endpoint to start routing model requests.</div></div></section>
        <section class="panel" style="margin-bottom:16px">
          <div class="panel-header"><div><div class="panel-title">Create an instruction guardrail</div><div class="panel-subtitle">Choose where a policy runs and how the Gateway handles flagged content</div></div></div>
          <div class="prompt-editor">
            <label class="prompt-field">Protected endpoint<select id="gateway-guardrail-endpoint" class="field"></select></label>
            <label class="prompt-field">Guardrail name<input id="gateway-guardrail-name" class="field" maxlength="256" placeholder="Request privacy" required></label>
            <label class="prompt-field">Judge endpoint<select id="gateway-guardrail-judge-endpoint" class="field"></select></label>
            <label class="prompt-field">Stage<select id="gateway-guardrail-stage" class="field"><option value="BEFORE">Before the model</option><option value="AFTER">After the model</option></select></label>
            <label class="prompt-field">Action<select id="gateway-guardrail-action" class="field"><option value="VALIDATION">Block flagged content</option><option value="SANITIZATION">Sanitize flagged content</option></select></label>
            <label id="gateway-guardrail-action-endpoint-field" class="prompt-field" hidden>Sanitization endpoint<select id="gateway-guardrail-action-endpoint" class="field"></select></label>
            <label class="prompt-field wide">Judge instructions<textarea id="gateway-guardrail-instructions" class="field" rows="5" spellcheck="false">Review {{ inputs }} for the configured policy. Return yes when the content complies, or no with a concise rationale when it does not.</textarea></label>
            <div class="actions prompt-field wide"><button id="save-gateway-guardrail" class="button primary">Create and attach guardrail</button><span class="notice">Instruction judges use the selected Gateway endpoint and respect its budgets and usage tracking.</span></div>
          </div>
        </section>
        <section class="panel" style="margin-bottom:16px"><div class="panel-header"><div><div class="panel-title">Guardrail catalog</div><div class="panel-subtitle">All saved policies and the endpoints that use them</div></div></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Stage</th><th>Action</th><th>Judge</th><th>Version</th><th>Attached endpoints</th><th></th></tr></thead><tbody id="gateway-guardrail-catalog-body"></tbody></table><div id="gateway-guardrail-catalog-empty" class="empty" hidden><strong>No guardrails yet</strong>Create an instruction guardrail to add a policy.</div></div></section>
        <section class="panel" style="margin-bottom:16px"><div class="panel-header"><div><div class="panel-title">Attached guardrails</div><div class="panel-subtitle">Policies run in execution order for each endpoint</div></div></div><div class="table-wrap"><table><thead><tr><th>Endpoint</th><th>Order</th><th>Name</th><th>Stage</th><th>Action</th><th>Judge</th><th>Version</th><th></th></tr></thead><tbody id="gateway-guardrails-body"></tbody></table><div id="gateway-guardrails-empty" class="empty" hidden><strong>No guardrails attached</strong>Create and attach a policy to screen Gateway requests.</div></div></section>
        <section class="panel"><div class="panel-header"><div><div class="panel-title">Provider connections</div><div class="panel-subtitle">Encrypted credentials available to model definitions</div></div></div><div id="gateway-secrets-list" class="model-list"></div></section>
      </section>
      <section id="workspaces-view" hidden>
        <div class="toolbar"><div><div class="eyebrow">ACCESS MANAGEMENT</div><h1 class="title">Workspaces</h1></div><div class="actions"><button id="refresh-workspaces" class="button">Refresh</button></div></div>
        <div class="summary-grid"><article class="summary-card"><div class="summary-label">Workspaces</div><div id="workspace-count" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Selected workspace</div><div id="workspace-selected-name" class="summary-value">—</div></article><article class="summary-card"><div class="summary-label">Access tokens</div><div id="workspace-token-count" class="summary-value">—</div></article></div>
        <section class="panel" style="margin-bottom:16px">
          <div class="panel-header"><div><div class="panel-title">Create a workspace</div><div class="panel-subtitle">Give an MLflow team its own metadata and artifact namespace</div></div></div>
          <div class="prompt-editor">
            <label class="prompt-field">Workspace name<input id="workspace-create-name" class="field" maxlength="63" placeholder="research-team" required></label>
            <label class="prompt-field">Description<input id="workspace-create-description" class="field" maxlength="10000" placeholder="Model research and evaluation"></label>
            <label class="prompt-field wide">Default artifact root<input id="workspace-create-artifact-root" class="field" placeholder="./mlflow-artifacts/research-team, s3://bucket/research-team, gs://bucket/research-team, or wasbs://container@account.blob.core.windows.net/research-team"></label>
            <label class="prompt-field">Trace archive location<input id="workspace-create-trace-archive-location" class="field" placeholder="file:///var/lib/mlflow/archive, s3://bucket/archive, gs://bucket/archive, or wasbs://container@account.blob.core.windows.net/archive"></label>
            <label class="prompt-field">Trace archive retention<input id="workspace-create-trace-archive-retention" class="field" placeholder="14d"></label>
            <div class="actions prompt-field wide"><button id="create-workspace" class="button primary">Create workspace</button><span class="notice">Workspace names use lowercase letters, numbers, and single dashes.</span></div>
          </div>
        </section>
        <div class="workspace-admin-grid">
          <section class="panel">
            <div class="panel-header"><div><div class="panel-title">Workspace catalog</div><div class="panel-subtitle">Choose a workspace to edit its settings and access</div></div></div>
            <div id="workspace-list" class="model-list"></div>
            <div id="workspace-list-empty" class="empty" hidden><strong>No workspaces available</strong>Create a workspace to organize MLflow experiments and artifacts.</div>
          </section>
          <div>
            <section id="workspace-detail-panel" class="panel" hidden style="margin-bottom:16px">
              <div class="panel-header"><div><div id="workspace-detail-title" class="panel-title">Workspace settings</div><div id="workspace-detail-meta" class="panel-subtitle"></div></div></div>
              <div class="prompt-editor">
                <label class="prompt-field">Description<input id="workspace-description" class="field" maxlength="10000"></label>
                <label class="prompt-field">Default artifact root<input id="workspace-artifact-root" class="field"></label>
                <label class="prompt-field">Trace archive location<input id="workspace-trace-archive-location" class="field" placeholder="file:///var/lib/mlflow/archive, s3://bucket/archive, gs://bucket/archive, or wasbs://container@account.blob.core.windows.net/archive"></label>
                <label class="prompt-field">Trace archive retention<input id="workspace-trace-archive-retention" class="field" placeholder="14d"></label>
                <div class="actions prompt-field wide"><button id="save-workspace" class="button primary">Save workspace</button><button id="delete-workspace" class="button">Delete workspace</button><span id="workspace-root-note" class="notice"></span></div>
              </div>
            </section>
            <section id="workspace-token-panel" class="panel" hidden>
              <div class="panel-header"><div><div class="panel-title">Workspace access tokens</div><div class="panel-subtitle">Issue a scoped credential for a client or service</div></div></div>
              <p id="workspace-token-access-note" class="notice" style="padding:0 16px" hidden></p>
              <section id="workspace-token-secret-panel" class="workspace-token-secret" hidden>
                <strong>Save this token now. It will not be shown again.</strong>
                <pre id="workspace-token-secret" class="trace-preview"></pre>
                <button id="dismiss-workspace-token-secret" class="button small">I saved the token</button>
              </section>
              <div id="workspace-token-management">
                <div class="prompt-editor">
                  <label class="prompt-field">Token name<input id="workspace-token-name" class="field" maxlength="256" placeholder="training-client" required></label>
                  <label class="prompt-field">Role<select id="workspace-token-role" class="field"><option value="viewer">Viewer · read MLflow resources</option><option value="editor">Editor · read and write MLflow resources</option><option value="admin">Admin · manage workspace tokens</option></select></label>
                  <div class="actions prompt-field wide"><button id="create-workspace-token" class="button primary">Create token</button><span class="notice">The token secret is shown once after creation.</span></div>
                </div>
                <div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Created</th><th>Created by</th><th></th></tr></thead><tbody id="workspace-tokens-body"></tbody></table><div id="workspace-tokens-empty" class="empty" hidden><strong>No access tokens</strong>Create a scoped token for an application or workspace administrator.</div></div>
              </div>
            </section>
          </div>
        </div>
      </section>
    </main>
  </div>
<script>
(() => {
  const state = { workspaces: [], selectedWorkspaceName: null, workspaceTokens: [], workspaceTokenSecret: null, workspacesEnabled: false, traceArchivalEnabled: false, experiments: [], experimentTags: [], customViews: [], selectedExperimentId: "0", selectedRunId: null, selectedTraceId: null, selectedTrace: null, selectedCustomViewId: "default", customViewSelections: {}, customViewDraftId: null, customViewObjectUrls: [], selectedLoggedModelId: null, selectedLoggedModel: null, selectedIssueId: null, selectedIssue: null, issueNextPageToken: null, issueTotalCount: 0, issues: [], issueDetectionRuns: new Map(), issueDetectionPollTimers: new Map(), issueDetectionSchedules: [], selectedPromptName: null, selectedPromptVersion: null, selectedDatasetId: null, selectedDataset: null, datasetRecords: [], promptVersions: [], prompts: [], datasets: [], gatewayEndpoints: [], gatewayModelDefinitions: [], gatewaySecrets: [], gatewayGuardrails: [], gatewayGuardrailConfigs: [], loggedModelArtifactPath: "", runs: [], traces: [], loggedModels: [], reviewQueues: [], reviewSchemas: [], selectedReviewQueueId: null, selectedReviewQueue: null, reviewQueueItems: [], reviewItemsNextPageToken: null, selectedReviewItemId: null, selectedReviewTrace: null, view: "tracking" };
  const runImageObjectUrls = new Set();
  const $ = (selector) => document.querySelector(selector);
  const reviewUser = document.body.dataset.reviewUser || "default";
  let serverToken = null;
  try { serverToken = window.sessionStorage.getItem("mlflow-server-token"); } catch {}
  const authorizedFetch = async (url, options = {}, retryAuthentication = true) => {
    const headers = new Headers(options.headers);
    if (serverToken) headers.set("authorization", "Bearer " + serverToken);
    const response = await fetch(url, { ...options, headers });
    if (response.status === 401 && retryAuthentication && (response.headers.get("www-authenticate") || "").toLowerCase().startsWith("bearer ")) {
      const token = window.prompt("Enter the tracking server access token");
      if (token) {
        serverToken = token;
        try { window.sessionStorage.setItem("mlflow-server-token", token); } catch {}
        return authorizedFetch(url, options, false);
      }
    }
    return response;
  };
  const api = async (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await authorizedFetch(url, { ...options, headers });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(data.message || "The request could not be completed.");
    return data;
  };
  const showError = (error) => { const banner = $("#error-banner"); banner.textContent = error.message; banner.classList.add("visible"); };
  const clearError = () => $("#error-banner").classList.remove("visible");
  const text = (tag, value, className) => { const node = document.createElement(tag); node.textContent = value ?? ""; if (className) node.className = className; return node; };
  const formatTime = (value) => value ? new Date(value).toLocaleString() : "—";
  const formatDuration = (run) => run.info.end_time ? Math.max(0, Math.round((run.info.end_time - run.info.start_time) / 1000)) + "s" : "—";
  const query = (values) => new URLSearchParams(Object.entries(values).filter((entry) => entry[1] !== undefined).map(([key, value]) => [key, String(value)])).toString();

  function validateTraceArchivalDuration(value) {
    const match = /^(\d+)(s|m|h|d|w)$/i.exec(value.trim());
    if (!match) throw new Error("Use a trace archival duration such as 7d or 12h.");
    const amount = Number(match[1]);
    const multiplier = ({ s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 })[match[2].toLowerCase()];
    if (!Number.isSafeInteger(amount * multiplier) || amount < 1) throw new Error("Trace archival duration must be a positive safe duration.");
  }

  function traceRetentionFromExperimentTags(tags) {
    const tag = tags.find((item) => item.key === "mlflow.trace.archivalRetention");
    if (!tag) return "";
    try {
      const value = JSON.parse(tag.value);
      if (value && value.type === "duration" && typeof value.value === "string") return value.value;
    } catch {}
    return tag.value;
  }

  function traceArchiveNowAge(tags) {
    const tag = tags.find((item) => item.key === "mlflow.trace.archiveNow");
    if (!tag) return "";
    try {
      const value = JSON.parse(tag.value);
      return value && typeof value.older_than === "string" ? value.older_than : "";
    } catch {
      return "";
    }
  }

  async function loadExperiments() {
    const response = await api("/api/2.0/mlflow/experiments/search", { method: "POST", body: JSON.stringify({ max_results: 100, view_type: "ACTIVE_ONLY" }) });
    state.experiments = response.experiments || [];
    renderExperiments();
    if (!state.experiments.some((item) => item.experiment_id === state.selectedExperimentId)) {
      state.selectedExperimentId = state.experiments[0]?.experiment_id ?? "0";
    }
    await selectExperiment(state.selectedExperimentId);
  }

  function renderExperiments() {
    const list = $("#experiment-list");
    list.replaceChildren();
    const needle = $("#experiment-search").value.trim().toLowerCase();
    state.experiments.filter((item) => item.name.toLowerCase().includes(needle)).forEach((item) => {
      const button = document.createElement("button");
      button.className = "experiment-item" + (item.experiment_id === state.selectedExperimentId ? " selected" : "");
      button.dataset.id = item.experiment_id;
      button.append(text("span", "◇", "experiment-glyph"), text("span", item.name, "experiment-name"));
      list.append(button);
    });
  }

  async function selectExperiment(id) {
    if (!id) return;
    if (state.selectedExperimentId !== id) {
      clearCustomViewObjectUrls();
      state.selectedTrace = null;
      state.selectedCustomViewId = state.customViewSelections[id] || "default";
    }
    state.selectedExperimentId = id;
    state.selectedRunId = null;
    clearRunImageObjectUrls();
    state.selectedLoggedModelId = null;
    state.selectedLoggedModel = null;
    state.selectedIssueId = null;
    state.selectedIssue = null;
    state.selectedReviewQueueId = null;
    state.selectedReviewQueue = null;
    state.reviewQueueItems = [];
    state.selectedReviewItemId = null;
    state.selectedReviewTrace = null;
    $("#run-detail").hidden = true;
    $("#logged-model-detail").hidden = true;
    $("#issue-detail-panel").hidden = true;
    $("#review-queue-detail").hidden = true;
    $("#review-item-detail").hidden = true;
    state.selectedTraceId = null;
    $("#trace-detail").hidden = true;
    renderExperiments();
    clearError();
    try {
      const response = await api("/api/2.0/mlflow/experiments/get?" + query({ experiment_id: id }));
      const experiment = response.experiment;
      state.experimentTags = experiment.tags || [];
      await loadCustomViews();
      $("#experiment-title").textContent = experiment.name;
      $("#experiment-id").textContent = experiment.experiment_id;
      $("#experiment-lifecycle").textContent = experiment.lifecycle_stage;
      $("#trace-archival-controls").hidden = !state.traceArchivalEnabled;
      $("#trace-archival-retention").value = traceRetentionFromExperimentTags(experiment.tags || []);
      $("#trace-archival-effective").textContent = experiment.effective_trace_archival_retention
        ? "Archive after " + experiment.effective_trace_archival_retention
        : "Retention follows the workspace or server policy.";
      $("#trace-archive-now-older-than").value = traceArchiveNowAge(experiment.tags || []);
      $("#clear-trace-archive-now").disabled = !(experiment.tags || []).some((tag) => tag.key === "mlflow.trace.archiveNow");
      $("#trace-experiment-id").textContent = experiment.experiment_id;
      $("#issue-experiment-id").textContent = experiment.experiment_id;
      $("#review-current-user").textContent = "Reviewer: " + reviewUser;
      await loadRuns();
      if (state.view === "traces") await loadTraces();
      if (state.view === "logged-models") await loadLoggedModels();
      if (state.view === "datasets") await loadDatasets();
      if (state.view === "issues") await loadIssues();
      if (state.view === "reviews") await loadReviewQueues();
    } catch (error) { showError(error); }
  }

  async function loadRuns() {
    const response = await api("/api/2.0/mlflow/runs/search", { method: "POST", body: JSON.stringify({ experiment_ids: [state.selectedExperimentId], max_results: 100, order_by: ["attributes.start_time DESC"] }) });
    state.runs = response.runs || [];
    $("#run-count").textContent = String(state.runs.length);
    const body = $("#runs-body");
    body.replaceChildren();
    $("#runs-empty").hidden = state.runs.length !== 0;
    state.runs.forEach((run) => {
      const row = document.createElement("tr");
      row.dataset.id = run.info.run_id;
      const name = run.info.run_name || run.info.run_id.slice(0, 8);
      const statusClass = run.info.status === "FAILED" ? "status failed" : run.info.status === "RUNNING" ? "status running" : "status";
      const metrics = (run.data.metrics || []).slice(0, 3).map((metric) => metric.key + ": " + Number(metric.value.toPrecision(4))).join(" · ") || "—";
      row.append(text("td", name, "run-name"), text("td", run.info.status, statusClass), text("td", formatTime(run.info.start_time)), text("td", formatDuration(run)), text("td", metrics));
      body.append(row);
    });
  }

  const durationMilliseconds = (value) => {
    if (typeof value !== "string" || !value.endsWith("s")) return 0;
    const seconds = Number(value.slice(0, -1));
    return Number.isFinite(seconds) ? seconds * 1000 : 0;
  };
  const formatTraceDuration = (value) => {
    const ms = durationMilliseconds(value);
    return ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + " s";
  };
  const spanAttribute = (span, key) => {
    const item = (span.attributes || []).find((attribute) => attribute.key === key);
    if (!item || !item.value) return undefined;
    const value = Object.values(item.value)[0];
    return typeof value === "string" ? value : JSON.stringify(value);
  };

  const customViewTagPrefix = "mlflow.customView.view.v1.";
  const customViewTagBasePrefix = "mlflow.customView.view.";
  const customViewMaxCount = 50;
  const customViewProps = {
    Text: ["text", "variant", "weight"],
    Markdown: ["text", "title"],
    TraceImage: ["uri", "title", "weight"],
    TraceAudio: ["uri", "title", "weight"],
    Row: ["children", "align", "justify", "weight"],
    Column: ["children", "align", "justify", "weight"],
    Card: ["child", "weight"],
    Icon: ["name", "size"],
    StatCard: ["value", "label", "caption", "icon", "tone", "weight"],
    KeyValueViewer: ["label", "value", "initialFormat", "hideFormatToggle", "weight"],
    AssessmentCard: ["name", "value", "rationale", "source", "sentiment"],
    AssessmentBoard: ["title", "icon", "children", "emptyMessage"],
    FeedbackThumbsUpDownButtons: ["label", "name", "value", "spanId", "weight"],
    RadioGroup: ["label", "name", "options", "value", "spanId", "formId", "weight"],
    FeedbackInputText: ["label", "name", "field", "placeholder", "value", "spanId", "formId", "weight"],
    FeedbackSubmit: ["label", "formId", "weight"],
  };

  function defaultCustomViewTemplate() {
    return [{
      version: "v0.9",
      updateComponents: {
        surfaceId: "main",
        components: [
          { id: "root", component: "Column", children: ["title", "stats", "request-card", "response-card", "assessments"] },
          { id: "title", component: "Text", text: "Trace review", variant: "h2" },
          { id: "stats", component: "Row", children: ["status", "latency", "tokens"] },
          { id: "status", component: "StatCard", value: { $source: "metrics.status" }, label: "Status", icon: "checkCircle", tone: "info" },
          { id: "latency", component: "StatCard", value: { $source: "metrics.latency" }, label: "Latency", icon: "clock", tone: "info" },
          { id: "tokens", component: "StatCard", value: { $source: "metrics.totalTokens" }, label: "Tokens", icon: "hash", tone: "info" },
          { id: "request-card", component: "Card", child: "request" },
          { id: "request", component: "KeyValueViewer", label: "Request input", value: { $source: "spanField", spanRef: "root", field: "inputs" }, initialFormat: "json" },
          { id: "response-card", component: "Card", child: "response" },
          { id: "response", component: "KeyValueViewer", label: "Response output", value: { $source: "spanField", spanRef: "root", field: "outputs" }, initialFormat: "markdown" },
          { id: "assessments", component: "AssessmentBoard", title: "Assessments", children: { $source: "assessments" } },
        ],
      },
    }];
  }

  function validateSpanRef(selector) {
    if (selector && typeof selector === "object" && Object.hasOwn(selector, "$spanRef")) selector = selector.$spanRef;
    if (selector === "root") return true;
    if (!selector || typeof selector !== "object" || Array.isArray(selector)) return false;
    const hasType = typeof selector.type === "string" && selector.type.length > 0;
    const hasName = typeof selector.name === "string" && selector.name.length > 0;
    return (hasType || hasName) && (selector.nth === undefined || (Number.isInteger(selector.nth) && selector.nth >= 0));
  }

  function validateCustomViewTemplate(template) {
    if (!Array.isArray(template) || template.length === 0 || template.length > 25) {
      throw new Error("The template must contain between 1 and 25 A2UI messages.");
    }
    const components = [];
    template.forEach((message) => {
      if (!message || typeof message !== "object" || Array.isArray(message)) return;
      const update = message.updateComponents;
      if (update === undefined) return;
      if (!update || typeof update !== "object" || !Array.isArray(update.components)) {
        throw new Error("Each updateComponents message must contain a components array.");
      }
      components.push(...update.components);
    });
    if (components.length === 0 || components.length > 300) {
      throw new Error("The template must define between 1 and 300 components.");
    }
    const byId = new Map();
    components.forEach((component) => {
      if (!component || typeof component !== "object" || Array.isArray(component)) {
        throw new Error("Each component must be an object.");
      }
      if (typeof component.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(component.id)) {
        throw new Error("Component IDs must use letters, numbers, dots, underscores, colons, or hyphens.");
      }
      if (byId.has(component.id)) throw new Error("Component IDs must be unique: " + component.id);
      if (!Object.hasOwn(customViewProps, component.component)) {
        throw new Error("Unsupported component type: " + String(component.component));
      }
      const validProps = customViewProps[component.component];
      Object.keys(component).forEach((key) => {
        if (key !== "id" && key !== "component" && !validProps.includes(key)) {
          throw new Error("Unsupported " + component.component + " property: " + key);
        }
      });
      byId.set(component.id, component);
    });
    if (!byId.has("root")) throw new Error("The template needs a root component with id root.");
    components.forEach((component) => {
      if ((component.component === "RadioGroup" || component.component === "FeedbackInputText" || component.component === "FeedbackSubmit")
        && (typeof component.formId !== "string" || component.formId.trim().length === 0)) {
        throw new Error(component.component + " needs a non-empty formId.");
      }
      if ((component.component === "RadioGroup" || component.component === "FeedbackInputText")
        && (typeof component.name !== "string" || component.name.trim().length === 0)) {
        throw new Error(component.component + " needs a non-empty assessment name.");
      }
      if (component.component === "RadioGroup" && (!Array.isArray(component.options) || component.options.length === 0
        || component.options.some((option) => !option || !(typeof option.label === "string"
          || (option.label && typeof option.label === "object" && !Array.isArray(option.label)
            && (typeof option.label.$source === "string" || Object.hasOwn(option.label, "$spanRef"))))
          || typeof option.value !== "string"))) {
        throw new Error("RadioGroup needs at least one option with a label and value.");
      }
      if ((component.component === "TraceImage" || component.component === "TraceAudio") && component.uri === undefined) {
        throw new Error(component.component + " needs a uri.");
      }
    });

    let inspected = 0;
    const inspectValue = (value, depth) => {
      inspected += 1;
      if (inspected > 5000 || depth > 24) throw new Error("The template data is too deeply nested.");
      if (Array.isArray(value)) {
        value.forEach((entry) => inspectValue(entry, depth + 1));
        return;
      }
      if (!value || typeof value !== "object") return;
      if (typeof value.$source === "string") {
        const allowedSources = ["metrics.status", "metrics.latency", "metrics.totalTokens", "metrics.assessments", "assessments", "spanField"];
        if (!allowedSources.includes(value.$source)) throw new Error("Unknown data source: " + value.$source);
        if (value.$source === "spanField") {
          const fields = ["inputs", "outputs", "attributes", "name", "spanId"];
          if (!validateSpanRef(value.spanRef) || !fields.includes(value.field)) {
            throw new Error("spanField needs a valid spanRef and field.");
          }
          if (value.path !== undefined && (!Array.isArray(value.path) || value.path.length === 0 || value.path.length > 24 || value.path.some((part) => typeof part !== "string" && !Number.isInteger(part)))) {
            throw new Error("spanField path must be a non-empty array of keys or indexes.");
          }
        }
        return;
      }
      if (Object.hasOwn(value, "$spanRef")) {
        if (!validateSpanRef(value.$spanRef)) throw new Error("Invalid span reference.");
        return;
      }
      Object.values(value).forEach((entry) => inspectValue(entry, depth + 1));
    };
    components.forEach((component) => Object.entries(component).forEach(([key, value]) => {
      if (key !== "id" && key !== "component") inspectValue(value, 0);
    }));

    components.forEach((component) => {
      if (component.component === "Card" && (typeof component.child !== "string" || !byId.has(component.child))) {
        throw new Error("Card child must reference a component ID in the template.");
      }
      if ((component.component === "Row" || component.component === "Column") && !Array.isArray(component.children)) {
        throw new Error(component.component + " children must be an array of component IDs.");
      }
      if (Array.isArray(component.children)) component.children.forEach((child) => {
        if (typeof child !== "string" || !byId.has(child)) throw new Error("Layout children must reference component IDs in the template.");
      });
      if (component.component === "AssessmentBoard" && Array.isArray(component.children)) component.children.forEach((child) => {
        if (typeof child !== "string" || !byId.has(child)) throw new Error("AssessmentBoard children must reference component IDs in the template.");
      });
    });
    return { components, byId };
  }

  async function decompressCustomViewValue(value) {
    if (!value.startsWith("deflate;")) return value;
    if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot open a compressed custom view.");
    const binary = atob(value.slice("deflate;".length));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return await new Response(stream).text();
  }

  async function compressCustomViewValue(value) {
    const bytes = new TextEncoder().encode(value);
    if (bytes.length <= 20000) return value;
    if (typeof CompressionStream === "undefined") throw new Error("This browser cannot compress a large custom view.");
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < compressed.length; offset += 0x8000) {
      binary += String.fromCharCode(...compressed.subarray(offset, offset + 0x8000));
    }
    const encoded = "deflate;" + btoa(binary);
    if ([...encoded].length > 20000) throw new Error("This custom view is too large to save.");
    return encoded;
  }

  async function loadCustomViews() {
    const tags = state.experimentTags.filter((tag) => tag.key.startsWith(customViewTagPrefix));
    state.customViews = await Promise.all(tags.map(async (tag) => {
      const id = tag.key.slice(customViewTagPrefix.length);
      try {
        const value = JSON.parse(await decompressCustomViewValue(tag.value));
        if (!value || typeof value !== "object" || !Array.isArray(value.template)) throw new Error("Invalid view shape");
        return { id, name: typeof value.name === "string" && value.name.trim() ? value.name : "Untitled view", createdAtMs: Number(value.createdAtMs) || 0, template: value.template };
      } catch {
        return { id, name: "Unreadable view " + id.slice(0, 8), createdAtMs: 0, template: [], unreadable: true };
      }
    }));
    state.customViews.sort((left, right) => left.name.localeCompare(right.name));
    if (!state.customViews.some((view) => view.id === state.selectedCustomViewId)) state.selectedCustomViewId = "default";
    renderTraceViewSelector();
  }

  function selectedCustomView() {
    return state.customViews.find((view) => view.id === state.selectedCustomViewId);
  }

  function renderTraceViewSelector() {
    const select = $("#trace-view-select");
    if (!select) return;
    select.replaceChildren();
    select.append(new Option("Default view", "default"));
    state.customViews.forEach((view) => select.append(new Option(view.name, view.id)));
    if (!state.customViews.some((view) => view.id === state.selectedCustomViewId)) state.selectedCustomViewId = "default";
    select.value = state.selectedCustomViewId;
    const isDefault = state.selectedCustomViewId === "default";
    $("#edit-trace-view").hidden = isDefault;
    $("#rename-trace-view").hidden = isDefault || selectedCustomView()?.unreadable === true;
    $("#delete-trace-view").hidden = isDefault;
    const count = state.experimentTags.filter((tag) => tag.key.startsWith(customViewTagBasePrefix)).length;
    $("#create-trace-view").disabled = count >= customViewMaxCount;
    $("#create-trace-view").title = count >= customViewMaxCount ? "This experiment already has 50 custom views." : "Create a reusable trace view.";
  }

  function openCustomViewEditor(view) {
    state.customViewDraftId = view ? view.id : null;
    $("#trace-view-name").value = view && !view.unreadable ? view.name : "";
    $("#trace-view-template").value = JSON.stringify(view && !view.unreadable ? view.template : defaultCustomViewTemplate(), null, 2);
    $("#trace-view-editor").hidden = false;
    $("#trace-view-name").focus();
  }

  async function saveCustomView() {
    const name = $("#trace-view-name").value.trim();
    if (!name) throw new Error("Enter a name for this view.");
    if (name.length > 100) throw new Error("View names can contain up to 100 characters.");
    let template;
    try { template = JSON.parse($("#trace-view-template").value); }
    catch { throw new Error("The component template must be valid JSON."); }
    validateCustomViewTemplate(template);
    const id = state.customViewDraftId || (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
    const view = { id, name, createdAtMs: state.customViews.find((item) => item.id === id)?.createdAtMs || Date.now(), template };
    const value = await compressCustomViewValue(JSON.stringify(view));
    const key = customViewTagPrefix + id;
    await api("/api/2.0/mlflow/experiments/set-experiment-tag", {
      method: "POST",
      body: JSON.stringify({ experiment_id: state.selectedExperimentId, key, value }),
    });
    state.experimentTags = state.experimentTags.filter((tag) => tag.key !== key).concat({ key, value });
    state.customViews = state.customViews.filter((item) => item.id !== id).concat(view).sort((left, right) => left.name.localeCompare(right.name));
    state.selectedCustomViewId = id;
    state.customViewSelections[state.selectedExperimentId] = id;
    $("#trace-view-editor").hidden = true;
    state.customViewDraftId = null;
    renderTraceViewSelector();
    renderTraceCustomView();
    clearError();
  }

  async function renameCustomView() {
    const view = selectedCustomView();
    if (!view) return;
    const name = window.prompt("View name", view.name);
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Enter a name for this view.");
    if (trimmed.length > 100) throw new Error("View names can contain up to 100 characters.");
    state.customViewDraftId = view.id;
    $("#trace-view-name").value = trimmed;
    $("#trace-view-template").value = JSON.stringify(view.template, null, 2);
    await saveCustomView();
  }

  async function deleteCustomView() {
    const view = selectedCustomView();
    if (!view || !window.confirm("Delete the custom view " + view.name + "?")) return;
    const key = customViewTagPrefix + view.id;
    await api("/api/2.0/mlflow/experiments/delete-experiment-tag", {
      method: "POST",
      body: JSON.stringify({ experiment_id: state.selectedExperimentId, key }),
    });
    state.experimentTags = state.experimentTags.filter((tag) => tag.key !== key);
    state.customViews = state.customViews.filter((item) => item.id !== view.id);
    state.selectedCustomViewId = "default";
    state.customViewSelections[state.selectedExperimentId] = "default";
    renderTraceViewSelector();
    renderTraceCustomView();
  }

  function parseSpanFieldJson(span, key) {
    const value = spanAttribute(span, key);
    if (value === undefined) return undefined;
    try { return JSON.parse(value); } catch { return value; }
  }

  function resolveCustomSpanRef(selector, spans) {
    if (selector && typeof selector === "object" && selector.$spanRef !== undefined) selector = selector.$spanRef;
    if (selector === "root") return spans.find((span) => !span.parentSpanId) || spans[0];
    if (!selector || typeof selector !== "object") return undefined;
    const matches = spans.filter((span) => {
      if (selector.name && span.name !== selector.name) return false;
      if (selector.type) {
        const type = spanAttribute(span, "mlflow.spanType") || spanAttribute(span, "openinference.span.kind") || "";
        if (type.toLowerCase() !== selector.type.toLowerCase()) return false;
      }
      return true;
    });
    return matches[selector.nth || 0];
  }

  function resolveCustomSpanField(marker, spans) {
    const span = resolveCustomSpanRef(marker.spanRef, spans);
    if (!span) return undefined;
    let value;
    if (marker.field === "name") value = span.name;
    else if (marker.field === "spanId") value = span.spanId;
    else if (marker.field === "inputs") value = parseSpanFieldJson(span, "mlflow.spanInputs");
    else if (marker.field === "outputs") value = parseSpanFieldJson(span, "mlflow.spanOutputs");
    else if (marker.field === "attributes") {
      value = Object.fromEntries((span.attributes || []).filter((attribute) => !attribute.key.startsWith("mlflow."))
        .map((attribute) => [attribute.key, spanAttribute(span, attribute.key)]));
    }
    if (Array.isArray(marker.path)) {
      for (const part of marker.path) value = value === undefined || value === null ? undefined : value[part];
    }
    return value;
  }

  function customTotalTokens(spans) {
    let total = 0;
    let found = false;
    spans.forEach((span) => {
      const reportedTotal = ["gen_ai.usage.total_tokens", "mlflow.totalTokens"]
        .map((key) => Number(spanAttribute(span, key))).find((value) => Number.isFinite(value) && value >= 0);
      const values = reportedTotal === undefined ? ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"]
        .map((key) => Number(spanAttribute(span, key))).filter((value) => Number.isFinite(value) && value >= 0) : [reportedTotal];
      if (values.length > 0) {
        total += values.reduce((sum, value) => sum + value, 0);
        found = true;
      }
    });
    return found ? String(total) : "—";
  }

  function resolveCustomViewValue(value, info, spans) {
    if (Array.isArray(value)) return value.map((item) => resolveCustomViewValue(item, info, spans));
    if (!value || typeof value !== "object") return value;
    if (typeof value.$source === "string") {
      if (value.$source === "metrics.status") return info.state;
      if (value.$source === "metrics.latency") return formatTraceDuration(info.execution_duration);
      if (value.$source === "metrics.totalTokens") return customTotalTokens(spans);
      if (value.$source === "metrics.assessments") return String((info.assessments || []).filter((assessment) => assessment.valid !== false).length);
      if (value.$source === "spanField") return resolveCustomSpanField(value, spans);
      if (value.$source === "assessments") return (info.assessments || []).filter((assessment) => assessment.valid !== false);
      return undefined;
    }
    if (Object.hasOwn(value, "$spanRef")) return resolveCustomSpanRef(value.$spanRef, spans)?.spanId;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveCustomViewValue(item, info, spans)]));
  }

  function customViewDisplayValue(value) {
    if (value === undefined || value === null) return "—";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }

  function renderCustomMarkdown(parent, markdown) {
    String(markdown || "").split("\n").forEach((line) => {
      if (!line.trim()) return;
      const heading = /^(#{1,3})\s+(.+)$/.exec(line);
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      const node = document.createElement(heading ? "h" + heading[1].length : bullet ? "div" : "p");
      if (heading) node.className = "custom-view-heading";
      if (bullet) node.append(text("span", "• "));
      const content = heading ? heading[2] : bullet ? bullet[1] : line;
      const token = /(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
      let last = 0;
      let match;
      while ((match = token.exec(content)) !== null) {
        node.append(document.createTextNode(content.slice(last, match.index)));
        const value = match[0];
        if (value.startsWith("**")) node.append(text("strong", value.slice(2, -2)));
        else if (value.startsWith("*")) node.append(text("em", value.slice(1, -1)));
        else {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(value);
          let url;
          try { url = new URL(link[2], window.location.href); } catch {}
          if (link && url && (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:")) {
            const anchor = text("a", link[1]);
            anchor.href = url.href;
            anchor.rel = "noopener noreferrer";
            anchor.target = "_blank";
            node.append(anchor);
          } else node.append(document.createTextNode(value));
        }
        last = token.lastIndex;
      }
      node.append(document.createTextNode(content.slice(last)));
      parent.append(node);
    });
  }

  function clearCustomViewObjectUrls() {
    state.customViewObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    state.customViewObjectUrls = [];
  }

  function clearRunImageObjectUrls() {
    runImageObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    runImageObjectUrls.clear();
  }

  async function loadCustomTraceAttachment(uri, mediaType, placeholder, mediaElement) {
    const reference = new URL(uri);
    const attachmentId = reference.hostname || reference.pathname.replace(/^\/+/, "");
    const traceId = reference.searchParams.get("trace_id") || state.selectedTraceId;
    if (!traceId || traceId !== state.selectedTraceId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attachmentId)) {
      throw new Error("The attachment reference does not match this trace.");
    }
    const response = await authorizedFetch("/api/3.0/mlflow/get-trace-artifact?" + query({ trace_id: traceId, path: attachmentId }));
    if (!response.ok) {
      let message = "The trace attachment could not be loaded.";
      try {
        const payload = await response.json();
        message = payload.message || message;
      } catch {}
      throw new Error(message);
    }
    const maximumBytes = mediaType === "image" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
    const responseLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(responseLength) && responseLength > maximumBytes) throw new Error("This attachment is too large for inline preview.");
    const bytes = await response.blob();
    if (bytes.size > maximumBytes) throw new Error("This attachment is too large for inline preview.");
    const declaredType = (reference.searchParams.get("content_type") || "").split(";")[0].trim().toLowerCase();
    if (declaredType && !declaredType.startsWith(mediaType + "/")) throw new Error("This attachment has a different media type.");
    const blob = new Blob([bytes], { type: declaredType });
    const objectUrl = URL.createObjectURL(blob);
    if (!placeholder.isConnected || state.selectedTraceId !== traceId) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    state.customViewObjectUrls.push(objectUrl);
    mediaElement.src = objectUrl;
    placeholder.replaceChildren(mediaElement);
  }

  async function logCustomFeedback(name, value, spanId) {
    if (!state.selectedTraceId) return;
    await api("/api/3.0/mlflow/traces/" + encodeURIComponent(state.selectedTraceId) + "/assessments", {
      method: "POST",
      body: JSON.stringify({ assessment: {
        trace_id: state.selectedTraceId,
        assessment_name: name || "User feedback",
        source: { source_type: "HUMAN", source_id: reviewUser },
        ...(spanId ? { span_id: spanId } : {}),
        feedback: { value },
      } }),
    });
    await showTrace(state.selectedTraceId);
  }

  async function submitCustomFeedback(formId) {
    const controls = Array.from($("#trace-custom-view").querySelectorAll("[data-custom-feedback-control]"))
      .filter((control) => control.dataset.formId === formId);
    const radios = controls.filter((control) => control.dataset.customFeedbackControl === "radio");
    const assessments = [];
    radios.forEach((control) => {
      const selected = control.querySelector("input[type=radio]:checked");
      if (!selected) return;
      const name = control.dataset.name;
      const rationaleControl = controls.find((candidate) => candidate.dataset.customFeedbackControl === "text"
        && candidate.dataset.name === name && candidate.dataset.field === "rationale"
        && (candidate.dataset.spanId || "") === (control.dataset.spanId || ""));
      const rationale = rationaleControl?.value.trim();
      assessments.push({
        assessment_name: name,
        value: selected.value,
        ...(rationale ? { rationale } : {}),
        ...(control.dataset.spanId ? { span_id: control.dataset.spanId } : {}),
      });
    });
    controls.filter((control) => control.dataset.customFeedbackControl === "text").forEach((control) => {
      const value = control.value.trim();
      if (!value) return;
      const hasRadio = radios.some((radio) => radio.dataset.name === control.dataset.name
        && (radio.dataset.spanId || "") === (control.dataset.spanId || ""));
      if (control.dataset.field === "rationale" && hasRadio) return;
      assessments.push({
        assessment_name: control.dataset.name,
        value,
        ...(control.dataset.spanId ? { span_id: control.dataset.spanId } : {}),
      });
    });
    if (assessments.length === 0) throw new Error("Choose an option or enter feedback before submitting.");
    for (const item of assessments) {
      await api("/api/3.0/mlflow/traces/" + encodeURIComponent(state.selectedTraceId) + "/assessments", {
        method: "POST",
        body: JSON.stringify({ assessment: {
          trace_id: state.selectedTraceId,
          assessment_name: item.assessment_name,
          source: { source_type: "HUMAN", source_id: reviewUser },
          ...(item.span_id ? { span_id: item.span_id } : {}),
          feedback: { value: item.value },
          ...(item.rationale ? { rationale: item.rationale } : {}),
        } }),
      });
    }
    await showTrace(state.selectedTraceId);
  }

  function renderTraceCustomView() {
    const view = selectedCustomView();
    const custom = $("#trace-custom-view");
    const defaultContent = $("#trace-default-content");
    const isDefault = state.selectedCustomViewId === "default" || !view;
    clearCustomViewObjectUrls();
    custom.replaceChildren();
    custom.hidden = isDefault;
    defaultContent.hidden = !isDefault;
    if (isDefault) return;
    if (view.unreadable) {
      custom.append(text("div", "This saved view could not be read. Edit its definition to replace it.", "custom-view-empty"));
      return;
    }
    const trace = state.selectedTrace;
    if (!trace) return;
    try {
      const info = trace.trace_info;
      const spans = trace.spans || [];
      const parsed = validateCustomViewTemplate(view.template);
      const renderComponent = (id, depth = 0, ancestors = new Set()) => {
        if (depth > 24 || ancestors.has(id)) return text("div", "Component layout contains a cycle.", "custom-view-empty");
        const component = parsed.byId.get(id);
        if (!component) return text("div", "Component is unavailable.", "custom-view-empty");
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(id);
        const resolved = (key) => resolveCustomViewValue(component[key], info, spans);
        const addChildren = (parent, children) => (children || []).forEach((childId) => parent.append(renderComponent(childId, depth + 1, nextAncestors)));
        if (component.component === "Row" || component.component === "Column") {
          const node = document.createElement("div");
          node.className = component.component === "Row" ? "custom-view-row" : "custom-view-column";
          if (component.weight) node.style.flex = String(component.weight);
          addChildren(node, component.children);
          return node;
        }
        if (component.component === "Card") {
          const node = document.createElement("article");
          node.className = "custom-view-card";
          if (component.weight) node.style.flex = String(component.weight);
          node.append(renderComponent(component.child, depth + 1, nextAncestors));
          return node;
        }
        if (component.component === "Text") {
          const variant = typeof component.variant === "string" ? component.variant : "body";
          const heading = /^h[1-3]$/.test(variant);
          const node = document.createElement(heading ? variant : "div");
          node.className = heading ? "custom-view-heading" : variant === "caption" ? "notice" : "";
          node.textContent = customViewDisplayValue(resolved("text"));
          if (component.weight) node.style.flex = String(component.weight);
          return node;
        }
        if (component.component === "Markdown") {
          const node = document.createElement("section");
          node.className = "custom-view-markdown";
          if (component.title) node.append(text("h3", customViewDisplayValue(resolved("title")), "custom-view-heading"));
          renderCustomMarkdown(node, customViewDisplayValue(resolved("text")));
          return node;
        }
        if (component.component === "Icon") {
          const symbols = { clock: "◷", checkCircle: "✓", xCircle: "×", wrench: "⌕", checklist: "☷", hash: "#", list: "☰" };
          const node = text("span", symbols[resolved("name")] || "◇");
          node.setAttribute("aria-label", String(resolved("name") || "Icon"));
          if (Number.isFinite(component.size)) node.style.fontSize = Number(component.size) + "px";
          return node;
        }
        if (component.component === "StatCard") {
          const node = document.createElement("article");
          node.className = "custom-view-stat";
          if (component.weight) node.style.flex = String(component.weight);
          const icon = component.icon ? text("span", " " + customViewDisplayValue(resolved("icon"))) : null;
          const value = document.createElement("div");
          value.className = "custom-view-stat-value";
          value.append(text("span", customViewDisplayValue(resolved("value"))));
          if (icon) value.append(icon);
          node.append(value, text("div", customViewDisplayValue(resolved("label")), "custom-view-stat-label"));
          if (component.caption) node.append(text("div", customViewDisplayValue(resolved("caption")), "notice"));
          return node;
        }
        if (component.component === "KeyValueViewer") {
          const node = document.createElement("section");
          node.className = "custom-view-kv";
          if (component.weight) node.style.flex = String(component.weight);
          const label = customViewDisplayValue(resolved("label"));
          if (label !== "—") node.append(text("div", label, "custom-view-kv-label"));
          const value = resolved("value");
          const preview = document.createElement("pre");
          const format = document.createElement("select");
          format.className = "field";
          ["json", "text", "markdown"].forEach((name) => format.append(new Option(name.toUpperCase(), name)));
          format.value = ["json", "text", "markdown"].includes(component.initialFormat) ? component.initialFormat : "json";
          const showValue = () => {
            preview.replaceChildren();
            preview.className = "";
            if (format.value === "markdown") {
              preview.className = "custom-view-markdown";
              renderCustomMarkdown(preview, customViewDisplayValue(value));
            } else if (format.value === "json" && typeof value === "string") preview.textContent = JSON.stringify(value);
            else preview.textContent = customViewDisplayValue(value);
          };
          showValue();
          format.addEventListener("change", showValue);
          if (component.hideFormatToggle !== true && typeof value === "string") node.append(format);
          node.append(preview);
          return node;
        }
        if (component.component === "AssessmentBoard") {
          const node = document.createElement("section");
          node.className = "custom-view-column";
          if (component.title) node.append(text("h3", customViewDisplayValue(resolved("title")), "custom-view-heading"));
          if (component.children && component.children.$source === "assessments") {
            const assessments = (info.assessments || []).filter((assessment) => assessment.valid !== false);
            if (assessments.length === 0) node.append(text("div", customViewDisplayValue(resolved("emptyMessage")) === "—" ? "No assessments to display." : customViewDisplayValue(resolved("emptyMessage")), "custom-view-empty"));
            assessments.forEach((assessment) => {
              const details = document.createElement("article");
              const rawValue = assessment.feedback?.value ?? assessment.expectation?.value ?? assessment.expectation?.serialized_value?.value;
              const value = rawValue === undefined || rawValue === null ? "" : customViewDisplayValue(rawValue);
              const sentiment = rawValue === true || ["yes", "pass", "passed", "correct", "true"].includes(String(rawValue).toLowerCase()) ? "positive"
                : rawValue === false || ["no", "fail", "failed", "incorrect", "false"].includes(String(rawValue).toLowerCase()) ? "negative" : "neutral";
              details.className = "custom-view-assessment " + sentiment;
              details.append(text("strong", assessment.assessment_name || "Assessment"));
              if (value) details.append(text("div", value, "custom-view-assessment-value"));
              if (assessment.rationale) details.append(text("p", assessment.rationale));
              if (assessment.source?.source_type) details.append(text("div", assessment.source.source_type, "notice"));
              node.append(details);
            });
          } else addChildren(node, component.children);
          return node;
        }
        if (component.component === "AssessmentCard") {
          const sentiment = ["positive", "negative", "neutral", "error"].includes(component.sentiment) ? component.sentiment : "neutral";
          const node = document.createElement("article");
          node.className = "custom-view-assessment " + sentiment;
          node.append(text("strong", customViewDisplayValue(resolved("name"))));
          if (component.value !== undefined) node.append(text("div", customViewDisplayValue(resolved("value")), "custom-view-assessment-value"));
          if (component.rationale !== undefined) node.append(text("p", customViewDisplayValue(resolved("rationale"))));
          if (component.source !== undefined) node.append(text("div", customViewDisplayValue(resolved("source")), "notice"));
          return node;
        }
        if (component.component === "FeedbackThumbsUpDownButtons") {
          const name = component.name ? customViewDisplayValue(resolved("name")) : "User feedback";
          const spanId = component.spanId ? customViewDisplayValue(resolved("spanId")) : "";
          const currentAssessment = (info.assessments || []).find((assessment) => assessment.valid !== false
            && assessment.assessment_name === name && (assessment.span_id || "") === spanId && typeof assessment.feedback?.value === "boolean");
          const currentValue = typeof resolved("value") === "boolean" ? resolved("value") : currentAssessment?.feedback?.value;
          const node = document.createElement("div");
          node.className = "custom-feedback-row";
          if (component.label) node.append(text("span", customViewDisplayValue(resolved("label"))));
          [[true, "👍", "Thumbs up"], [false, "👎", "Thumbs down"]].forEach(([value, glyph, label]) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "button small" + (currentValue === value ? " primary" : "");
            button.textContent = glyph;
            button.title = label;
            button.setAttribute("aria-label", label);
            button.setAttribute("aria-pressed", String(currentValue === value));
            button.addEventListener("click", () => {
              button.disabled = true;
              logCustomFeedback(name, value, spanId === "—" ? "" : spanId).catch(showError).finally(() => { button.disabled = false; });
            });
            node.append(button);
          });
          if (component.weight) node.style.flex = String(component.weight);
          return node;
        }
        if (component.component === "RadioGroup") {
          const name = customViewDisplayValue(resolved("name"));
          const formId = customViewDisplayValue(resolved("formId"));
          const spanId = component.spanId ? customViewDisplayValue(resolved("spanId")) : "";
          const fieldset = document.createElement("fieldset");
          fieldset.className = "review-question";
          fieldset.dataset.customFeedbackControl = "radio";
          fieldset.dataset.name = name;
          fieldset.dataset.formId = formId;
          fieldset.dataset.spanId = spanId === "—" ? "" : spanId;
          const label = component.label ? customViewDisplayValue(resolved("label")) : name;
          fieldset.append(text("legend", label, "review-question-title"));
          const selectedValue = resolved("value");
          const savedAssessment = (info.assessments || []).find((assessment) => assessment.valid !== false
            && assessment.assessment_name === name && (assessment.span_id || "") === (spanId === "—" ? "" : spanId));
          const checkedValue = selectedValue === undefined ? savedAssessment?.feedback?.value : selectedValue;
          const groupName = "custom-feedback-" + formId + "-" + component.id;
          component.options.forEach((option) => {
            const optionLabel = customViewDisplayValue(resolveCustomViewValue(option.label, info, spans));
            const optionValue = String(option.value);
            const row = document.createElement("label");
            row.className = "review-option";
            const input = document.createElement("input");
            input.type = "radio";
            input.name = groupName;
            input.value = optionValue;
            input.checked = String(checkedValue) === optionValue;
            row.append(input, text("span", optionLabel));
            fieldset.append(row);
          });
          if (component.weight) fieldset.style.flex = String(component.weight);
          return fieldset;
        }
        if (component.component === "FeedbackInputText") {
          const name = customViewDisplayValue(resolved("name"));
          const formId = customViewDisplayValue(resolved("formId"));
          const field = component.field === "value" ? "value" : "rationale";
          const spanId = component.spanId ? customViewDisplayValue(resolved("spanId")) : "";
          const wrapper = document.createElement("label");
          wrapper.className = "prompt-field";
          wrapper.append(text("span", component.label ? customViewDisplayValue(resolved("label")) : name));
          const input = document.createElement("textarea");
          input.className = "field";
          input.rows = 3;
          input.placeholder = component.placeholder ? customViewDisplayValue(resolved("placeholder")) : "";
          input.value = component.value !== undefined ? customViewDisplayValue(resolved("value")) : "";
          input.dataset.customFeedbackControl = "text";
          input.dataset.name = name;
          input.dataset.formId = formId;
          input.dataset.field = field;
          input.dataset.spanId = spanId === "—" ? "" : spanId;
          wrapper.append(input);
          if (component.weight) wrapper.style.flex = String(component.weight);
          return wrapper;
        }
        if (component.component === "FeedbackSubmit") {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button primary";
          const formId = customViewDisplayValue(resolved("formId"));
          button.textContent = component.label ? customViewDisplayValue(resolved("label")) : "Submit feedback";
          button.addEventListener("click", () => {
            button.disabled = true;
            submitCustomFeedback(formId).catch(showError).finally(() => { button.disabled = false; });
          });
          return button;
        }
        if (component.component === "TraceImage") {
          const value = customViewDisplayValue(resolved("uri"));
          let url;
          try { url = new URL(value, window.location.href); } catch {}
          const node = document.createElement("div");
          if (component.title) node.append(text("h3", customViewDisplayValue(resolved("title")), "custom-view-heading"));
          if (url && (url.protocol === "http:" || url.protocol === "https:") && value !== "—") {
            const image = document.createElement("img");
            image.className = "custom-view-image";
            image.src = url.href;
            image.alt = component.title ? customViewDisplayValue(resolved("title")) : "Trace image";
            node.append(image);
          } else if (value.startsWith("mlflow-attachment://")) {
            const placeholder = text("div", "Loading trace image…", "custom-view-empty");
            const image = document.createElement("img");
            image.className = "custom-view-image";
            image.alt = component.title ? customViewDisplayValue(resolved("title")) : "Trace image";
            node.append(placeholder);
            loadCustomTraceAttachment(value, "image", placeholder, image).catch(() => {
              if (placeholder.isConnected) placeholder.textContent = "Image preview is unavailable for this attachment.";
            });
          } else if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,/i.test(value)) {
            const image = document.createElement("img");
            image.className = "custom-view-image";
            image.src = value;
            image.alt = component.title ? customViewDisplayValue(resolved("title")) : "Trace image";
            node.append(image);
          } else node.append(text("div", "Image is not available for this trace.", "custom-view-empty"));
          return node;
        }
        if (component.component === "TraceAudio") {
          const value = customViewDisplayValue(resolved("uri"));
          let url;
          try { url = new URL(value, window.location.href); } catch {}
          const node = document.createElement("div");
          if (component.title) node.append(text("h3", customViewDisplayValue(resolved("title")), "custom-view-heading"));
          if (url && (url.protocol === "http:" || url.protocol === "https:") && value !== "—") {
            const audio = document.createElement("audio");
            audio.controls = true;
            audio.src = url.href;
            node.append(audio);
          } else if (value.startsWith("mlflow-attachment://")) {
            const placeholder = text("div", "Loading trace audio…", "custom-view-empty");
            const audio = document.createElement("audio");
            audio.controls = true;
            node.append(placeholder);
            loadCustomTraceAttachment(value, "audio", placeholder, audio).catch(() => {
              if (placeholder.isConnected) placeholder.textContent = "Audio preview is unavailable for this attachment.";
            });
          } else if (/^data:audio\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(value)) {
            const audio = document.createElement("audio");
            audio.controls = true;
            audio.src = value;
            node.append(audio);
          } else node.append(text("div", "Audio is not available for this trace.", "custom-view-empty"));
          return node;
        }
        return text("div", "Unsupported component.", "custom-view-empty");
      };
      custom.append(renderComponent("root"));
    } catch (error) {
      custom.append(text("div", error instanceof Error ? error.message : String(error), "custom-view-empty"));
    }
  }

  async function loadTraces() {
    const response = await api("/api/3.0/mlflow/traces/search", {
      method: "POST",
      body: JSON.stringify({
        locations: [{ type: "MLFLOW_EXPERIMENT", mlflow_experiment: { experiment_id: state.selectedExperimentId } }],
        max_results: 100,
        order_by: ["timestamp_ms DESC"],
      }),
    });
    state.traces = response.traces || [];
    $("#trace-count").textContent = String(state.traces.length);
    $("#trace-error-count").textContent = String(state.traces.filter((trace) => trace.state === "ERROR").length);
    const body = $("#traces-body");
    body.replaceChildren();
    $("#traces-empty").hidden = state.traces.length !== 0;
    state.traces.forEach((trace) => {
      const row = document.createElement("tr");
      row.dataset.id = trace.trace_id;
      const name = trace.trace_metadata?.["mlflow.traceName"] || trace.trace_id;
      const stateClass = trace.state === "ERROR" ? "status failed" : "status";
      row.append(
        text("td", name, "run-name"),
        text("td", trace.trace_id, "mono"),
        text("td", trace.state, stateClass),
        text("td", formatTime(trace.request_time)),
        text("td", formatTraceDuration(trace.execution_duration)),
      );
      body.append(row);
    });
    renderReviewTraceSelector();
  }

  function populateReviewSchemaSelect(selector, selectedIds = []) {
    const select = $(selector);
    if (!select) return;
    const selected = new Set(selectedIds);
    select.replaceChildren();
    state.reviewSchemas.forEach((schema) => {
      const option = document.createElement("option");
      option.value = schema.schema_id;
      option.textContent = schema.name + " · " + schema.type;
      option.selected = selected.has(schema.schema_id);
      select.append(option);
    });
  }

  function renderReviewTraceSelector() {
    const select = $("#review-trace-selector");
    if (!select) return;
    select.replaceChildren();
    state.traces.forEach((trace) => {
      const option = document.createElement("option");
      option.value = trace.trace_id;
      option.textContent = (trace.trace_metadata?.["mlflow.traceName"] || "Trace") + " · " + trace.trace_id;
      select.append(option);
    });
  }

  async function loadReviewQueues() {
    const experimentId = state.selectedExperimentId;
    const [queueResponse, schemaResponse] = await Promise.all([
      api("/api/3.0/mlflow/review-queues/list", {
        method: "POST",
        body: JSON.stringify({ experiment_id: experimentId, max_results: 1000 }),
      }),
      api("/api/3.0/mlflow/label-schemas/list?" + query({ experiment_id: experimentId, max_results: 100 })),
      loadTraces(),
    ]);
    state.reviewQueues = queueResponse.review_queues || [];
    state.reviewSchemas = schemaResponse.label_schemas || [];
    $("#review-queue-count").textContent = String(state.reviewQueues.length);
    populateReviewSchemaSelect("#review-queue-schemas");
    renderReviewQueues();
    renderReviewTraceSelector();
    if (state.selectedReviewQueueId && state.reviewQueues.some((queue) => queue.queue_id === state.selectedReviewQueueId)) {
      await selectReviewQueue(state.selectedReviewQueueId);
    } else {
      state.selectedReviewQueueId = null;
      state.selectedReviewQueue = null;
      $("#review-queue-detail").hidden = true;
      $("#review-item-detail").hidden = true;
      $("#review-item-count").textContent = "0";
      $("#review-pending-count").textContent = "0";
      renderReviewQueues();
    }
  }

  function renderReviewQueues() {
    const list = $("#review-queue-list");
    list.replaceChildren();
    $("#review-queues-empty").hidden = state.reviewQueues.length !== 0;
    state.reviewQueues.forEach((queue) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "model-card prompt-card review-queue-card" + (queue.queue_id === state.selectedReviewQueueId ? " selected" : "");
      const details = document.createElement("div");
      details.append(text("div", queue.name, "model-name"));
      const questionCount = queue.queue_type === "USER" ? state.reviewSchemas.length + " questions" : queue.schema_ids.length + " questions";
      details.append(text("div", queue.queue_type + " · " + queue.users.length + " reviewers · " + questionCount, "model-description"));
      button.append(details);
      button.addEventListener("click", () => selectReviewQueue(queue.queue_id).catch(showError));
      list.append(button);
    });
  }

  async function selectReviewQueue(queueId) {
    const response = await api("/api/3.0/mlflow/review-queues/get", {
      method: "POST",
      body: JSON.stringify({ queue_id: queueId }),
    });
    state.selectedReviewQueueId = queueId;
    state.selectedReviewQueue = response.review_queue;
    state.selectedReviewItemId = null;
    state.selectedReviewTrace = null;
    $("#review-item-detail").hidden = true;
    $("#review-queue-detail").hidden = false;
    $("#review-queue-detail-title").textContent = state.selectedReviewQueue.name;
    $("#review-queue-detail-subtitle").textContent = state.selectedReviewQueue.queue_id + " · " + state.selectedReviewQueue.queue_type;
    $("#review-edit-name").value = state.selectedReviewQueue.name;
    $("#review-edit-users").value = state.selectedReviewQueue.users.join(", ");
    $("#review-queue-edit-fields").hidden = state.selectedReviewQueue.queue_type === "USER";
    populateReviewSchemaSelect("#review-edit-schemas", state.selectedReviewQueue.schema_ids);
    renderReviewQueues();
    await loadReviewQueueItems(false);
  }

  async function loadReviewQueueItems(append) {
    const queue = state.selectedReviewQueue;
    if (!queue) return;
    const status = $("#review-item-status-filter").value;
    const response = await api("/api/3.0/mlflow/review-queues/items/list", {
      method: "POST",
      body: JSON.stringify({
        queue_id: queue.queue_id,
        ...(status ? { status } : {}),
        max_results: 100,
        ...(append && state.reviewItemsNextPageToken ? { page_token: state.reviewItemsNextPageToken } : {}),
      }),
    });
    state.reviewQueueItems = append ? state.reviewQueueItems.concat(response.items || []) : response.items || [];
    state.reviewItemsNextPageToken = response.next_page_token || null;
    renderReviewQueueItems();
  }

  function renderReviewQueueItems() {
    const body = $("#review-items-body");
    body.replaceChildren();
    const items = state.reviewQueueItems;
    $("#review-item-count").textContent = String(items.length);
    $("#review-pending-count").textContent = String(items.filter((item) => item.status === "PENDING").length);
    $("#review-items-empty").hidden = items.length !== 0;
    $("#load-more-review-items").hidden = !state.reviewItemsNextPageToken;
    items.forEach((item) => {
      const row = document.createElement("tr");
      const statusClass = item.status === "DECLINED" ? "status failed" : item.status === "PENDING" ? "status running" : "status";
      const action = document.createElement("button");
      action.type = "button";
      action.className = "button small";
      action.dataset.reviewItemId = item.item_id;
      action.textContent = "Review";
      const trace = state.traces.find((candidate) => candidate.trace_id === item.item_id);
      const traceCell = document.createElement("td");
      traceCell.append(
        text("div", trace?.trace_metadata?.["mlflow.traceName"] || "Trace", "run-name"),
        text("div", item.item_id, "mono"),
      );
      row.append(
        traceCell,
        text("td", item.status, statusClass),
        text("td", item.completed_by || "—"),
        text("td", formatTime(item.last_update_time_ms)),
      );
      const actionCell = document.createElement("td");
      actionCell.append(action);
      row.append(actionCell);
      body.append(row);
    });
  }

  function currentReviewSchemas(queue) {
    const ids = queue.queue_type === "USER" ? null : new Set(queue.schema_ids);
    return state.reviewSchemas.filter((schema) => ids === null || ids.has(schema.schema_id));
  }

  function priorReviewAssessment(assessments, queueId, schemaId) {
    return (assessments || [])
      .filter((assessment) => assessment.valid !== false
        && assessment.metadata?.["mlflow.review_queue_id"] === queueId
        && assessment.metadata?.["mlflow.label_schema_id"] === schemaId)
      .sort((left, right) => String(right.create_time).localeCompare(String(left.create_time)))[0];
  }

  function renderReviewQuestions(traceInfo, queue) {
    const form = $("#review-question-form");
    form.replaceChildren();
    const schemas = currentReviewSchemas(queue);
    if (schemas.length === 0) {
      form.append(text("div", "This queue has no questions. Save the review to complete the trace.", "notice"));
      return;
    }
    schemas.forEach((schema) => {
      const previous = priorReviewAssessment(traceInfo.assessments, queue.queue_id, schema.schema_id);
      const previousValue = previous?.feedback?.value ?? previous?.expectation?.value;
      const wrapper = document.createElement("div");
      wrapper.className = "review-question";
      wrapper.dataset.schemaId = schema.schema_id;
      wrapper.append(text("div", schema.name, "review-question-title"));
      if (schema.instruction) wrapper.append(text("div", schema.instruction, "review-question-hint"));
      const input = schema.input || {};
      let control;
      if (input.pass_fail) {
        control = document.createElement("select");
        control.append(new Option("Choose an answer", ""));
        control.append(new Option(input.pass_fail.positive_label || "Yes", input.pass_fail.positive_label || "Yes"));
        control.append(new Option(input.pass_fail.negative_label || "No", input.pass_fail.negative_label || "No"));
      } else if (input.categorical) {
        control = document.createElement("select");
        control.multiple = Boolean(input.categorical.multi_select);
        if (!control.multiple) control.append(new Option("Choose an answer", ""));
        (input.categorical.options || []).forEach((option) => control.append(new Option(option, option)));
      } else if (input.numeric) {
        control = document.createElement("input");
        control.type = "number";
        control.step = "any";
        if (input.numeric.min_value !== undefined) control.min = String(input.numeric.min_value);
        if (input.numeric.max_value !== undefined) control.max = String(input.numeric.max_value);
      } else {
        control = document.createElement("textarea");
        control.rows = 3;
        if (input.text?.max_length !== undefined) control.maxLength = input.text.max_length;
      }
      control.className = "field review-answer";
      if (control.multiple) control.size = Math.min(6, Math.max(3, input.categorical.options.length));
      else control.required = true;
      if (Array.isArray(previousValue) && control.multiple) {
        const selected = new Set(previousValue);
        Array.from(control.options).forEach((option) => { option.selected = selected.has(option.value); });
      } else if (previousValue !== undefined && previousValue !== null) control.value = String(previousValue);
      wrapper.append(control);
      if (schema.enable_comment) {
        const rationale = document.createElement("textarea");
        rationale.className = "field review-rationale";
        rationale.rows = 2;
        rationale.placeholder = "Optional rationale";
        rationale.value = previous?.rationale || "";
        wrapper.append(rationale);
      }
      form.append(wrapper);
    });
  }

  async function showReviewItem(itemId) {
    const queue = state.selectedReviewQueue;
    if (!queue) return;
    const response = await api("/api/3.0/mlflow/traces/get?" + query({ trace_id: itemId }));
    const trace = response.trace;
    const info = trace.trace_info;
    state.selectedReviewItemId = itemId;
    state.selectedReviewTrace = trace;
    $("#review-item-detail-title").textContent = info.trace_metadata?.["mlflow.traceName"] || "Trace review";
    $("#review-item-detail-id").textContent = itemId + " · " + info.state;
    $("#review-trace-request").textContent = info.request_preview || info.request || "No request preview";
    $("#review-trace-response").textContent = info.response_preview || info.response || "No response preview";
    renderReviewQuestions(info, queue);
    const item = state.reviewQueueItems.find((candidate) => candidate.item_id === itemId);
    $("#reopen-review-item").hidden = !item || item.status === "PENDING";
    $("#decline-review-item").hidden = !item || item.status !== "PENDING";
    $("#save-review-answers").textContent = item?.status === "COMPLETE" ? "Save answers" : "Save answers and complete";
    $("#review-item-detail").hidden = false;
  }

  function reviewAnswerValue(schema, wrapper) {
    const control = wrapper.querySelector(".review-answer");
    if (control.multiple) {
      const values = Array.from(control.selectedOptions).map((option) => option.value);
      if (values.length === 0) throw new Error("Answer every review question before completing this trace.");
      return values;
    }
    if (schema.input.numeric) {
      if (control.value.trim() === "") throw new Error("Answer every review question before completing this trace.");
      const value = Number(control.value);
      if (!Number.isFinite(value)) throw new Error("Enter a valid numeric answer.");
      return value;
    }
    if (control.value.trim() === "") throw new Error("Answer every review question before completing this trace.");
    return control.value;
  }

  async function saveReviewAnswers() {
    const queue = state.selectedReviewQueue;
    const trace = state.selectedReviewTrace;
    const itemId = state.selectedReviewItemId;
    if (!queue || !trace || !itemId) return;
    const info = trace.trace_info;
    const schemas = currentReviewSchemas(queue);
    const assessments = schemas.map((schema) => {
      const wrapper = Array.from($("#review-question-form").querySelectorAll("[data-schema-id]"))
        .find((element) => element.dataset.schemaId === schema.schema_id);
      if (!wrapper) return null;
      const value = reviewAnswerValue(schema, wrapper);
      const rationale = wrapper.querySelector(".review-rationale")?.value.trim();
      const previous = priorReviewAssessment(info.assessments, queue.queue_id, schema.schema_id);
      return {
        trace_id: itemId,
        assessment_name: schema.name,
        source: { source_type: "HUMAN", source_id: reviewUser },
        metadata: {
          "mlflow.review_queue_id": queue.queue_id,
          "mlflow.label_schema_id": schema.schema_id,
        },
        ...(schema.type === "EXPECTATION" ? { expectation: { value } } : { feedback: { value } }),
        ...(rationale ? { rationale } : {}),
        ...(previous?.assessment_id ? { overrides: previous.assessment_id } : {}),
      };
    }).filter(Boolean);
    for (const assessment of assessments) {
      await api("/api/3.0/mlflow/traces/" + encodeURIComponent(itemId) + "/assessments", {
        method: "POST",
        body: JSON.stringify({ assessment }),
      });
    }
    await setReviewItemStatus(itemId, "COMPLETE");
    await showReviewItem(itemId);
  }

  async function setReviewItemStatus(itemId, status) {
    const queue = state.selectedReviewQueue;
    if (!queue) return;
    await api("/api/3.0/mlflow/review-queues/items/set-status", {
      method: "POST",
      body: JSON.stringify({
        queue_id: queue.queue_id,
        item_id: itemId,
        status,
        ...(status === "PENDING" ? {} : { completed_by: reviewUser }),
      }),
    });
    await loadReviewQueueItems(false);
  }

  async function createReviewQueue() {
    const queueType = $("#review-queue-type").value;
    if (queueType === "USER") {
      await api("/api/3.0/mlflow/review-queues/get-or-create-user", {
        method: "POST",
        body: JSON.stringify({ experiment_id: state.selectedExperimentId, user: reviewUser }),
      });
    } else {
      const name = $("#review-queue-name").value.trim();
      if (!name) throw new Error("Enter a name for this review queue.");
      const users = $("#review-queue-users").value.split(",").map((user) => user.trim()).filter(Boolean);
      const schemaIds = Array.from($("#review-queue-schemas").selectedOptions).map((option) => option.value);
      await api("/api/3.0/mlflow/review-queues/create", {
        method: "POST",
        body: JSON.stringify({ experiment_id: state.selectedExperimentId, name, queue_type: "CUSTOM", users, schema_ids: schemaIds }),
      });
    }
    $("#review-queue-create-panel").hidden = true;
    await loadReviewQueues();
  }

  async function saveReviewQueueSettings() {
    const queue = state.selectedReviewQueue;
    if (!queue || queue.queue_type === "USER") return;
    const name = $("#review-edit-name").value.trim();
    const users = $("#review-edit-users").value.split(",").map((user) => user.trim()).filter(Boolean);
    const schemaIds = Array.from($("#review-edit-schemas").selectedOptions).map((option) => option.value).sort();
    const currentSchemaIds = [...queue.schema_ids].sort();
    const body = { queue_id: queue.queue_id, name, update_users: true, users };
    if (schemaIds.length !== currentSchemaIds.length || schemaIds.some((schemaId, index) => schemaId !== currentSchemaIds[index])) {
      body.update_schema_ids = true;
      body.schema_ids = schemaIds;
    }
    await api("/api/3.0/mlflow/review-queues/update", {
      method: "POST",
      body: JSON.stringify(body),
    });
    await loadReviewQueues();
  }

  async function addSelectedReviewTraces() {
    const queue = state.selectedReviewQueue;
    if (!queue) return;
    const itemIds = Array.from($("#review-trace-selector").selectedOptions).map((option) => option.value);
    if (itemIds.length === 0) throw new Error("Select at least one trace to add.");
    await api("/api/3.0/mlflow/review-queues/items/add", {
      method: "POST",
      body: JSON.stringify({ queue_id: queue.queue_id, item_type: "TRACE", item_ids: itemIds }),
    });
    $("#review-trace-selector").selectedIndex = -1;
    await loadReviewQueueItems(false);
  }

  async function deleteSelectedReviewQueue() {
    const queue = state.selectedReviewQueue;
    if (!queue || !window.confirm("Delete review queue '" + queue.name + "'?")) return;
    await api("/api/3.0/mlflow/review-queues/delete", {
      method: "POST",
      body: JSON.stringify({ queue_id: queue.queue_id }),
    });
    state.selectedReviewQueueId = null;
    state.selectedReviewQueue = null;
    await loadReviewQueues();
  }

  const issueCategories = (value) => value.split(",").map((category) => category.trim()).filter(Boolean);

  function renderIssueDetectionStatus() {
    const run = state.issueDetectionRuns.get(state.selectedExperimentId);
    const status = $("#issue-detection-status");
    const cancel = $("#cancel-issue-detection");
    const start = $("#start-issue-detection");
    if (!run) {
      status.hidden = true;
      cancel.hidden = true;
      start.disabled = false;
      return;
    }
    status.hidden = false;
    status.textContent = run.status + " · " + run.run_id + (run.error_message ? " · " + run.error_message : "");
    cancel.hidden = run.status !== "running";
    start.disabled = run.status === "running";
  }

  function scheduleIssueDetectionPoll(experimentId, runId) {
    const previous = state.issueDetectionPollTimers.get(runId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(async () => {
      try {
        const response = await api("/api/3.0/mlflow/issues/detection-runs/" + encodeURIComponent(runId));
        const current = state.issueDetectionRuns.get(experimentId);
        if (!current || current.run_id !== runId || current.status !== "running") return;
        state.issueDetectionRuns.set(experimentId, response.issue_detection_run);
        if (state.selectedExperimentId === experimentId) renderIssueDetectionStatus();
        if (response.issue_detection_run.status === "running") {
          scheduleIssueDetectionPoll(experimentId, runId);
        } else {
          state.issueDetectionPollTimers.delete(runId);
          if (state.selectedExperimentId === experimentId && state.view === "issues") await loadIssues();
        }
      } catch (error) {
        showError(error);
      }
    }, 1000);
    state.issueDetectionPollTimers.set(runId, timer);
  }

  async function startIssueDetection() {
    const experimentId = state.selectedExperimentId;
    const model = $("#issue-detection-model").value.trim();
    const filter = $("#issue-detection-filter").value.trim();
    if (!model) throw new Error("Enter a model name for issue detection.");
    const start = $("#start-issue-detection");
    start.disabled = true;
    try {
      const response = await api("/api/3.0/mlflow/issues/detect", {
        method: "POST",
        body: JSON.stringify({
          experiment_id: experimentId,
          model,
          ...(filter ? { filter_string: filter } : {}),
          idempotency_token: crypto.randomUUID(),
        }),
      });
      state.issueDetectionRuns.set(experimentId, response.issue_detection_run);
      if (state.selectedExperimentId === experimentId) renderIssueDetectionStatus();
      if (response.issue_detection_run.status === "running") {
        scheduleIssueDetectionPoll(experimentId, response.issue_detection_run.run_id);
      }
      clearError();
    } finally {
      if (state.selectedExperimentId === experimentId) renderIssueDetectionStatus();
    }
  }

  async function cancelIssueDetection() {
    const experimentId = state.selectedExperimentId;
    const run = state.issueDetectionRuns.get(experimentId);
    if (!run || run.status !== "running") return;
    const response = await api("/api/3.0/mlflow/issues/detection-runs/" + encodeURIComponent(run.run_id) + "/cancel", {
      method: "POST",
      body: JSON.stringify({}),
    });
    state.issueDetectionRuns.set(experimentId, response.issue_detection_run);
    renderIssueDetectionStatus();
    if (response.issue_detection_run.status !== "running") {
      const timer = state.issueDetectionPollTimers.get(run.run_id);
      if (timer) clearTimeout(timer);
      state.issueDetectionPollTimers.delete(run.run_id);
    }
    clearError();
  }

  function formatIssueDetectionInterval(seconds) {
    const units = [[86400, "day"], [3600, "hour"], [60, "minute"]];
    for (const [size, name] of units) {
      if (seconds % size === 0) {
        const count = seconds / size;
        return count + " " + name + (count === 1 ? "" : "s");
      }
    }
    return seconds + " seconds";
  }

  async function loadIssueDetectionSchedules() {
    const experimentId = state.selectedExperimentId;
    const body = $("#issue-schedules-body");
    state.issueDetectionSchedules = [];
    body.replaceChildren();
    $("#issue-schedules-empty").hidden = true;
    const response = await api("/api/3.0/mlflow/issues/detection-schedules?" + query({ experiment_id: experimentId }));
    if (experimentId !== state.selectedExperimentId) return;
    state.issueDetectionSchedules = response.schedules || [];
    $("#issue-schedules-empty").hidden = state.issueDetectionSchedules.length !== 0;
    state.issueDetectionSchedules.forEach((schedule) => {
      const row = document.createElement("tr");
      row.dataset.id = schedule.schedule_id;
      const stateCell = text("td", schedule.enabled ? "Enabled" : "Paused", schedule.enabled ? "status running" : "status");
      const actions = document.createElement("td");
      const actionButtons = document.createElement("div");
      actionButtons.className = "issue-schedule-actions";
      const toggle = text("button", schedule.enabled ? "Pause" : "Enable", "button small");
      toggle.type = "button";
      toggle.dataset.action = "toggle";
      const remove = text("button", "Delete", "button small");
      remove.type = "button";
      remove.dataset.action = "delete";
      actionButtons.append(toggle, remove);
      actions.append(actionButtons);
      row.append(
        text("td", schedule.model),
        text("td", schedule.filter_string || "—"),
        text("td", formatIssueDetectionInterval(schedule.interval_seconds)),
        text("td", formatTime(schedule.next_run_time_ms)),
        text("td", formatTime(schedule.last_run_time_ms)),
        stateCell,
        text("td", schedule.last_error_message || "—", "issue-schedule-error"),
        actions,
      );
      body.append(row);
    });
  }

  async function createIssueDetectionSchedule() {
    const model = $("#issue-schedule-model").value.trim();
    const filter = $("#issue-schedule-filter").value.trim();
    const intervalMinutes = Number($("#issue-schedule-interval").value);
    if (!model) throw new Error("Enter a model name for scheduled issue detection.");
    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 525600) {
      throw new Error("Choose an interval between 1 minute and 1 year.");
    }
    const button = $("#create-issue-schedule");
    button.disabled = true;
    try {
      await api("/api/3.0/mlflow/issues/detection-schedules", {
        method: "POST",
        body: JSON.stringify({
          experiment_id: state.selectedExperimentId,
          model,
          interval_seconds: intervalMinutes * 60,
          ...(filter ? { filter_string: filter } : {}),
        }),
      });
      await loadIssueDetectionSchedules();
      clearError();
    } finally {
      button.disabled = false;
    }
  }

  async function updateIssueDetectionScheduleFromList(event) {
    const button = event.target.closest("button[data-action]");
    const row = button?.closest("tr[data-id]");
    if (!button || !row) return;
    const schedule = state.issueDetectionSchedules.find((item) => item.schedule_id === row.dataset.id);
    if (!schedule) return;
    if (button.dataset.action === "delete" && !window.confirm("Delete this issue detection schedule?")) return;
    button.disabled = true;
    try {
      if (button.dataset.action === "delete") {
        await api("/api/3.0/mlflow/issues/detection-schedules/" + encodeURIComponent(schedule.schedule_id), { method: "DELETE" });
      } else if (button.dataset.action === "toggle") {
        await api("/api/3.0/mlflow/issues/detection-schedules/" + encodeURIComponent(schedule.schedule_id), {
          method: "PATCH",
          body: JSON.stringify({ enabled: !schedule.enabled }),
        });
      }
      await loadIssueDetectionSchedules();
      clearError();
    } finally {
      button.disabled = false;
    }
  }

  async function loadIssues(append = false) {
    const name = $("#issue-filter-name").value.trim();
    const status = $("#issue-filter-status").value;
    const severity = $("#issue-filter-severity").value;
    const categories = issueCategories($("#issue-filter-categories").value);
    const body = {
      experiment_id: state.selectedExperimentId,
      max_results: 100,
      include_trace_count: true,
      include_total_count: true,
      ...(name ? { name } : {}),
      ...(status ? { statuses: [status] } : {}),
      ...(severity ? { severities: [severity] } : {}),
      ...(categories.length ? { categories } : {}),
      ...(append && state.issueNextPageToken ? { page_token: state.issueNextPageToken } : {}),
    };
    const response = await api("/api/3.0/mlflow/issues/search", { method: "POST", body: JSON.stringify(body) });
    state.issues = append ? [...state.issues, ...(response.issues || [])] : response.issues || [];
    state.issueNextPageToken = response.next_page_token || null;
    state.issueTotalCount = response.total_count ?? state.issues.length;
    $("#issue-count").textContent = String(state.issueTotalCount);
    $("#issue-pending-count").textContent = String(state.issues.filter((issue) => issue.status === "pending").length);
    $("#issue-experiment-id").textContent = state.selectedExperimentId;
    renderIssueDetectionStatus();
    const rows = $("#issues-body");
    rows.replaceChildren();
    $("#issues-empty").hidden = state.issues.length !== 0;
    $("#load-more-issues").hidden = !state.issueNextPageToken;
    state.issues.forEach((issue) => {
      const row = document.createElement("tr");
      row.dataset.id = issue.issue_id;
      const statusClass = issue.status === "pending" ? "status running" : issue.status === "rejected" ? "status failed" : "status";
      row.append(
        text("td", issue.name, "run-name"),
        text("td", issue.status, statusClass),
        text("td", issue.severity || "—"),
        text("td", (issue.categories || []).join(", ") || "—"),
        text("td", String(issue.trace_count ?? 0)),
        text("td", formatTime(issue.last_seen_timestamp)),
      );
      rows.append(row);
    });
    if (!append) {
      try { await loadIssueDetectionSchedules(); }
      catch (error) { showError(error); }
    }
  }

  async function showIssue(issueId) {
    const response = await api("/api/3.0/mlflow/issues/" + encodeURIComponent(issueId));
    const issue = response.issue;
    state.selectedIssueId = issue.issue_id;
    state.selectedIssue = issue;
    $("#issue-detail-title").textContent = issue.name;
    $("#issue-detail-id").textContent = issue.issue_id + " · " + issue.status;
    $("#issue-detail-name").value = issue.name;
    $("#issue-detail-status").value = issue.status;
    $("#issue-detail-severity").value = issue.severity || "";
    $("#issue-detail-categories").value = (issue.categories || []).join(", ");
    $("#issue-detail-description").value = issue.description || "";
    $("#issue-detail-metadata").value = JSON.stringify(issue.metadata || {}, null, 2);
    $("#issue-detail-actor").value = issue.last_updated_by || "";
    $("#issue-detail-meta").textContent = [
      "Created " + formatTime(issue.created_timestamp),
      "Last seen " + formatTime(issue.last_seen_timestamp),
      String(state.issues.find((item) => item.issue_id === issue.issue_id)?.trace_count ?? issue.trace_count ?? 0) + " linked traces",
      issue.source_run_id ? "Source run " + issue.source_run_id : "",
    ].filter(Boolean).join(" · ");
    $("#issue-detail-panel").hidden = false;
    $("#issue-create-panel").hidden = true;
    clearError();
  }

  async function createIssue() {
    const name = $("#issue-create-name").value.trim();
    const description = $("#issue-create-description").value;
    if (!name || !description.trim()) throw new Error("Enter an issue name and description.");
    const severity = $("#issue-create-severity").value;
    const request = {
      experiment_id: state.selectedExperimentId,
      name,
      description,
      categories: issueCategories($("#issue-create-categories").value),
      ...(severity ? { severity } : {}),
    };
    const response = await api("/api/3.0/mlflow/issues", { method: "POST", body: JSON.stringify(request) });
    $("#issue-create-name").value = "";
    $("#issue-create-description").value = "";
    $("#issue-create-severity").value = "";
    $("#issue-create-categories").value = "";
    $("#issue-create-panel").hidden = true;
    $("#issue-filter-name").value = "";
    $("#issue-filter-status").value = "";
    $("#issue-filter-severity").value = "";
    $("#issue-filter-categories").value = "";
    await loadIssues();
    await showIssue(response.issue.issue_id);
  }

  async function saveIssue() {
    if (!state.selectedIssue) return;
    let metadata;
    try { metadata = JSON.parse($("#issue-detail-metadata").value || "{}"); }
    catch { throw new Error("Issue metadata must be valid JSON."); }
    if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new Error("Issue metadata must be a JSON object with string values.");
    }
    const previousMetadata = state.selectedIssue.metadata || {};
    const deleteMetadataKeys = Object.keys(previousMetadata).filter((key) => !Object.hasOwn(metadata, key));
    const severity = $("#issue-detail-severity").value;
    const request = {
      issue_id: state.selectedIssueId,
      name: $("#issue-detail-name").value,
      description: $("#issue-detail-description").value,
      status: $("#issue-detail-status").value,
      categories: issueCategories($("#issue-detail-categories").value),
      metadata,
      delete_metadata_keys: deleteMetadataKeys,
      ...(severity ? { severity } : {}),
      ...($("#issue-detail-actor").value.trim() ? { last_updated_by: $("#issue-detail-actor").value.trim() } : {}),
    };
    await api("/api/3.0/mlflow/issues/" + encodeURIComponent(state.selectedIssueId), { method: "PATCH", body: JSON.stringify(request) });
    await loadIssues();
    await showIssue(state.selectedIssueId);
  }

  async function showTrace(traceId) {
    try {
      const response = await api("/api/3.0/mlflow/traces/get?" + query({ trace_id: traceId }));
      const trace = response.trace;
      const info = trace.trace_info;
      state.selectedTraceId = traceId;
      state.selectedTrace = trace;
      $("#trace-detail-title").textContent = info.trace_metadata?.["mlflow.traceName"] || "Trace details";
      $("#trace-detail-id").textContent = traceId + " · " + info.state + " · " + formatTraceDuration(info.execution_duration);
      $("#trace-request").textContent = info.request_preview || info.request || "No request preview";
      $("#trace-response").textContent = info.response_preview || info.response || "No response preview";
      const metadata = $("#trace-metadata");
      metadata.replaceChildren();
      const entries = [
        ["Started", formatTime(info.request_time)],
        ["State", info.state],
        ...Object.entries(info.trace_metadata || {}),
        ...Object.entries(info.tags || {}).map(([key, value]) => ["tag." + key, value]),
      ];
      entries.forEach(([key, value]) => metadata.append(text("span", key, "kv-key"), text("span", String(value), "kv-value")));
      const assessments = info.assessments || [];
      const assessmentsList = $("#trace-assessments");
      assessmentsList.replaceChildren();
      $("#trace-assessments-empty").hidden = assessments.length !== 0;
      assessments.forEach((assessment) => {
        const card = document.createElement("article");
        card.className = "assessment-card";
        const header = document.createElement("div");
        header.className = "assessment-header";
        header.append(
          text("strong", assessment.assessment_name || "Assessment"),
          text("span", assessment.valid === false ? "Superseded" : "Current", assessment.valid === false ? "status running" : "status"),
          text("span", (assessment.source?.source_type || "Source") + (assessment.source?.source_id ? " · " + assessment.source.source_id : ""), "assessment-meta"),
          text("span", formatTime(assessment.create_time), "assessment-meta"),
        );
        const details = {};
        if (assessment.feedback !== undefined) details.feedback = assessment.feedback;
        if (assessment.expectation !== undefined) details.expectation = assessment.expectation;
        if (assessment.issue !== undefined) details.issue = assessment.issue;
        if (assessment.rationale !== undefined) details.rationale = assessment.rationale;
        if (assessment.metadata !== undefined) details.metadata = assessment.metadata;
        if (assessment.span_id !== undefined) details.span_id = assessment.span_id;
        card.append(header, text("pre", JSON.stringify(details, null, 2), "trace-preview"));
        assessmentsList.append(card);
      });
      const spansBody = $("#trace-spans-body");
      spansBody.replaceChildren();
      const spans = trace.spans || [];
      $("#trace-spans-empty").hidden = spans.length !== 0;
      const spansById = new Map(spans.map((span) => [span.spanId, span]));
      const startValues = spans.map((span) => BigInt(span.startTimeUnixNano));
      const endValues = spans.map((span) => BigInt(span.endTimeUnixNano));
      const traceStart = startValues.length ? startValues.reduce((left, right) => left < right ? left : right) : 0n;
      const traceEnd = endValues.length ? endValues.reduce((left, right) => left > right ? left : right) : 1n;
      const totalNanos = traceEnd > traceStart ? traceEnd - traceStart : 1n;
      const percentOf = (value) => Number(value * 10000n / totalNanos) / 100;
      const spanDepth = (span) => {
        let depth = 0;
        let current = span;
        const visited = new Set([span.spanId]);
        while (current.parentSpanId && spansById.has(current.parentSpanId) && depth < 20) {
          if (visited.has(current.parentSpanId)) break;
          visited.add(current.parentSpanId);
          current = spansById.get(current.parentSpanId);
          depth += 1;
        }
        return depth;
      };
      spans.forEach((span) => {
        const row = document.createElement("tr");
        row.dataset.spanId = span.spanId;
        const spanType = spanAttribute(span, "mlflow.spanType") || spanAttribute(span, "openinference.span.kind") || "—";
        const attributes = Object.fromEntries((span.attributes || []).map((attribute) => [attribute.key, spanAttribute(span, attribute.key)]));
        const spanStart = BigInt(span.startTimeUnixNano);
        const spanEnd = BigInt(span.endTimeUnixNano);
        const duration = (spanEnd - spanStart) / 1_000_000n;
        const status = span.status?.code === 2 ? "ERROR" : "OK";
        const name = text("td", span.name || "Unnamed span", "run-name trace-name-cell");
        name.style.paddingLeft = Math.min(spanDepth(span) * 16, 48) + "px";
        const timeline = document.createElement("td");
        const track = document.createElement("div");
        track.className = "trace-timeline";
        const bar = document.createElement("span");
        bar.className = "trace-bar" + (status === "ERROR" ? " error" : "");
        bar.style.left = Math.min(percentOf(spanStart - traceStart), 100) + "%";
        bar.style.width = Math.max(0.5, Math.min(percentOf(spanEnd - spanStart), 100)) + "%";
        track.append(bar);
        timeline.append(track);
        const linksCell = document.createElement("td");
        const linkList = document.createElement("div");
        linkList.className = "trace-link-list";
        const links = span.links || [];
        if (links.length === 0) linksCell.textContent = "—";
        links.forEach((link) => {
          const linkContext = link.context || {};
          const rawTraceId = String(link.traceId || link.trace_id || linkContext.traceId || linkContext.trace_id || "");
          const linkedTraceId = rawTraceId.toLowerCase().startsWith("tr-") ? rawTraceId : "tr-" + rawTraceId;
          const linkedSpanId = String(link.spanId || link.span_id || linkContext.spanId || linkContext.span_id || "");
          const linkAttributes = Array.isArray(link.attributes)
            ? Object.fromEntries(link.attributes.map((attribute) => [
              attribute.key,
              attribute.value ? Object.values(attribute.value)[0] : undefined,
            ]))
            : link.attributes && typeof link.attributes === "object" ? link.attributes : {};
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button small trace-link";
          const relationship = linkAttributes.relationship;
          button.textContent = (typeof relationship === "string" ? relationship + " · " : "") + linkedTraceId.slice(0, 12) + "…";
          button.title = linkedTraceId + " · " + linkedSpanId
            + (Object.keys(linkAttributes).length === 0 ? "" : "\n" + JSON.stringify(linkAttributes));
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            if (linkedTraceId.toLowerCase() === String(info.trace_id).toLowerCase()) {
              const targetRow = Array.from(spansBody.rows).find((candidate) => candidate.dataset.spanId === linkedSpanId);
              if (targetRow) {
                targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
                targetRow.classList.add("linked-highlight");
                window.setTimeout(() => targetRow.classList.remove("linked-highlight"), 1800);
              }
              return;
            }
            void showTrace(linkedTraceId);
          });
          linkList.append(button);
        });
        if (links.length > 0) linksCell.append(linkList);
        row.append(
          name,
          text("td", spanType),
          text("td", status, status === "ERROR" ? "status failed" : "status"),
          text("td", Number(duration) + " ms"),
          timeline,
          text("td", JSON.stringify(attributes), "mono"),
          linksCell,
        );
        spansBody.append(row);
      });
      renderTraceViewSelector();
      renderTraceCustomView();
      $("#trace-detail").hidden = false;
      clearError();
    } catch (error) { showError(error); }
  }

  async function showRun(runId) {
    try {
      state.selectedRunId = runId;
      clearRunImageObjectUrls();
      const response = await api("/api/2.0/mlflow/runs/get?" + query({ run_id: runId }));
      if (state.selectedRunId !== runId) return;
      const run = response.run;
      $("#detail-title").textContent = run.info.run_name || "Run details";
      $("#detail-id").textContent = run.info.run_id;
      const content = $("#detail-content");
      content.replaceChildren();
      addSection(content, "Metrics", run.data.metrics.map((item) => [item.key, String(item.value)]));
      addSection(content, "Parameters", run.data.params.map((item) => [item.key, item.value]));
      addSection(content, "Tags", run.data.tags.map((item) => [item.key, item.value]));
      await renderMetricCharts(runId, run.data.metrics, content);
      if (state.selectedRunId !== runId) return;
      await renderRunImages(run, content);
      if (run.inputs) {
        addSection(content, "Dataset inputs", run.inputs.dataset_inputs.map((item) => [
          item.dataset.name + " · " + item.dataset.digest,
          item.dataset.source_type + ": " + item.dataset.source,
        ]));
        addSection(content, "Model inputs", run.inputs.model_inputs.map((item) => ["Model", item.model_id]));
      }
      if (run.outputs) addSection(content, "Model outputs", run.outputs.model_outputs.map((item) => [item.model_id, "Step " + item.step]));
      $("#run-detail").hidden = false;
    } catch (error) { showError(error); }
  }

  async function renderRunImages(run, parent) {
    if (!run.data.tags.some((tag) => tag.key === "mlflow.loggedImages" && tag.value.toLowerCase() === "true")) return;
    const section = document.createElement("section");
    section.className = "run-image-section";
    section.append(text("h3", "Images"));
    const grid = document.createElement("div");
    grid.className = "run-image-grid";
    grid.append(text("div", "Loading logged images…", "notice"));
    section.append(grid);
    parent.append(section);

    try {
      const files = [];
      const seenPageTokens = new Set();
      let pageToken;
      do {
        const response = await api("/api/2.0/mlflow/artifacts/list?" + query({
          run_id: run.info.run_id,
          path: "images",
          page_token: pageToken,
        }));
        files.push(...(response.files || []));
        pageToken = response.next_page_token;
        if (pageToken) {
          if (seenPageTokens.has(pageToken)) throw new Error("Image artifact listing returned a repeated page token.");
          seenPageTokens.add(pageToken);
        }
      } while (pageToken);
      if (state.selectedRunId !== run.info.run_id) return;

      const histories = new Map();
      for (const file of files) {
        if (file.is_dir || typeof file.path !== "string") continue;
        const match = /^images\/(.+)\+step\+(-?\d+)\+timestamp\+(-?\d+)\+[0-9a-f-]+\.png$/i.exec(file.path);
        if (!match) continue;
        const step = Number(match[2]);
        const timestamp = Number(match[3]);
        if (!Number.isSafeInteger(step) || !Number.isSafeInteger(timestamp)) continue;
        const key = match[1];
        let steps = histories.get(key);
        if (!steps) {
          steps = new Map();
          histories.set(key, steps);
        }
        const previous = steps.get(step);
        if (!previous || timestamp >= previous.timestamp) steps.set(step, { path: file.path, step, timestamp });
      }

      grid.replaceChildren();
      if (histories.size === 0) {
        grid.append(text("div", "No step-based image history is available.", "notice"));
        return;
      }
      for (const [key, stepsByValue] of histories) {
        const steps = [...stepsByValue.values()].sort((left, right) => left.step - right.step);
        const card = document.createElement("article");
        card.className = "run-image-card";
        card.append(text("div", key.replaceAll("~", "/"), "metric-chart-title"));
        const controls = document.createElement("label");
        controls.className = "run-image-controls";
        controls.append(text("span", "Step"));
        const select = document.createElement("select");
        select.className = "field";
        steps.forEach((item) => {
          const option = document.createElement("option");
          option.value = String(item.step);
          option.textContent = String(item.step);
          select.append(option);
        });
        controls.append(select);
        const image = document.createElement("img");
        image.className = "run-image-preview";
        image.alt = key.replaceAll("~", "/");
        image.loading = "lazy";
        image.style.display = "none";
        const status = text("div", "Loading image…", "notice");
        card.append(controls, image, status);
        grid.append(card);

        const loadStep = async () => {
          const selected = steps.find((item) => item.step === Number(select.value));
          if (!selected) return;
          const oldUrl = image.dataset.objectUrl;
          if (oldUrl) {
            URL.revokeObjectURL(oldUrl);
            runImageObjectUrls.delete(oldUrl);
            delete image.dataset.objectUrl;
          }
          status.textContent = "Loading image…";
          image.style.display = "none";
          const previewPath = selected.path.replace(/\.png$/i, "+compressed.webp");
          let response = await authorizedFetch("/get-artifact?" + query({ run_id: run.info.run_id, path: previewPath }));
          let contentType = "image/webp";
          if (!response.ok) {
            response = await authorizedFetch("/get-artifact?" + query({ run_id: run.info.run_id, path: selected.path }));
            contentType = "image/png";
          }
          if (!response.ok) throw new Error("The logged image could not be loaded.");
          const responseLength = Number(response.headers.get("content-length"));
          if (Number.isFinite(responseLength) && responseLength > 10 * 1024 * 1024) {
            throw new Error("This image is too large for an inline preview.");
          }
          const imageBytes = await response.arrayBuffer();
          if (imageBytes.byteLength > 10 * 1024 * 1024) throw new Error("This image is too large for an inline preview.");
          const objectUrl = URL.createObjectURL(new Blob([imageBytes], { type: contentType }));
          if (!image.isConnected || state.selectedRunId !== run.info.run_id || Number(select.value) !== selected.step) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          runImageObjectUrls.add(objectUrl);
          image.dataset.objectUrl = objectUrl;
          image.src = objectUrl;
          image.style.display = "block";
          status.textContent = new Date(selected.timestamp).toLocaleString();
        };
        select.value = String(steps[steps.length - 1].step);
        select.addEventListener("change", () => loadStep().catch((error) => { status.textContent = error.message; }));
        await loadStep().catch((error) => { status.textContent = error.message; });
      }
    } catch (error) {
      grid.replaceChildren(text("div", error instanceof Error ? error.message : String(error), "notice"));
    }
  }

  async function renderMetricCharts(runId, summaryMetrics, parent) {
    const metricKeys = [...new Set((summaryMetrics || []).map((metric) => metric.key).filter((key) => typeof key === "string" && key.length > 0))];
    if (metricKeys.length === 0) return;
    const grid = document.createElement("section");
    grid.className = "metric-chart-grid";
    const histories = await Promise.all(metricKeys.map(async (metricKey) => {
      try {
        const parameters = new URLSearchParams({ run_ids: runId, metric_key: metricKey, max_results: "320" });
        const response = await api("/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval?" + parameters.toString());
        return { metricKey, metrics: response.metrics || [] };
      } catch (error) {
        return { metricKey, error };
      }
    }));

    histories.forEach(({ metricKey, metrics, error }) => {
      const card = document.createElement("article");
      card.className = "metric-chart";
      const header = document.createElement("div");
      header.className = "metric-chart-header";
      header.append(text("div", metricKey, "metric-chart-title"));
      if (error !== undefined) {
        header.append(text("div", "History unavailable", "metric-chart-meta"));
        card.append(header, text("div", error instanceof Error ? error.message : String(error), "notice"));
        grid.append(card);
        return;
      }

      const points = (metrics || []).filter((metric) => Number.isFinite(metric.value) && Number.isFinite(metric.step));
      if (points.length === 0) {
        header.append(text("div", "No history", "metric-chart-meta"));
        card.append(header, text("div", "No logged values are available for this metric.", "notice"));
        grid.append(card);
        return;
      }

      const values = points.map((point) => point.value);
      const minimum = Math.min(...values);
      const maximum = Math.max(...values);
      const low = minimum === maximum ? minimum - Math.max(Math.abs(minimum) * 0.05, 1) : minimum;
      const high = minimum === maximum ? maximum + Math.max(Math.abs(maximum) * 0.05, 1) : maximum;
      const firstStep = points[0].step;
      const lastStep = points[points.length - 1].step;
      header.append(text("div", points.length + " points · " + Number(values[values.length - 1].toPrecision(4)), "metric-chart-meta"));

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 720 188");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", metricKey + " over training steps");
      const left = 58;
      const right = 12;
      const top = 12;
      const bottom = 34;
      const width = 720 - left - right;
      const height = 188 - top - bottom;
      const xOf = (step, index) => lastStep === firstStep
        ? left + (points.length === 1 ? width / 2 : index * width / (points.length - 1))
        : left + (step - firstStep) * width / (lastStep - firstStep);
      const yOf = (value) => top + (high - value) * height / (high - low);
      const axis = document.createElementNS("http://www.w3.org/2000/svg", "line");
      axis.setAttribute("x1", String(left));
      axis.setAttribute("x2", String(720 - right));
      axis.setAttribute("y1", String(188 - bottom));
      axis.setAttribute("y2", String(188 - bottom));
      axis.setAttribute("class", "metric-chart-axis");
      svg.append(axis);

      const minLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      minLabel.setAttribute("x", String(left - 8));
      minLabel.setAttribute("y", String(188 - bottom));
      minLabel.setAttribute("text-anchor", "end");
      minLabel.setAttribute("dominant-baseline", "middle");
      minLabel.setAttribute("class", "metric-chart-label");
      minLabel.textContent = Number(minimum.toPrecision(4)).toString();
      svg.append(minLabel);
      const maxLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      maxLabel.setAttribute("x", String(left - 8));
      maxLabel.setAttribute("y", String(top));
      maxLabel.setAttribute("text-anchor", "end");
      maxLabel.setAttribute("dominant-baseline", "hanging");
      maxLabel.setAttribute("class", "metric-chart-label");
      maxLabel.textContent = Number(maximum.toPrecision(4)).toString();
      svg.append(maxLabel);

      const stepLabel = (step) => Number(step.toPrecision(4)).toString();
      const firstLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      firstLabel.setAttribute("x", String(left));
      firstLabel.setAttribute("y", "178");
      firstLabel.setAttribute("text-anchor", "start");
      firstLabel.setAttribute("class", "metric-chart-label");
      firstLabel.textContent = "step " + stepLabel(firstStep);
      svg.append(firstLabel);
      const lastLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      lastLabel.setAttribute("x", String(720 - right));
      lastLabel.setAttribute("y", "178");
      lastLabel.setAttribute("text-anchor", "end");
      lastLabel.setAttribute("class", "metric-chart-label");
      lastLabel.textContent = "step " + stepLabel(lastStep);
      svg.append(lastLabel);

      if (points.length > 1) {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
        line.setAttribute("points", points.map((point, index) => String(xOf(point.step, index)) + "," + String(yOf(point.value))).join(" "));
        line.setAttribute("class", "metric-chart-line");
        svg.append(line);
      } else {
        const point = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        point.setAttribute("cx", String(xOf(points[0].step, 0)));
        point.setAttribute("cy", String(yOf(points[0].value)));
        point.setAttribute("r", "3.5");
        point.setAttribute("class", "metric-chart-point");
        svg.append(point);
      }

      card.append(header, svg);
      grid.append(card);
    });
    parent.append(grid);
  }

  function addSection(parent, title, entries) {
    const section = document.createElement("section");
    section.className = "detail-section";
    section.append(text("h3", title));
    const list = document.createElement("div");
    list.className = "kv";
    if (!entries.length) entries = [["—", "No entries"]];
    entries.forEach(([key, value]) => list.append(text("span", key, "kv-key"), text("span", value, "kv-value")));
    section.append(list);
    parent.append(section);
  }

  async function loadModels() {
    const response = await api("/api/2.0/mlflow/registered-models/search?max_results=100");
    const list = $("#model-list");
    list.replaceChildren();
    const models = response.registered_models || [];
    if (!models.length) list.append(text("div", "Register a model to view its versions and aliases.", "empty"));
    models.forEach((model) => {
      const card = document.createElement("article");
      card.className = "model-card";
      const info = document.createElement("div");
      info.append(text("div", model.name, "model-name"), text("div", model.description || "Registered model", "model-description"));
      const versions = model.latest_versions || [];
      const meta = versions.map((version) => "v" + version.version + " · " + version.current_stage).join("  /  ") || "No versions yet";
      card.append(info, text("div", meta, "model-meta"));
      list.append(card);
    });
  }

  async function loadGateway() {
    const [endpointResponse, modelResponse, secretResponse, guardrails] = await Promise.all([
      api("/api/3.0/mlflow/gateway/endpoints/list"),
      api("/api/3.0/mlflow/gateway/model-definitions/list"),
      api("/api/3.0/mlflow/gateway/secrets/list"),
      listAllGatewayGuardrails(),
    ]);
    state.gatewayEndpoints = endpointResponse.endpoints || [];
    state.gatewayModelDefinitions = modelResponse.model_definitions || [];
    state.gatewaySecrets = secretResponse.secrets || [];
    state.gatewayGuardrails = guardrails;
    const endpointConfigs = await Promise.all(state.gatewayEndpoints.map(async (endpoint) => {
      const response = await api("/api/3.0/mlflow/gateway/guardrails/list-for-endpoint?" + query({ endpoint_id: endpoint.endpoint_id }));
      return response.configs || [];
    }));
    state.gatewayGuardrailConfigs = endpointConfigs.flat();
    $("#gateway-endpoint-count").textContent = String(state.gatewayEndpoints.length);
    $("#gateway-model-count").textContent = String(state.gatewayModelDefinitions.length);
    $("#gateway-secret-count").textContent = String(state.gatewaySecrets.length);
    $("#gateway-guardrail-count").textContent = String(state.gatewayGuardrails.length);
    renderGatewayGuardrailEndpointOptions();
    renderGatewayGuardrails();
    const rows = $("#gateway-endpoints-body");
    rows.replaceChildren();
    $("#gateway-endpoints-empty").hidden = state.gatewayEndpoints.length !== 0;
    state.gatewayEndpoints.forEach((endpoint) => {
      const row = document.createElement("tr");
      const modelText = endpoint.model_mappings.map((mapping) => {
        const definition = mapping.model_definition;
        return definition.provider + "/" + definition.model_name;
      }).join(" · ");
      row.append(text("td", endpoint.name, "run-name"));
      row.append(text("td", modelText || "No models"));
      row.append(text("td", endpoint.routing_strategy));
      row.append(text("td", endpoint.usage_tracking ? "Enabled" : "Disabled"));
      const actionCell = document.createElement("td");
      const remove = text("button", "Delete", "button small");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        if (!confirm("Delete Gateway endpoint '" + endpoint.name + "'?")) return;
        try {
          await api("/api/3.0/mlflow/gateway/endpoints/delete?" + query({ endpoint_id: endpoint.endpoint_id }), { method: "DELETE" });
          await loadGateway();
        } catch (error) { showError(error); }
      });
      actionCell.append(remove);
      row.append(actionCell);
      rows.append(row);
    });
    const secrets = $("#gateway-secrets-list");
    secrets.replaceChildren();
    if (state.gatewaySecrets.length === 0) secrets.append(text("div", "Create an endpoint to add its first provider connection.", "empty"));
    state.gatewaySecrets.forEach((secret) => {
      const card = document.createElement("article");
      card.className = "model-card";
      const info = document.createElement("div");
      info.append(text("div", secret.secret_name, "model-name"));
      info.append(text("div", (secret.provider || "Custom provider") + " · " + JSON.stringify(secret.masked_values), "model-description"));
      card.append(info, text("div", "Encrypted", "model-meta"));
      secrets.append(card);
    });
  }

  async function listAllGatewayGuardrails() {
    const guardrails = [];
    let pageToken;
    do {
      const response = await api("/api/3.0/mlflow/gateway/guardrails/list?" + query({
        max_results: 1000,
        ...(pageToken === undefined ? {} : { page_token: pageToken }),
      }));
      guardrails.push(...(response.guardrails || []));
      pageToken = response.next_page_token || undefined;
    } while (pageToken !== undefined);
    return guardrails;
  }

  function populateGatewayEndpointSelect(selector, selectedId, excludedId) {
    const select = $(selector);
    const endpoints = state.gatewayEndpoints.filter((endpoint) => endpoint.endpoint_id !== excludedId);
    select.replaceChildren();
    if (!endpoints.length) {
      const option = text("option", "Create another endpoint first");
      option.value = "";
      option.disabled = true;
      select.append(option);
      select.disabled = true;
      return;
    }
    select.disabled = false;
    endpoints.forEach((endpoint) => {
      const option = text("option", endpoint.name);
      option.value = endpoint.endpoint_id;
      select.append(option);
    });
    select.value = endpoints.some((endpoint) => endpoint.endpoint_id === selectedId)
      ? selectedId
      : endpoints[0].endpoint_id;
  }

  function renderGatewayGuardrailEndpointOptions() {
    const target = $("#gateway-guardrail-endpoint");
    const previousTarget = target.value;
    populateGatewayEndpointSelect("#gateway-guardrail-endpoint", previousTarget);
    const targetId = target.value;
    populateGatewayEndpointSelect("#gateway-guardrail-judge-endpoint", $("#gateway-guardrail-judge-endpoint").value, targetId);
    populateGatewayEndpointSelect("#gateway-guardrail-action-endpoint", $("#gateway-guardrail-action-endpoint").value, targetId);
    $("#save-gateway-guardrail").disabled = state.gatewayEndpoints.length < 2;
    $("#gateway-guardrail-action-endpoint-field").hidden = $("#gateway-guardrail-action").value !== "SANITIZATION";
  }

  function renderGatewayGuardrails() {
    const endpointById = new Map(state.gatewayEndpoints.map((endpoint) => [endpoint.endpoint_id, endpoint]));
    const catalogRows = $("#gateway-guardrail-catalog-body");
    catalogRows.replaceChildren();
    $("#gateway-guardrail-catalog-empty").hidden = state.gatewayGuardrails.length !== 0;
    state.gatewayGuardrails.forEach((guardrail) => {
      const configs = state.gatewayGuardrailConfigs.filter((item) => item.guardrail_id === guardrail.guardrail_id);
      const endpointNames = [...new Set(configs.map((item) => endpointById.get(item.endpoint_id)?.name ?? item.endpoint_id))];
      const row = document.createElement("tr");
      row.append(text("td", guardrail.name, "run-name"));
      row.append(text("td", guardrail.stage));
      row.append(text("td", guardrail.action));
      row.append(text("td", gatewayGuardrailJudgeModel(guardrail)));
      row.append(text("td", String(guardrail.scorer.scorer_version)));
      row.append(text("td", endpointNames.length ? endpointNames.join(" · ") : "Not attached"));
      const actionCell = document.createElement("td");
      const remove = text("button", "Delete", "button small");
      remove.type = "button";
      remove.disabled = endpointNames.length > 0;
      remove.title = remove.disabled ? "Remove this guardrail from every endpoint before deleting it." : "Delete guardrail";
      remove.addEventListener("click", async () => {
        if (remove.disabled || !confirm("Delete guardrail '" + guardrail.name + "'?")) return;
        try {
          await api("/api/3.0/mlflow/gateway/guardrails/delete?" + query({ guardrail_id: guardrail.guardrail_id }), { method: "DELETE" });
          await loadGateway();
          clearError();
        } catch (error) { showError(error); }
      });
      actionCell.append(remove);
      row.append(actionCell);
      catalogRows.append(row);
    });
    const rows = $("#gateway-guardrails-body");
    rows.replaceChildren();
    $("#gateway-guardrails-empty").hidden = state.gatewayGuardrailConfigs.length !== 0;
    const configs = [...state.gatewayGuardrailConfigs].sort((left, right) => {
      const leftName = endpointById.get(left.endpoint_id)?.name ?? left.endpoint_id;
      const rightName = endpointById.get(right.endpoint_id)?.name ?? right.endpoint_id;
      return leftName.localeCompare(rightName) || left.execution_order - right.execution_order;
    });
    configs.forEach((config) => {
      const guardrail = config.guardrail;
      if (!guardrail) return;
      const row = document.createElement("tr");
      row.append(text("td", endpointById.get(config.endpoint_id)?.name ?? config.endpoint_id, "run-name"));
      row.append(text("td", String(config.execution_order)));
      row.append(text("td", guardrail.name));
      row.append(text("td", guardrail.stage));
      row.append(text("td", guardrail.action));
      row.append(text("td", gatewayGuardrailJudgeModel(guardrail)));
      row.append(text("td", String(guardrail.scorer.scorer_version)));
      const actionCell = document.createElement("td");
      const endpointConfigs = state.gatewayGuardrailConfigs
        .filter((item) => item.endpoint_id === config.endpoint_id)
        .sort((left, right) => left.execution_order - right.execution_order);
      const position = endpointConfigs.findIndex((item) => item.guardrail_id === config.guardrail_id);
      const moveUp = text("button", "↑", "button small");
      moveUp.type = "button";
      moveUp.setAttribute("aria-label", "Move guardrail up");
      moveUp.disabled = position <= 0;
      moveUp.addEventListener("click", () => moveGatewayGuardrail(config.endpoint_id, config.guardrail_id, -1).catch(showError));
      const moveDown = text("button", "↓", "button small");
      moveDown.type = "button";
      moveDown.setAttribute("aria-label", "Move guardrail down");
      moveDown.disabled = position < 0 || position >= endpointConfigs.length - 1;
      moveDown.addEventListener("click", () => moveGatewayGuardrail(config.endpoint_id, config.guardrail_id, 1).catch(showError));
      const remove = text("button", "Remove", "button small");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        try {
          await api("/api/3.0/mlflow/gateway/guardrails/remove-from-endpoint?" + query({
            endpoint_id: config.endpoint_id,
            guardrail_id: config.guardrail_id,
          }), { method: "DELETE" });
          await loadGateway();
          clearError();
        } catch (error) { showError(error); }
      });
      actionCell.append(moveUp, moveDown, remove);
      row.append(actionCell);
      rows.append(row);
    });
  }

  function gatewayGuardrailJudgeModel(guardrail) {
    try {
      const serialized = JSON.parse(guardrail.scorer.serialized_scorer);
      return serialized.instructions_judge_pydantic_data?.model || "Instruction judge";
    } catch { return "Instruction judge"; }
  }

  async function moveGatewayGuardrail(endpointId, guardrailId, direction) {
    const ordered = state.gatewayGuardrailConfigs
      .filter((config) => config.endpoint_id === endpointId)
      .sort((left, right) => left.execution_order - right.execution_order);
    const currentIndex = ordered.findIndex((config) => config.guardrail_id === guardrailId);
    const nextIndex = currentIndex + direction;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= ordered.length) return;
    const [moving] = ordered.splice(currentIndex, 1);
    ordered.splice(nextIndex, 0, moving);
    for (const [executionOrder, config] of ordered.entries()) {
      await api("/api/3.0/mlflow/gateway/guardrails/update-config", {
        method: "PATCH",
        body: JSON.stringify({ endpoint_id: endpointId, guardrail_id: config.guardrail_id, execution_order: executionOrder }),
      });
    }
    await loadGateway();
    clearError();
  }

  async function createGatewayGuardrailFromForm() {
    const button = $("#save-gateway-guardrail");
    const targetId = $("#gateway-guardrail-endpoint").value;
    const judgeId = $("#gateway-guardrail-judge-endpoint").value;
    const judgeEndpoint = state.gatewayEndpoints.find((endpoint) => endpoint.endpoint_id === judgeId);
    const name = $("#gateway-guardrail-name").value.trim();
    const instructions = $("#gateway-guardrail-instructions").value.trim();
    const stage = $("#gateway-guardrail-stage").value;
    const action = $("#gateway-guardrail-action").value;
    const actionEndpointId = $("#gateway-guardrail-action-endpoint").value;
    if (!targetId || !judgeEndpoint || !name || !instructions) {
      throw new Error("Choose endpoints and enter a name and instructions for the guardrail.");
    }
    if (!/\{\{\s*(inputs|outputs)\s*\}\}/.test(instructions)) {
      throw new Error("Guardrail instructions need a {{ inputs }} or {{ outputs }} content variable.");
    }
    if (stage === "BEFORE" && !/\{\{\s*inputs\s*\}\}/.test(instructions)) {
      throw new Error("Before-model guardrails need the {{ inputs }} variable.");
    }
    if (action === "SANITIZATION" && !actionEndpointId) {
      throw new Error("Choose an endpoint to sanitize flagged content.");
    }
    button.disabled = true;
    let scorer;
    let guardrail;
    let attached = false;
    try {
      const scorerName = "gateway-guardrail-" + name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 220) + "-" + Date.now();
      const serializedScorer = {
        name: scorerName,
        instructions_judge_pydantic_data: {
          instructions,
          model: "gateway:/" + judgeEndpoint.name,
          feedback_value_type: { type: "string" },
        },
      };
      scorer = await api("/api/3.0/mlflow/scorers/register", {
        method: "POST",
        body: JSON.stringify({
          experiment_id: state.selectedExperimentId || "0",
          name: scorerName,
          serialized_scorer: JSON.stringify(serializedScorer),
        }),
      });
      const created = await api("/api/3.0/mlflow/gateway/guardrails/create", {
        method: "POST",
        body: JSON.stringify({
          name,
          scorer_id: scorer.scorer_id,
          scorer_version: scorer.version,
          stage,
          action,
          ...(action === "SANITIZATION" ? { action_endpoint_id: actionEndpointId } : {}),
        }),
      });
      guardrail = created.guardrail;
      const existing = state.gatewayGuardrailConfigs.filter((config) => config.endpoint_id === targetId);
      const executionOrder = existing.length === 0
        ? 0
        : Math.max(...existing.map((config) => config.execution_order)) + 1;
      await api("/api/3.0/mlflow/gateway/guardrails/add-to-endpoint", {
        method: "POST",
        body: JSON.stringify({ endpoint_id: targetId, guardrail_id: guardrail.guardrail_id, execution_order: executionOrder }),
      });
      attached = true;
      $("#gateway-guardrail-name").value = "";
      clearError();
    } catch (error) {
      if (guardrail && attached) {
        await api("/api/3.0/mlflow/gateway/guardrails/remove-from-endpoint?" + query({
          endpoint_id: targetId,
          guardrail_id: guardrail.guardrail_id,
        }), { method: "DELETE" }).catch(() => undefined);
      }
      if (guardrail) {
        await api("/api/3.0/mlflow/gateway/guardrails/delete?" + query({ guardrail_id: guardrail.guardrail_id }), { method: "DELETE" }).catch(() => undefined);
      }
      if (scorer) {
        await api("/api/3.0/mlflow/scorers/delete?" + query({
          experiment_id: scorer.experiment_id,
          name: scorer.name,
          version: scorer.version,
        }), { method: "DELETE" }).catch(() => undefined);
      }
      throw error;
    } finally {
      button.disabled = state.gatewayEndpoints.length < 2;
    }
    await loadGateway();
  }

  function updateGatewayProviderFields() {
    const provider = $("#gateway-provider").value;
    const apiBase = $("#gateway-api-base");
    const modelName = $("#gateway-model-name");
    const apiKey = $("#gateway-api-key");
    apiBase.required = provider === "openai-compatible";
    apiBase.placeholder = provider === "gemini"
      ? "https://generativelanguage.googleapis.com/v1beta/openai"
      : provider === "openai"
        ? "https://api.openai.com/v1"
        : provider === "anthropic"
          ? "https://api.anthropic.com/v1"
          : "https://api.example.com/v1";
    modelName.placeholder = provider === "gemini"
      ? "gemini-4-hydrogen"
      : provider === "anthropic"
        ? "claude-sonnet-4-5"
        : provider === "openai-compatible" ? "provider-model" : "gpt-4o-mini";
    apiKey.placeholder = provider === "gemini" ? "Paste a Gemini API key" : "Paste a provider key";
  }

  async function createGatewayEndpointFromForm() {
    const button = $("#save-gateway-endpoint");
    const endpointName = $("#gateway-endpoint-name").value.trim();
    const secretName = $("#gateway-secret-name").value.trim();
    const modelName = $("#gateway-model-name").value.trim();
    const apiKey = $("#gateway-api-key").value;
    const provider = $("#gateway-provider").value;
    const apiBase = $("#gateway-api-base").value.trim();
    if (!endpointName || !secretName || !modelName || !apiKey) throw new Error("Enter an endpoint name, connection name, model, and provider API key.");
    if (provider === "openai-compatible" && !apiBase) throw new Error("OpenAI-compatible providers need an API base URL.");
    button.disabled = true;
    let secretId;
    let modelDefinitionId;
    try {
      const secret = await api("/api/3.0/mlflow/gateway/secrets/create", {
        method: "POST",
        body: JSON.stringify({
          secret_name: secretName,
          provider,
          secret_value: { api_key: apiKey },
          auth_config: apiBase ? { api_base: apiBase } : {},
        }),
      });
      secretId = secret.secret.secret_id;
      const model = await api("/api/3.0/mlflow/gateway/model-definitions/create", {
        method: "POST",
        body: JSON.stringify({ name: secretName + "-model", secret_id: secretId, provider, model_name: modelName }),
      });
      modelDefinitionId = model.model_definition.model_definition_id;
      await api("/api/3.0/mlflow/gateway/endpoints/create", {
        method: "POST",
        body: JSON.stringify({
          name: endpointName,
          model_configs: [{ model_definition_id: modelDefinitionId, linkage_type: "PRIMARY" }],
          usage_tracking: $("#gateway-usage-tracking").checked,
        }),
      });
      $("#gateway-endpoint-name").value = "";
      $("#gateway-secret-name").value = "";
      $("#gateway-model-name").value = "";
      $("#gateway-api-key").value = "";
      $("#gateway-api-base").value = "";
      clearError();
    } catch (error) {
      if (modelDefinitionId) {
        await api("/api/3.0/mlflow/gateway/model-definitions/delete?" + query({ model_definition_id: modelDefinitionId }), { method: "DELETE" }).catch(() => undefined);
      }
      if (secretId) {
        await api("/api/3.0/mlflow/gateway/secrets/delete?" + query({ secret_id: secretId }), { method: "DELETE" }).catch(() => undefined);
      }
      throw error;
    } finally {
      button.disabled = false;
    }
    await loadGateway();
  }

  async function loadPrompts() {
    const response = await api("/api/3.0/mlflow/prompts/search?max_results=100");
    state.prompts = response.prompts || [];
    $("#prompt-count").textContent = String(state.prompts.length);
    const list = $("#prompt-list");
    list.replaceChildren();
    if (!state.prompts.length) list.append(text("div", "Create a prompt to begin building a versioned prompt library.", "empty"));
    state.prompts.forEach((promptInfo) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "model-card prompt-card";
      const info = document.createElement("div");
      info.append(text("div", promptInfo.name, "model-name"), text("div", promptInfo.description || "Prompt template", "model-description"));
      const tags = Object.entries(promptInfo.tags || {}).map(([key, value]) => key + ": " + value).join(" · ");
      const metadata = [promptInfo.latest_version === null ? "" : "v" + promptInfo.latest_version, tags].filter(Boolean).join(" · ");
      card.append(info, text("div", metadata, "model-meta"));
      card.addEventListener("click", () => showPrompt(promptInfo.name).catch(showError));
      list.append(card);
    });
    if (state.selectedPromptName && state.prompts.some((item) => item.name === state.selectedPromptName)) {
      $("#selected-prompt-name").textContent = state.selectedPromptName;
    } else if (state.selectedPromptName || !state.prompts.length) {
      state.selectedPromptName = null;
      $("#selected-prompt-name").textContent = "—";
      $("#selected-prompt-version").textContent = "—";
      $("#prompt-detail").hidden = true;
    } else {
      $("#selected-prompt-name").textContent = "—";
    }
  }

  const datasetFromRest = (dataset) => ({
    ...dataset,
    tags: typeof dataset.tags === "string" ? JSON.parse(dataset.tags || "{}") : (dataset.tags || {}),
    schema: typeof dataset.schema === "string" ? JSON.parse(dataset.schema || "null") : dataset.schema,
    profile: typeof dataset.profile === "string" ? JSON.parse(dataset.profile || "null") : dataset.profile,
  });

  async function loadDatasets() {
    const response = await api("/api/3.0/mlflow/datasets/search", {
      method: "POST",
      body: JSON.stringify({ experiment_ids: [state.selectedExperimentId], max_results: 100 }),
    });
    state.datasets = (response.datasets || []).map(datasetFromRest);
    $("#dataset-count").textContent = String(state.datasets.length);
    const list = $("#dataset-list");
    list.replaceChildren();
    if (!state.datasets.length) list.append(text("div", "Create a dataset to keep evaluation inputs and expectations together.", "empty"));
    state.datasets.forEach((dataset) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "model-card prompt-card";
      const info = document.createElement("div");
      const count = dataset.profile?.num_records ?? 0;
      info.append(text("div", dataset.name, "model-name"), text("div", count + " records · updated " + formatTime(dataset.last_update_time), "model-description"));
      card.append(info, text("div", dataset.digest, "model-meta mono"));
      card.addEventListener("click", () => showDataset(dataset.dataset_id).catch(showError));
      list.append(card);
    });
    if (state.selectedDatasetId && state.datasets.some((dataset) => dataset.dataset_id === state.selectedDatasetId)) {
      await showDataset(state.selectedDatasetId);
    } else {
      state.selectedDatasetId = null;
      state.selectedDataset = null;
      state.datasetRecords = [];
      $("#dataset-detail").hidden = true;
      $("#selected-dataset-name").textContent = "—";
      $("#selected-dataset-record-count").textContent = "—";
    }
  }

  async function showDataset(datasetId) {
    const [datasetResponse, recordsResponse] = await Promise.all([
      api("/api/3.0/mlflow/datasets/" + encodeURIComponent(datasetId)),
      api("/api/3.0/mlflow/datasets/" + encodeURIComponent(datasetId) + "/records?max_results=100"),
    ]);
    if (!state.datasets.some((dataset) => dataset.dataset_id === datasetId)) return;
    const dataset = datasetFromRest(datasetResponse.dataset);
    const records = typeof recordsResponse.records === "string" ? JSON.parse(recordsResponse.records) : recordsResponse.records;
    state.selectedDatasetId = datasetId;
    state.selectedDataset = dataset;
    state.datasetRecords = Array.isArray(records) ? records : [];
    $("#selected-dataset-name").textContent = dataset.name;
    $("#selected-dataset-record-count").textContent = String(dataset.profile?.num_records ?? state.datasetRecords.length);
    $("#dataset-detail-title").textContent = dataset.name;
    $("#dataset-detail-id").textContent = dataset.dataset_id;
    const content = $("#dataset-detail-content");
    content.replaceChildren();
    addSection(content, "Dataset", [
      ["Digest", dataset.digest],
      ["Created", formatTime(dataset.created_time)],
      ["Updated", formatTime(dataset.last_update_time)],
      ["Experiments", (dataset.experiment_ids || []).join(", ") || "—"],
      ["Tags", JSON.stringify(dataset.tags || {})],
      ["Source", [dataset.source_type, dataset.source].filter(Boolean).join(": ") || "—"],
    ]);
    addSection(content, "Schema and profile", [
      ["Schema", JSON.stringify(dataset.schema ?? {})],
      ["Profile", JSON.stringify(dataset.profile ?? {})],
    ]);
    renderDatasetRecords();
    $("#dataset-detail").hidden = false;
    clearError();
  }

  function renderDatasetRecords() {
    const body = $("#dataset-records-body");
    body.replaceChildren();
    $("#dataset-records-empty").hidden = state.datasetRecords.length !== 0;
    state.datasetRecords.forEach((record) => {
      const row = document.createElement("tr");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button small";
      remove.textContent = "Delete";
      remove.addEventListener("click", async () => {
        try {
          await api("/api/3.0/mlflow/datasets/" + encodeURIComponent(state.selectedDatasetId) + "/records", {
            method: "DELETE",
            body: JSON.stringify({ dataset_record_ids: [record.dataset_record_id] }),
          });
          await loadDatasets();
        } catch (error) { showError(error); }
      });
      const actionCell = document.createElement("td");
      actionCell.append(remove);
      row.append(
        text("td", record.dataset_record_id, "mono"),
        text("td", JSON.stringify(record.inputs || {}), "mono"),
        text("td", JSON.stringify(record.expectations || {}), "mono"),
        text("td", JSON.stringify(record.tags || {}), "mono"),
        text("td", JSON.stringify(record.outputs ?? {}), "mono"),
        text("td", formatTime(record.last_update_time)),
        actionCell,
      );
      body.append(row);
    });
  }

  async function createDataset() {
    const name = prompt("Evaluation dataset name");
    if (!name?.trim()) return;
    const response = await api("/api/3.0/mlflow/datasets/create", {
      method: "POST",
      body: JSON.stringify({ name: name.trim(), experiment_ids: [state.selectedExperimentId], tags: "{}" }),
    });
    state.selectedDatasetId = response.dataset.dataset_id;
    await loadDatasets();
  }

  async function saveDatasetRecords() {
    if (!state.selectedDatasetId) throw new Error("Select a dataset first.");
    const records = JSON.parse($("#dataset-records-input").value);
    if (!Array.isArray(records)) throw new Error("Enter a JSON array of records.");
    await api("/api/3.0/mlflow/datasets/" + encodeURIComponent(state.selectedDatasetId) + "/records", {
      method: "POST",
      body: JSON.stringify({ records: JSON.stringify(records) }),
    });
    $("#dataset-records-input").value = "[]";
    await loadDatasets();
  }

  async function deleteSelectedDataset() {
    if (!state.selectedDatasetId || !confirm("Delete dataset '" + state.selectedDataset.name + "' and its records?")) return;
    await api("/api/3.0/mlflow/datasets/" + encodeURIComponent(state.selectedDatasetId), { method: "DELETE" });
    state.selectedDatasetId = null;
    state.selectedDataset = null;
    await loadDatasets();
  }

  async function showPrompt(name) {
    state.selectedPromptName = name;
    $("#selected-prompt-name").textContent = name;
    $("#prompt-detail-title").textContent = name;
    $("#prompt-detail-subtitle").textContent = "Create another version or update an alias.";
    $("#prompt-name").value = name;
    $("#prompt-detail").hidden = false;
    $("#delete-prompt").disabled = false;
    const promptInfo = state.prompts.find((item) => item.name === name);
    if (promptInfo?.latest_version === null) {
      state.promptVersions = [];
      state.selectedPromptVersion = null;
      renderPromptVersions();
      return;
    }
    const response = await api("/api/3.0/mlflow/prompts/versions/search?" + query({ name, max_results: 100 }));
    state.promptVersions = response.prompt_versions || [];
    const latest = state.promptVersions[0];
    if (latest) showPromptVersion(latest.version);
    else renderPromptVersions();
  }

  function renderPromptVersions() {
    const list = $("#prompt-version-list");
    list.replaceChildren();
    if (!state.promptVersions.length) {
      const promptInfo = state.prompts.find((item) => item.name === state.selectedPromptName);
      list.append(text("div", promptInfo?.latest_version === null
        ? "Prompt details are available to users with version access."
        : "This prompt has no versions yet.", "empty"));
    }
    state.promptVersions.forEach((version) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "prompt-version-button" + (version.version === state.selectedPromptVersion?.version ? " selected" : "");
      const message = version.commit_message || version.description || "Prompt version";
      button.append(text("strong", "Version " + version.version), text("span", message + (version.aliases.length ? " · " + version.aliases.join(", ") : ""), "model-meta"));
      button.addEventListener("click", () => showPromptVersion(version.version));
      list.append(button);
    });
  }

  function showPromptVersion(versionNumber) {
    const version = state.promptVersions.find((item) => item.version === versionNumber);
    if (!version) return;
    state.selectedPromptVersion = version;
    $("#selected-prompt-version").textContent = String(version.version);
    $("#prompt-name").value = version.name;
    $("#prompt-template-type").value = Array.isArray(version.template) ? "chat" : "text";
    $("#prompt-template").value = typeof version.template === "string" ? version.template : JSON.stringify(version.template, null, 2);
    $("#prompt-description").value = version.description || "";
    $("#prompt-commit-message").value = "";
    $("#prompt-tags").value = JSON.stringify(version.tags || {}, null, 2);
    $("#prompt-model-config").value = JSON.stringify(version.model_config || {}, null, 2);
    $("#prompt-alias-status").textContent = version.aliases.length ? "Aliases: " + version.aliases.join(", ") : "No aliases on this version";
    $("#prompt-version-preview").textContent = JSON.stringify(version.template, null, 2);
    $("#set-prompt-alias").disabled = false;
    renderPromptVersions();
  }

  function startNewPrompt() {
    state.selectedPromptName = null;
    state.selectedPromptVersion = null;
    state.promptVersions = [];
    $("#selected-prompt-name").textContent = "New prompt";
    $("#selected-prompt-version").textContent = "—";
    $("#prompt-detail-title").textContent = "Create a prompt";
    $("#prompt-detail-subtitle").textContent = "Save the first version of a reusable text or chat prompt.";
    $("#prompt-detail").hidden = false;
    $("#prompt-name").value = "";
    $("#prompt-template-type").value = "text";
    $("#prompt-template").value = "";
    $("#prompt-description").value = "";
    $("#prompt-commit-message").value = "";
    $("#prompt-tags").value = "{}";
    $("#prompt-model-config").value = "{}";
    $("#prompt-alias-status").textContent = "Save the first version to manage aliases.";
    $("#prompt-version-preview").textContent = "Your saved template will appear here.";
    $("#delete-prompt").disabled = true;
    $("#set-prompt-alias").disabled = true;
    renderPromptVersions();
    $("#prompt-name").focus();
  }

  async function savePromptVersion() {
    const name = $("#prompt-name").value.trim();
    if (!name) throw new Error("Enter a prompt name.");
    const rawTemplate = $("#prompt-template").value;
    const template = $("#prompt-template-type").value === "chat" ? JSON.parse(rawTemplate) : rawTemplate;
    const tags = JSON.parse($("#prompt-tags").value || "{}");
    const modelConfig = JSON.parse($("#prompt-model-config").value || "{}");
    const body = {
      name,
      template,
      description: $("#prompt-description").value,
      commit_message: $("#prompt-commit-message").value,
      tags,
      model_config: modelConfig,
    };
    const response = await api("/api/3.0/mlflow/prompts/register", { method: "POST", body: JSON.stringify(body) });
    await loadPrompts();
    await showPrompt(name);
    showPromptVersion(response.prompt_version.version);
  }

  async function loadLoggedModels() {
    const response = await api("/api/2.0/mlflow/logged-models/search", {
      method: "POST",
      body: JSON.stringify({
        experiment_ids: [state.selectedExperimentId],
        max_results: 50,
        order_by: [{ field_name: "creation_timestamp_ms", ascending: false }],
      }),
    });
    state.loggedModels = response.models || [];
    $("#logged-model-count").textContent = String(state.loggedModels.length);
    $("#logged-model-ready-count").textContent = String(state.loggedModels.filter((model) => model.info.status === "LOGGED_MODEL_READY").length);
    $("#logged-model-experiment-id").textContent = state.selectedExperimentId;
    const body = $("#logged-models-body");
    body.replaceChildren();
    $("#logged-models-empty").hidden = state.loggedModels.length !== 0;
    state.loggedModels.forEach((model) => {
      const row = document.createElement("tr");
      row.dataset.id = model.info.model_id;
      const status = model.info.status || "LOGGED_MODEL_PENDING";
      const statusClass = status === "LOGGED_MODEL_READY" ? "status" : status === "LOGGED_MODEL_UPLOAD_FAILED" ? "status failed" : "status running";
      const metrics = (model.data.metrics || []).slice(0, 3).map((metric) => {
        const dataset = metric.dataset_name ? " @ " + metric.dataset_name : "";
        return metric.key + dataset + ": " + Number(metric.value.toPrecision(4));
      }).join(" · ") || "—";
      row.append(
        text("td", model.info.name, "run-name"),
        text("td", model.info.model_type || "—"),
        text("td", status.replace("LOGGED_MODEL_", ""), statusClass),
        text("td", formatTime(model.info.creation_timestamp_ms)),
        text("td", model.info.source_run_id || "—", "mono"),
        text("td", metrics),
      );
      body.append(row);
    });
    if (state.selectedLoggedModelId && !state.loggedModels.some((model) => model.info.model_id === state.selectedLoggedModelId)) {
      state.selectedLoggedModelId = null;
      state.selectedLoggedModel = null;
      $("#logged-model-detail").hidden = true;
    }
  }

  async function showLoggedModel(modelId) {
    const response = await api("/api/2.0/mlflow/logged-models/" + encodeURIComponent(modelId));
    const model = response.model;
    state.selectedLoggedModelId = modelId;
    state.selectedLoggedModel = model;
    state.loggedModelArtifactPath = "";
    $("#logged-model-detail-title").textContent = model.info.name;
    $("#logged-model-detail-id").textContent = modelId;
    const content = $("#logged-model-detail-content");
    content.replaceChildren();
    const metadata = [
      ["Status", model.info.status],
      ["Type", model.info.model_type || "—"],
      ["Experiment", model.info.experiment_id],
      ["Source run", model.info.source_run_id || "—"],
      ["Created", formatTime(model.info.creation_timestamp_ms)],
      ["Updated", formatTime(model.info.last_updated_timestamp_ms)],
      ["Artifact URI", model.info.artifact_uri],
      ["Status detail", model.info.status_message || "—"],
    ];
    addSection(content, "Model", metadata);
    addSection(content, "Parameters", (model.data.params || []).map((item) => [item.key, item.value]));
    addSection(content, "Tags", (model.info.tags || []).map((item) => [item.key, item.value]));
    addSection(content, "Registered versions", (model.info.registrations || []).map((item) => [item.name, "Version " + item.version]));
    addSection(content, "Metrics", (model.data.metrics || []).map((item) => [
      item.key + (item.dataset_name ? " · " + item.dataset_name + (item.dataset_digest ? " · " + item.dataset_digest : "") : ""),
      String(item.value),
    ]));
    $("#logged-model-detail").hidden = false;
    await loadLoggedModelArtifacts(modelId);
  }

  async function loadLoggedModelArtifacts(modelId, artifactDirectoryPath = "") {
    const model = state.selectedLoggedModel;
    if (!model || model.info.model_id !== modelId) return;
    state.loggedModelArtifactPath = artifactDirectoryPath;
    $("#logged-model-artifact-path").textContent = artifactDirectoryPath ? "/" + artifactDirectoryPath : "/";
    $("#logged-model-artifact-up").disabled = artifactDirectoryPath.length === 0;
    const response = await api("/api/2.0/mlflow/logged-models/" + encodeURIComponent(modelId) + "/artifacts/directories?" + query({ artifact_directory_path: artifactDirectoryPath }));
    if (state.selectedLoggedModelId !== modelId) return;
    const list = $("#logged-model-artifacts");
    list.replaceChildren();
    const files = response.files || [];
    if (!files.length) list.append(text("div", "No artifacts in this folder.", "empty"));
    files.forEach((file) => {
      const card = document.createElement("article");
      card.className = "model-card";
      const pathName = file.path.split("/").pop() || file.path;
      const info = document.createElement("div");
      info.append(text("div", pathName + (file.is_dir ? "/" : ""), "model-name"));
      const details = file.is_dir ? "Folder" : (file.file_size ?? 0) + " bytes";
      info.append(text("div", details, "model-description"));
      const action = document.createElement("button");
      action.className = "button small";
      action.textContent = file.is_dir ? "Open" : "Download";
      action.addEventListener("click", () => {
        if (file.is_dir) {
          loadLoggedModelArtifacts(modelId, file.path).catch(showError);
        } else {
          downloadLoggedModelArtifact(model, file.path).catch(showError);
        }
      });
      card.append(info, action);
      list.append(card);
    });
  }

  async function downloadLoggedModelArtifact(model, artifactPath) {
    const root = model.info.artifact_uri.slice("mlflow-artifacts:".length).split("/").filter(Boolean);
    const segments = [...root, ...artifactPath.split("/")].map(encodeURIComponent).join("/");
    const response = await authorizedFetch("/api/2.0/mlflow-artifacts/artifacts/" + segments);
    if (!response.ok) throw new Error("The artifact could not be downloaded.");
    const objectUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = artifactPath.split("/").pop() || "artifact";
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  }

  async function finalizeLoggedModel(status) {
    if (!state.selectedLoggedModelId) return;
    await api("/api/2.0/mlflow/logged-models/" + encodeURIComponent(state.selectedLoggedModelId), {
      method: "PATCH",
      body: JSON.stringify({ model_id: state.selectedLoggedModelId, status }),
    });
    await loadLoggedModels();
    await showLoggedModel(state.selectedLoggedModelId);
  }

  async function loadWorkspaceAvailability() {
    try {
      const info = await api("/api/3.0/mlflow/server-info");
      state.workspacesEnabled = info.workspaces_enabled === true;
      state.traceArchivalEnabled = info.trace_archival_enabled === true;
      $("#open-workspaces").hidden = !state.workspacesEnabled;
    } catch {}
  }

  async function loadWorkspaces() {
    const response = await api("/api/3.0/mlflow/workspaces");
    state.workspaces = response.workspaces || [];
    $("#workspace-count").textContent = String(state.workspaces.length);
    if (!state.workspaces.some((workspace) => workspace.name === state.selectedWorkspaceName)) {
      state.selectedWorkspaceName = state.workspaces[0]?.name ?? null;
    }
    renderWorkspaces();
    if (state.selectedWorkspaceName) await selectWorkspace(state.selectedWorkspaceName);
    else {
      $("#workspace-selected-name").textContent = "—";
      $("#workspace-token-count").textContent = "0";
      $("#workspace-detail-panel").hidden = true;
      $("#workspace-token-panel").hidden = true;
    }
  }

  function renderWorkspaces() {
    const list = $("#workspace-list");
    list.replaceChildren();
    $("#workspace-list-empty").hidden = state.workspaces.length !== 0;
    state.workspaces.forEach((workspace) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "workspace-entry" + (workspace.name === state.selectedWorkspaceName ? " selected" : "");
      button.dataset.workspaceName = workspace.name;
      button.append(
        text("span", workspace.name, "workspace-entry-name"),
        text("span", workspace.description || "No description", "workspace-entry-meta"),
      );
      list.append(button);
    });
  }

  async function selectWorkspace(name) {
    const workspace = state.workspaces.find((item) => item.name === name);
    if (!workspace) return;
    if (state.selectedWorkspaceName !== name) {
      state.workspaceTokenSecret = null;
      $("#workspace-token-secret-panel").hidden = true;
      $("#workspace-token-secret").textContent = "";
    }
    state.selectedWorkspaceName = name;
    $("#workspace-selected-name").textContent = name;
    $("#workspace-detail-title").textContent = name;
    $("#workspace-detail-meta").textContent = "Created " + formatTime(workspace.creation_timestamp) + " · Updated " + formatTime(workspace.last_update_timestamp);
    $("#workspace-description").value = workspace.description;
    $("#workspace-artifact-root").value = workspace.default_artifact_root || "";
    $("#workspace-trace-archive-location").value = workspace.trace_archival_config?.location || "";
    $("#workspace-trace-archive-retention").value = workspace.trace_archival_config?.retention || "";
    $("#workspace-artifact-root").disabled = name === "default";
    $("#delete-workspace").disabled = name === "default";
    $("#workspace-root-note").textContent = name === "default"
      ? "The default artifact root is set when the server starts."
      : "Artifact roots can be changed while the workspace is empty.";
    $("#workspace-detail-panel").hidden = false;
    $("#workspace-token-panel").hidden = false;
    renderWorkspaces();
    await loadWorkspaceTokens();
  }

  async function loadWorkspaceTokens() {
    const name = state.selectedWorkspaceName;
    if (!name) return;
    let response;
    try {
      response = await api("/api/3.0/mlflow/workspaces/" + encodeURIComponent(name) + "/access-tokens");
    } catch (error) {
      state.workspaceTokens = [];
      $("#workspace-token-count").textContent = "—";
      $("#workspace-tokens-body").replaceChildren();
      $("#workspace-tokens-empty").hidden = true;
      $("#workspace-token-management").hidden = true;
      const detail = error instanceof Error ? error.message : String(error);
      $("#workspace-token-access-note").textContent = detail + " Use a platform credential or an admin token for this workspace to manage access.";
      $("#workspace-token-access-note").hidden = false;
      return;
    }
    $("#workspace-token-access-note").hidden = true;
    $("#workspace-token-management").hidden = false;
    state.workspaceTokens = response.access_tokens || [];
    $("#workspace-token-count").textContent = String(state.workspaceTokens.length);
    const body = $("#workspace-tokens-body");
    body.replaceChildren();
    $("#workspace-tokens-empty").hidden = state.workspaceTokens.length !== 0;
    state.workspaceTokens.forEach((token) => {
      const row = document.createElement("tr");
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "button small";
      revoke.dataset.tokenId = token.token_id;
      revoke.textContent = "Revoke";
      row.append(
        text("td", token.name),
        text("td", token.role),
        text("td", formatTime(token.creation_timestamp)),
        text("td", token.created_by || "—"),
      );
      const action = document.createElement("td");
      action.append(revoke);
      row.append(action);
      body.append(row);
    });
  }

  async function createWorkspaceFromForm() {
    const name = $("#workspace-create-name").value.trim();
    if (!name) throw new Error("Enter a workspace name.");
    const body = {
      name,
      description: $("#workspace-create-description").value,
    };
    const artifactRoot = $("#workspace-create-artifact-root").value;
    if (artifactRoot.trim()) body.default_artifact_root = artifactRoot;
    const traceArchivalConfig = {};
    const traceLocation = $("#workspace-create-trace-archive-location").value;
    const traceRetention = $("#workspace-create-trace-archive-retention").value;
    if (traceLocation.trim()) traceArchivalConfig.location = traceLocation;
    if (traceRetention.trim()) traceArchivalConfig.retention = traceRetention;
    if (Object.keys(traceArchivalConfig).length > 0) body.trace_archival_config = traceArchivalConfig;
    const response = await api("/api/3.0/mlflow/workspaces", { method: "POST", body: JSON.stringify(body) });
    $("#workspace-create-name").value = "";
    $("#workspace-create-description").value = "";
    $("#workspace-create-artifact-root").value = "";
    $("#workspace-create-trace-archive-location").value = "";
    $("#workspace-create-trace-archive-retention").value = "";
    await loadWorkspaces();
    await selectWorkspace(response.workspace.name);
  }

  async function saveWorkspace() {
    const name = state.selectedWorkspaceName;
    if (!name) return;
    const body = { description: $("#workspace-description").value };
    if (name !== "default") body.default_artifact_root = $("#workspace-artifact-root").value || null;
    body.trace_archival_config = {
      location: $("#workspace-trace-archive-location").value,
      retention: $("#workspace-trace-archive-retention").value,
    };
    await api("/api/3.0/mlflow/workspaces/" + encodeURIComponent(name), { method: "PATCH", body: JSON.stringify(body) });
    await loadWorkspaces();
  }

  async function saveTraceArchivalRetention() {
    const retention = $("#trace-archival-retention").value.trim();
    if (retention.length === 0) {
      await api("/api/2.0/mlflow/experiments/delete-experiment-tag", {
        method: "POST",
        body: JSON.stringify({ experiment_id: state.selectedExperimentId, key: "mlflow.trace.archivalRetention" }),
      });
    } else {
      validateTraceArchivalDuration(retention);
      await api("/api/2.0/mlflow/experiments/set-experiment-tag", {
        method: "POST",
        body: JSON.stringify({
          experiment_id: state.selectedExperimentId,
          key: "mlflow.trace.archivalRetention",
          value: JSON.stringify({ type: "duration", value: retention }),
        }),
      });
    }
    await loadExperiments();
  }

  async function requestTraceArchiveNow() {
    const olderThan = $("#trace-archive-now-older-than").value.trim();
    if (olderThan.length > 0) validateTraceArchivalDuration(olderThan);
    await api("/api/2.0/mlflow/experiments/set-experiment-tag", {
      method: "POST",
      body: JSON.stringify({
        experiment_id: state.selectedExperimentId,
        key: "mlflow.trace.archiveNow",
        value: JSON.stringify(olderThan.length === 0 ? {} : { older_than: olderThan }),
      }),
    });
    await loadExperiments();
  }

  async function clearTraceArchiveNow() {
    await api("/api/2.0/mlflow/experiments/delete-experiment-tag", {
      method: "POST",
      body: JSON.stringify({ experiment_id: state.selectedExperimentId, key: "mlflow.trace.archiveNow" }),
    });
    await loadExperiments();
  }

  async function deleteWorkspace() {
    const name = state.selectedWorkspaceName;
    if (!name || name === "default") return;
    if (!confirm("Delete workspace '" + name + "'? It must be empty, and its access tokens will be revoked.")) return;
    await api("/api/3.0/mlflow/workspaces/" + encodeURIComponent(name), { method: "DELETE" });
    state.selectedWorkspaceName = null;
    await loadWorkspaces();
  }

  async function createWorkspaceToken() {
    const workspaceName = state.selectedWorkspaceName;
    const name = $("#workspace-token-name").value.trim();
    if (!workspaceName) return;
    if (!name) throw new Error("Enter a token name.");
    const response = await api("/api/3.0/mlflow/workspaces/" + encodeURIComponent(workspaceName) + "/access-tokens", {
      method: "POST",
      body: JSON.stringify({ name, role: $("#workspace-token-role").value }),
    });
    state.workspaceTokenSecret = response.access_token.token;
    $("#workspace-token-name").value = "";
    $("#workspace-token-secret").textContent = state.workspaceTokenSecret;
    $("#workspace-token-secret-panel").hidden = false;
    await loadWorkspaceTokens();
  }

  async function revokeWorkspaceToken(tokenId) {
    const token = state.workspaceTokens.find((item) => item.token_id === tokenId);
    if (!token || !confirm("Revoke the '" + token.name + "' token? Applications using it will lose access.")) return;
    await api("/api/3.0/mlflow/workspaces/" + encodeURIComponent(token.workspace_name) + "/access-tokens/" + encodeURIComponent(tokenId), { method: "DELETE" });
    await loadWorkspaceTokens();
  }

  async function setView(view) {
    state.view = view;
    $("#tracking-view").hidden = view !== "tracking";
    $("#models-view").hidden = view !== "models";
    $("#logged-models-view").hidden = view !== "logged-models";
    $("#traces-view").hidden = view !== "traces";
    $("#prompts-view").hidden = view !== "prompts";
    $("#datasets-view").hidden = view !== "datasets";
    $("#issues-view").hidden = view !== "issues";
    $("#reviews-view").hidden = view !== "reviews";
    $("#gateway-view").hidden = view !== "gateway";
    $("#workspaces-view").hidden = view !== "workspaces";
    $("#open-workspaces").classList.toggle("primary", view === "workspaces");
    $("#open-gateway").classList.toggle("primary", view === "gateway");
    $("#open-issues").classList.toggle("primary", view === "issues");
    $("#open-reviews").classList.toggle("primary", view === "reviews");
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === view));
    if (view === "models") await loadModels();
    if (view === "logged-models") await loadLoggedModels();
    if (view === "traces") await loadTraces();
    if (view === "prompts") await loadPrompts();
    if (view === "datasets") await loadDatasets();
    if (view === "issues") await loadIssues();
    if (view === "reviews") await loadReviewQueues();
    if (view === "gateway") await loadGateway();
    if (view === "workspaces") await loadWorkspaces();
  }

  $("#open-workspaces").addEventListener("click", () => setView("workspaces").catch(showError));
  $("#refresh-workspaces").addEventListener("click", () => loadWorkspaces().catch(showError));
  $("#create-workspace").addEventListener("click", () => createWorkspaceFromForm().catch(showError));
  $("#save-workspace").addEventListener("click", () => saveWorkspace().catch(showError));
  $("#save-trace-archival-retention").addEventListener("click", () => saveTraceArchivalRetention().catch(showError));
  $("#request-trace-archive-now").addEventListener("click", () => requestTraceArchiveNow().catch(showError));
  $("#clear-trace-archive-now").addEventListener("click", () => clearTraceArchiveNow().catch(showError));
  $("#delete-workspace").addEventListener("click", () => deleteWorkspace().catch(showError));
  $("#create-workspace-token").addEventListener("click", () => createWorkspaceToken().catch(showError));
  $("#dismiss-workspace-token-secret").addEventListener("click", () => {
    state.workspaceTokenSecret = null;
    $("#workspace-token-secret").textContent = "";
    $("#workspace-token-secret-panel").hidden = true;
  });
  $("#workspace-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-workspace-name]");
    if (button) selectWorkspace(button.dataset.workspaceName).catch(showError);
  });
  $("#workspace-tokens-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-token-id]");
    if (button) revokeWorkspaceToken(button.dataset.tokenId).catch(showError);
  });
  $("#open-gateway").addEventListener("click", () => setView("gateway").catch(showError));
  $("#refresh-gateway").addEventListener("click", () => loadGateway().catch(showError));
  $("#save-gateway-endpoint").addEventListener("click", () => createGatewayEndpointFromForm().catch(showError));
  $("#gateway-provider").addEventListener("change", updateGatewayProviderFields);
  updateGatewayProviderFields();
  $("#save-gateway-guardrail").addEventListener("click", () => createGatewayGuardrailFromForm().catch(showError));
  $("#gateway-guardrail-endpoint").addEventListener("change", renderGatewayGuardrailEndpointOptions);
  $("#gateway-guardrail-action").addEventListener("change", renderGatewayGuardrailEndpointOptions);
  $("#gateway-guardrail-stage").addEventListener("change", () => {
    const instructions = $("#gateway-guardrail-instructions");
    if ($("#gateway-guardrail-stage").value === "AFTER" && !/\{\{\s*outputs\s*\}\}/.test(instructions.value)) {
      instructions.value = instructions.value.replace(/\{\{\s*inputs\s*\}\}/g, "{{ outputs }}");
    } else if ($("#gateway-guardrail-stage").value === "BEFORE" && !/\{\{\s*inputs\s*\}\}/.test(instructions.value)) {
      instructions.value = instructions.value.replace(/\{\{\s*outputs\s*\}\}/g, "{{ inputs }}");
    }
  });
  $("#open-issues").addEventListener("click", () => setView("issues").catch(showError));
  $("#open-reviews").addEventListener("click", () => setView("reviews").catch(showError));
  $("#refresh-review-queues").addEventListener("click", () => loadReviewQueues().catch(showError));
  $("#new-review-queue").addEventListener("click", () => {
    $("#review-queue-create-panel").hidden = false;
    $("#review-queue-name").focus();
  });
  $("#cancel-review-queue-create").addEventListener("click", () => { $("#review-queue-create-panel").hidden = true; });
  $("#review-queue-type").addEventListener("change", () => {
    const personal = $("#review-queue-type").value === "USER";
    $("#review-queue-name").closest(".prompt-field").hidden = personal;
    $("#review-queue-name").required = !personal;
    $("#review-queue-users-field").hidden = personal;
    $("#review-queue-schemas-field").hidden = personal;
  });
  $("#save-review-queue").addEventListener("click", () => createReviewQueue().catch(showError));
  $("#save-review-queue-settings").addEventListener("click", () => saveReviewQueueSettings().catch(showError));
  $("#delete-review-queue").addEventListener("click", () => deleteSelectedReviewQueue().catch(showError));
  $("#refresh-review-traces").addEventListener("click", () => loadTraces().catch(showError));
  $("#add-review-traces").addEventListener("click", () => addSelectedReviewTraces().catch(showError));
  $("#review-items-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-review-item-id]");
    if (button) showReviewItem(button.dataset.reviewItemId).catch(showError);
  });
  $("#review-item-status-filter").addEventListener("change", () => loadReviewQueueItems(false).catch(showError));
  $("#load-more-review-items").addEventListener("click", () => loadReviewQueueItems(true).catch(showError));
  $("#save-review-answers").addEventListener("click", () => saveReviewAnswers().catch(showError));
  $("#decline-review-item").addEventListener("click", async () => {
    if (!state.selectedReviewItemId) return;
    try {
      await setReviewItemStatus(state.selectedReviewItemId, "DECLINED");
      await showReviewItem(state.selectedReviewItemId);
    } catch (error) { showError(error); }
  });
  $("#reopen-review-item").addEventListener("click", async () => {
    if (!state.selectedReviewItemId) return;
    try {
      await setReviewItemStatus(state.selectedReviewItemId, "PENDING");
      await showReviewItem(state.selectedReviewItemId);
    } catch (error) { showError(error); }
  });
  $("#close-review-item-detail").addEventListener("click", () => { $("#review-item-detail").hidden = true; });
  $("#experiment-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-id]");
    if (button) selectExperiment(button.dataset.id);
  });
  $("#experiment-search").addEventListener("input", renderExperiments);
  $("#runs-body").addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-id]");
    if (row) showRun(row.dataset.id);
  });
  $("#traces-body").addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-id]");
    if (row) showTrace(row.dataset.id);
  });
  $("#issues-body").addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-id]");
    if (row) showIssue(row.dataset.id).catch(showError);
  });
  $("#logged-models-body").addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-id]");
    if (row) showLoggedModel(row.dataset.id).catch(showError);
  });
  $("#refresh-runs").addEventListener("click", () => loadRuns().catch(showError));
  $("#refresh-traces").addEventListener("click", () => loadTraces().catch(showError));
  $("#refresh-issues").addEventListener("click", () => loadIssues().catch(showError));
  $("#search-issues").addEventListener("click", () => loadIssues().catch(showError));
  $("#load-more-issues").addEventListener("click", () => loadIssues(true).catch(showError));
  $("#open-issue-detection").addEventListener("click", () => {
    $("#issue-detection-panel").hidden = false;
    renderIssueDetectionStatus();
    $("#issue-detection-model").focus();
  });
  $("#close-issue-detection").addEventListener("click", () => { $("#issue-detection-panel").hidden = true; });
  $("#start-issue-detection").addEventListener("click", () => startIssueDetection().catch(showError));
  $("#cancel-issue-detection").addEventListener("click", () => cancelIssueDetection().catch(showError));
  $("#open-issue-schedules").addEventListener("click", () => {
    $("#issue-detection-schedules-panel").hidden = false;
    loadIssueDetectionSchedules().catch(showError);
    $("#issue-schedule-model").focus();
  });
  $("#close-issue-schedules").addEventListener("click", () => { $("#issue-detection-schedules-panel").hidden = true; });
  $("#create-issue-schedule").addEventListener("click", () => createIssueDetectionSchedule().catch(showError));
  $("#issue-schedules-body").addEventListener("click", (event) => updateIssueDetectionScheduleFromList(event).catch(showError));
  $("#new-issue").addEventListener("click", () => {
    $("#issue-create-panel").hidden = false;
    $("#issue-detail-panel").hidden = true;
    $("#issue-create-name").focus();
  });
  $("#cancel-create-issue").addEventListener("click", () => { $("#issue-create-panel").hidden = true; });
  $("#save-new-issue").addEventListener("click", () => createIssue().catch(showError));
  $("#save-issue").addEventListener("click", () => saveIssue().catch(showError));
  $("#close-issue-detail").addEventListener("click", () => { $("#issue-detail-panel").hidden = true; });
  $("#refresh-logged-models").addEventListener("click", () => loadLoggedModels().catch(showError));
  $("#refresh-prompts").addEventListener("click", () => loadPrompts().catch(showError));
  $("#refresh-datasets").addEventListener("click", () => loadDatasets().catch(showError));
  $("#new-dataset").addEventListener("click", () => createDataset().catch(showError));
  $("#save-dataset-records").addEventListener("click", () => saveDatasetRecords().catch(showError));
  $("#delete-dataset").addEventListener("click", () => deleteSelectedDataset().catch(showError));
  $("#new-prompt").addEventListener("click", startNewPrompt);
  $("#save-prompt-version").addEventListener("click", () => savePromptVersion().catch(showError));
  $("#clear-prompt-editor").addEventListener("click", () => {
    $("#prompt-template").value = "";
    $("#prompt-commit-message").value = "";
  });
  $("#set-prompt-alias").addEventListener("click", async () => {
    if (!state.selectedPromptName || !state.selectedPromptVersion) return;
    const alias = $("#prompt-alias").value.trim();
    if (!alias) return showError(new Error("Enter an alias name."));
    try {
      const version = state.selectedPromptVersion.version;
      await api("/api/3.0/mlflow/prompts/aliases/set", {
        method: "POST",
        body: JSON.stringify({ name: state.selectedPromptName, alias, version }),
      });
      await showPrompt(state.selectedPromptName);
      showPromptVersion(version);
    } catch (error) { showError(error); }
  });
  $("#delete-prompt").addEventListener("click", async () => {
    if (!state.selectedPromptName || !confirm("Delete prompt '" + state.selectedPromptName + "' and its versions?")) return;
    try {
      await api("/api/3.0/mlflow/prompts/delete?" + query({ name: state.selectedPromptName }), { method: "DELETE" });
      state.selectedPromptName = null;
      state.selectedPromptVersion = null;
      $("#prompt-detail").hidden = true;
      $("#selected-prompt-name").textContent = "—";
      $("#selected-prompt-version").textContent = "—";
      await loadPrompts();
    } catch (error) { showError(error); }
  });
  $("#close-detail").addEventListener("click", () => {
    clearRunImageObjectUrls();
    state.selectedRunId = null;
    $("#run-detail").hidden = true;
  });
  $("#close-trace-detail").addEventListener("click", () => {
    clearCustomViewObjectUrls();
    $("#trace-detail").hidden = true;
  });
  $("#trace-view-select").addEventListener("change", (event) => {
    state.selectedCustomViewId = event.target.value || "default";
    state.customViewSelections[state.selectedExperimentId] = state.selectedCustomViewId;
    renderTraceViewSelector();
    renderTraceCustomView();
  });
  $("#create-trace-view").addEventListener("click", () => openCustomViewEditor());
  $("#edit-trace-view").addEventListener("click", () => openCustomViewEditor(selectedCustomView()));
  $("#rename-trace-view").addEventListener("click", () => renameCustomView().catch(showError));
  $("#delete-trace-view").addEventListener("click", () => deleteCustomView().catch(showError));
  $("#save-trace-view").addEventListener("click", () => saveCustomView().catch(showError));
  $("#cancel-trace-view").addEventListener("click", () => {
    $("#trace-view-editor").hidden = true;
    state.customViewDraftId = null;
  });
  $("#close-logged-model-detail").addEventListener("click", () => { $("#logged-model-detail").hidden = true; });
  $("#mark-logged-model-ready").addEventListener("click", () => finalizeLoggedModel("LOGGED_MODEL_READY").catch(showError));
  $("#mark-logged-model-failed").addEventListener("click", () => finalizeLoggedModel("LOGGED_MODEL_UPLOAD_FAILED").catch(showError));
  $("#logged-model-artifact-up").addEventListener("click", () => {
    const parts = state.loggedModelArtifactPath.split("/").filter(Boolean);
    parts.pop();
    if (state.selectedLoggedModelId) loadLoggedModelArtifacts(state.selectedLoggedModelId, parts.join("/")).catch(showError);
  });
  $("#new-experiment").addEventListener("click", async () => {
    const name = prompt("Experiment name");
    if (!name) return;
    try {
      const result = await api("/api/2.0/mlflow/experiments/create", { method: "POST", body: JSON.stringify({ name }) });
      await loadExperiments();
      await selectExperiment(result.experiment_id);
    } catch (error) { showError(error); }
  });
  $("#new-run").addEventListener("click", async () => {
    try {
      const result = await api("/api/2.0/mlflow/runs/create", { method: "POST", body: JSON.stringify({ experiment_id: state.selectedExperimentId }) });
      await api("/api/2.0/mlflow/runs/update", { method: "POST", body: JSON.stringify({ run_id: result.run.info.run_id, status: "FINISHED", end_time: Date.now() }) });
      await loadRuns();
      await showRun(result.run.info.run_id);
    } catch (error) { showError(error); }
  });
  $("#new-model").addEventListener("click", async () => {
    const name = prompt("Registered model name");
    if (!name) return;
    try {
      await api("/api/2.0/mlflow/registered-models/create", { method: "POST", body: JSON.stringify({ name }) });
      await loadModels();
    } catch (error) { showError(error); }
  });
  $("#new-logged-model").addEventListener("click", async () => {
    const name = prompt("Logged model name (leave blank for an automatic name)");
    if (name === null) return;
    const modelType = prompt("Model type (optional)");
    const body = { experiment_id: state.selectedExperimentId };
    if (name.trim()) body.name = name.trim();
    if (modelType?.trim()) body.model_type = modelType.trim();
    try {
      const response = await api("/api/2.0/mlflow/logged-models", { method: "POST", body: JSON.stringify(body) });
      await loadLoggedModels();
      await showLoggedModel(response.model.info.model_id);
    } catch (error) { showError(error); }
  });
  document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => setView(tab.dataset.view).catch(showError)));
  loadWorkspaceAvailability().then(() => loadExperiments()).catch(showError);
})();
</script>
</body>
</html>`;
}
