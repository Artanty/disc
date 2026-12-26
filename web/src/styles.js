// All disc styles as ONE string, scoped to the .disc-app root — no CSS files,
// no imports: the same source is bundled three ways (standalone Vite build,
// remote lib build, the ext host's esbuild copy), and a CSS import would not
// survive all three. Inside the ext host the sheet lands next to the host's
// own CSS, so nothing here may match outside .disc-app, and everything that a
// host type selector could touch (sizes, margins, opacity) is set explicitly.
//
// Class prefix: da- (disc app). Two layouts: .da-standalone (sidebar + topbar,
// full viewport) and .da-remote (compact top nav inside the host's card).

const DARK = `
--bg:#0e1014;--panel:#151920;--panel-2:#1c212b;--border:#272d38;--border-2:#38414f;
--text:#e7e9ee;--muted:#98a0ad;--accent:#4f8cff;--accent-soft:rgba(79,140,255,.16);--accent-2:#8db3ff;
--ok:#3fd68f;--ok-soft:rgba(63,214,143,.13);--warn:#f5b545;--warn-soft:rgba(245,181,69,.13);
--err:#f87171;--err-soft:rgba(248,113,113,.13);--info:#6fb6ff;--info-soft:rgba(111,182,255,.12);
--shadow:0 18px 50px rgba(0,0,0,.55);`;

const LIGHT = `
--bg:#f4f5f7;--panel:#ffffff;--panel-2:#f0f2f5;--border:#e1e5eb;--border-2:#c9d0da;
--text:#171a20;--muted:#5d6572;--accent:#2f6fed;--accent-soft:rgba(47,111,237,.11);--accent-2:#255fd3;
--ok:#0f9d6a;--ok-soft:rgba(15,157,106,.12);--warn:#a8690c;--warn-soft:rgba(168,105,12,.12);
--err:#d64545;--err-soft:rgba(214,69,69,.11);--info:#1f6fbf;--info-soft:rgba(31,111,191,.10);
--shadow:0 18px 50px rgba(20,30,55,.18);`;

const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace';

export const CSS = `
.disc-app{${DARK}--mono:${MONO};--radius:10px;--radius-sm:7px;
  color-scheme:dark;position:relative;display:flex;flex-direction:column;min-height:100%;
  font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  color:var(--text);background:var(--bg);opacity:1;text-align:left;
  -webkit-font-smoothing:antialiased;text-size-adjust:100%;}
.disc-app[data-theme="light"]{${LIGHT}color-scheme:light;}
@media (prefers-color-scheme: light){.disc-app[data-theme="auto"]{${LIGHT}color-scheme:light;}}
.disc-app *,.disc-app *::before,.disc-app *::after{box-sizing:border-box;}
.disc-app h1,.disc-app h2,.disc-app h3,.disc-app h4,.disc-app p{margin:0;opacity:1;color:inherit;}
.disc-app a{color:var(--accent-2);text-decoration:none;}
.disc-app a:hover{text-decoration:underline;}
.disc-app button,.disc-app input,.disc-app select,.disc-app textarea{font:inherit;color:inherit;letter-spacing:inherit;}
.disc-app button{cursor:pointer;}
.disc-app button:disabled{cursor:not-allowed;}
.disc-app ::placeholder{color:var(--muted);opacity:.85;}
.disc-app :focus-visible{outline:2px solid var(--accent);outline-offset:1px;}
.disc-app ::selection{background:var(--accent-soft);}
.disc-app svg.da-icon{flex:none;display:inline-block;vertical-align:-.18em;}

/* ---- layouts ------------------------------------------------------------- */
.disc-app.da-standalone{display:grid;grid-template-columns:226px minmax(0,1fr);grid-template-rows:54px minmax(0,1fr);height:100vh;height:100dvh;overflow:hidden;}
.da-sidebar{grid-row:1/3;display:flex;flex-direction:column;gap:3px;padding:14px 10px 12px;background:var(--panel);border-right:1px solid var(--border);min-height:0;}
.da-brand{display:flex;align-items:center;gap:10px;padding:2px 8px 16px;font-size:16px;font-weight:700;letter-spacing:.2px;}
.da-brand-logo{width:28px;height:28px;flex:none;display:grid;place-items:center;border-radius:8px;background:linear-gradient(135deg,var(--accent),#9b6bff);color:#fff;}
.da-brand small{margin-left:auto;font:500 11px var(--mono);color:var(--muted);}
.da-nav{display:flex;flex-direction:column;gap:2px;}
.da-nav a{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:var(--radius-sm);color:var(--muted);font-weight:500;white-space:nowrap;}
.da-nav a:hover{background:var(--panel-2);color:var(--text);text-decoration:none;}
.da-nav a.da-active{background:var(--accent-soft);color:var(--accent-2);}
.da-nav-group{margin:12px 10px 4px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);}
.da-grow{flex:1;min-height:8px;}
.da-server{display:flex;align-items:center;gap:8px;padding:8px 10px;font-size:12px;color:var(--muted);min-width:0;}
.da-server span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.da-dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--muted);}
.da-dot[data-tone="ok"]{background:var(--ok);}
.da-dot[data-tone="err"]{background:var(--err);}
.da-dot[data-tone="busy"]{background:var(--warn);animation:da-pulse 1s ease-in-out infinite;}
@keyframes da-pulse{50%{opacity:.35;}}
.da-topbar{display:flex;align-items:center;gap:12px;min-width:0;padding:0 20px;background:var(--panel);border-bottom:1px solid var(--border);}
.da-topbar h1{font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.da-topbar .da-h1-sub{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.da-main{min-width:0;overflow:auto;padding:20px 22px 32px;}
.da-spacer{flex:1;min-width:4px;}
.da-feat-header{display:flex;align-items:center;gap:10px;flex:none;max-width:46%;overflow:hidden;}

/* remote: compact card inside the ext host */
.disc-app.da-remote{min-height:420px;font-size:13px;border:1px solid var(--border);border-radius:12px;overflow:hidden;}
.da-remote .da-topbar{flex-wrap:wrap;gap:6px 10px;padding:8px 12px;row-gap:6px;}
.da-remote .da-nav{flex-direction:row;flex-wrap:wrap;gap:2px;}
.da-remote .da-nav a{padding:4px 9px;font-size:12.5px;}
.da-remote .da-nav-group{display:none;}
.da-remote .da-main{padding:14px 14px 24px;overflow:visible;}
@media (max-width:860px){
  .disc-app.da-standalone{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr);}
  .da-sidebar{grid-row:1;flex-direction:row;align-items:center;overflow-x:auto;padding:8px 10px;border-right:0;border-bottom:1px solid var(--border);}
  .da-brand{padding:0 10px 0 2px;}
  .da-brand small,.da-sidebar .da-grow,.da-sidebar .da-server,.da-sidebar .da-nav-group{display:none;}
  .da-nav{flex-direction:row;}
  .da-topbar{grid-row:2;}
}

/* ---- primitives ---------------------------------------------------------- */
.da-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:7px 13px;border-radius:var(--radius-sm);
  border:1px solid transparent;font-weight:550;line-height:1.3;white-space:nowrap;transition:background .12s,border-color .12s,color .12s,opacity .12s;}
.da-btn:disabled{opacity:.5;}
.da-btn-primary{background:var(--accent);color:#fff;}
.disc-app[data-theme="light"] .da-btn-primary{color:#fff;}
.da-btn-primary:hover:not(:disabled){filter:brightness(1.08);}
.da-btn-default{background:var(--panel-2);border-color:var(--border-2);color:var(--text);}
.da-btn-default:hover:not(:disabled){background:var(--border);}
.da-btn-ghost{background:transparent;color:var(--muted);}
.da-btn-ghost:hover:not(:disabled){background:var(--panel-2);color:var(--text);}
.da-btn-danger{background:var(--err-soft);color:var(--err);}
.da-btn-danger:hover:not(:disabled){background:var(--err);color:#fff;}
.da-btn-link{padding:0;min-height:0;background:none;color:var(--accent-2);}
.da-btn-link:hover:not(:disabled){text-decoration:underline;}
.da-btn-sm{padding:4px 9px;font-size:12.5px;gap:5px;}
.da-btn-lg{padding:10px 18px;font-size:15px;}
.da-iconbtn{display:inline-grid;place-items:center;width:30px;height:30px;flex:none;border-radius:var(--radius-sm);border:0;background:transparent;color:var(--muted);transition:background .12s,color .12s;}
.da-iconbtn:hover:not(:disabled){background:var(--panel-2);color:var(--text);}
.da-iconbtn:disabled{opacity:.35;}
.da-spinner{display:inline-block;flex:none;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:da-spin .7s linear infinite;vertical-align:-.2em;}
@keyframes da-spin{to{transform:rotate(360deg);}}
.da-pill{display:inline-flex;align-items:center;gap:6px;padding:1px 8px 1px 7px;border-radius:999px;font-size:12px;font-weight:550;line-height:18px;white-space:nowrap;
  background:var(--panel-2);color:var(--muted);}
.da-pill-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none;}
.da-pill[data-tone="ok"]{background:var(--ok-soft);color:var(--ok);}
.da-pill[data-tone="warn"]{background:var(--warn-soft);color:var(--warn);}
.da-pill[data-tone="err"]{background:var(--err-soft);color:var(--err);}
.da-pill[data-tone="busy"]{background:var(--info-soft);color:var(--info);}
.da-pill[data-tone="busy"] .da-pill-dot{animation:da-pulse 1s ease-in-out infinite;}
.da-pill[data-tone="accent"]{background:var(--accent-soft);color:var(--accent-2);}
.da-field{display:flex;flex-direction:column;gap:5px;min-width:0;}
.da-field-label{font-size:12.5px;font-weight:550;color:var(--muted);}
.da-field-hint{font-size:12px;color:var(--muted);}
.da-field-row{flex-direction:row;align-items:center;gap:10px;}
.da-field-row .da-field-label{font-size:inherit;font-weight:inherit;color:inherit;}
.da-input,.da-select{width:100%;min-height:34px;padding:6px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-2);background:var(--panel-2);color:var(--text);transition:border-color .12s;}
.da-input:hover,.da-select:hover{border-color:var(--muted);}
.da-input:focus,.da-select:focus{border-color:var(--accent);outline:none;box-shadow:0 0 0 3px var(--accent-soft);}
.da-input:disabled,.da-select:disabled{opacity:.55;}
.da-input-mono{font-family:var(--mono);font-size:12.5px;}
.da-select-wrap{position:relative;display:inline-flex;width:100%;min-width:0;}
.da-row > .da-select-wrap{width:auto;flex:0 0 auto;}
.da-select{appearance:none;-webkit-appearance:none;padding-right:28px;cursor:pointer;}
.da-select-wrap::after{content:"";position:absolute;right:11px;top:50%;width:7px;height:7px;margin-top:-5px;border-right:1.6px solid var(--muted);border-bottom:1.6px solid var(--muted);transform:rotate(45deg);pointer-events:none;}
.da-check{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none;}
.da-check input{width:15px;height:15px;margin:0;accent-color:var(--accent);cursor:pointer;}
.da-progress{height:6px;border-radius:999px;background:var(--panel-2);overflow:hidden;flex:1;min-width:40px;}
.da-progress-bar{height:100%;background:var(--accent);border-radius:999px;transition:width .2s ease;}
.da-progress[data-tone="ok"] .da-progress-bar{background:var(--ok);}
.da-progress[data-tone="warn"] .da-progress-bar{background:var(--warn);}
.da-progress[data-tone="err"] .da-progress-bar{background:var(--err);}
.da-quota{display:flex;align-items:center;gap:10px;min-width:0;}
.da-quota-text{font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums;}
.da-empty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:38px 18px;text-align:center;color:var(--muted);border:1px dashed var(--border-2);border-radius:var(--radius);}
.da-empty-icon{width:52px;height:52px;display:grid;place-items:center;border-radius:14px;background:var(--panel-2);color:var(--accent-2);margin-bottom:4px;}
.da-empty h3{font-size:15px;color:var(--text);}
.da-empty p{font-size:13px;max-width:420px;}
.da-empty-action{margin-top:10px;}
.da-pager{display:flex;align-items:center;gap:4px;font-size:12.5px;}
.da-alert{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--radius-sm);font-size:13px;background:var(--info-soft);color:var(--text);}
.da-alert[data-tone="err"]{background:var(--err-soft);}
.da-alert[data-tone="err"] > .da-icon{color:var(--err);}
.da-alert[data-tone="warn"]{background:var(--warn-soft);}
.da-alert[data-tone="warn"] > .da-icon{color:var(--warn);}
.da-alert[data-tone="ok"]{background:var(--ok-soft);}
.da-alert[data-tone="ok"] > .da-icon{color:var(--ok);}
.da-alert[data-tone="info"] > .da-icon{color:var(--info);}
.da-alert-body{flex:1;min-width:0;overflow-wrap:anywhere;}

/* ---- generic building blocks --------------------------------------------- */
.da-card{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);padding:16px;min-width:0;}
.da-card-head{display:flex;align-items:center;gap:10px;margin:-2px 0 12px;flex-wrap:wrap;}
.da-card-title{font-size:14px;font-weight:650;}
.da-card-sub{font-size:12.5px;color:var(--muted);}
.da-section{display:flex;flex-direction:column;gap:12px;margin-bottom:22px;}
.da-section-title{display:flex;align-items:center;gap:10px;font-size:13px;font-weight:650;}
.da-section-title small{font-weight:400;color:var(--muted);}
.da-grid{display:grid;gap:14px;min-width:0;}
.da-grid-2{grid-template-columns:repeat(2,minmax(0,1fr));}
.da-grid-3{grid-template-columns:repeat(3,minmax(0,1fr));}
.da-grid-4{grid-template-columns:repeat(4,minmax(0,1fr));}
@media (max-width:1180px){.da-grid-4{grid-template-columns:repeat(2,minmax(0,1fr));}.da-grid-3{grid-template-columns:repeat(2,minmax(0,1fr));}}
@media (max-width:720px){.da-grid-4,.da-grid-3,.da-grid-2{grid-template-columns:minmax(0,1fr);}}
.da-row{display:flex;align-items:center;gap:10px;min-width:0;}
.da-wrap{flex-wrap:wrap;}
.da-col{display:flex;flex-direction:column;gap:10px;min-width:0;}
.da-gap-sm{gap:6px;}
.da-muted{color:var(--muted);}
.da-small{font-size:12.5px;}
.da-mono{font-family:var(--mono);font-size:12.5px;}
.da-code{font-family:var(--mono);font-size:12.5px;padding:2px 6px;border-radius:5px;background:var(--panel-2);border:1px solid var(--border);overflow-wrap:anywhere;}
.da-break{overflow-wrap:anywhere;word-break:break-word;}
.da-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}
.da-stats{display:grid;gap:12px;}
.da-stat{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;min-width:0;}
.da-stat-value{font-size:22px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums;}
.da-stat-label{font-size:12px;color:var(--muted);margin-top:2px;}
.da-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.da-toolbar .da-input,.da-toolbar .da-select-wrap{width:auto;min-width:0;}
.da-toolbar .da-grow{flex:1 1 0;}
.da-kv{display:grid;grid-template-columns:minmax(90px,max-content) minmax(0,1fr);gap:5px 14px;font-size:13px;}
.da-kv dt{color:var(--muted);}
.da-kv dd{margin:0;overflow-wrap:anywhere;}
.da-table-wrap{overflow:auto;border:1px solid var(--border);border-radius:var(--radius);background:var(--panel);}
.da-table{width:100%;border-collapse:collapse;font-size:13px;}
.da-table th{position:sticky;top:0;z-index:1;text-align:left;padding:9px 12px;font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);background:var(--panel);border-bottom:1px solid var(--border);white-space:nowrap;}
.da-table td{padding:8px 12px;border-bottom:1px solid var(--border);vertical-align:middle;}
.da-table tr:last-child td{border-bottom:0;}
.da-table tbody tr:hover{background:var(--panel-2);}
.da-table .da-num{text-align:right;font-variant-numeric:tabular-nums;}
.da-table .da-cell-actions{display:flex;align-items:center;gap:2px;justify-content:flex-end;white-space:nowrap;}

/* ---- modal / toast / error boundary -------------------------------------- */
.da-modal-backdrop{position:fixed;inset:0;z-index:900;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(4,6,10,.62);animation:da-fade .14s ease-out;}
@keyframes da-fade{from{opacity:0;}}
.da-modal{display:flex;flex-direction:column;max-height:min(88vh,860px);background:var(--panel);border:1px solid var(--border-2);border-radius:14px;box-shadow:var(--shadow);outline:none;animation:da-pop .16s ease-out;}
@keyframes da-pop{from{transform:translateY(8px) scale(.985);opacity:0;}}
.da-modal-head{display:flex;align-items:center;gap:10px;padding:13px 12px 11px 18px;border-bottom:1px solid var(--border);}
.da-modal-head h3{font-size:15px;font-weight:650;flex:1;min-width:0;}
.da-modal-body{padding:16px 18px;overflow:auto;min-height:0;}
.da-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--border);}
.da-confirm-message{font-size:13.5px;line-height:1.55;overflow-wrap:anywhere;}
.da-toaster{position:fixed;right:16px;bottom:16px;z-index:1000;display:flex;flex-direction:column;gap:8px;width:min(380px,calc(100vw - 32px));pointer-events:none;}
.da-toast{display:flex;align-items:flex-start;gap:10px;padding:10px 8px 10px 12px;border-radius:var(--radius);background:var(--panel);border:1px solid var(--border-2);
  box-shadow:var(--shadow);font-size:13px;pointer-events:auto;animation:da-slide .18s ease-out;}
@keyframes da-slide{from{transform:translateY(10px);opacity:0;}}
.da-toast[data-tone="success"] > .da-icon{color:var(--ok);}
.da-toast[data-tone="error"] > .da-icon{color:var(--err);}
.da-toast[data-tone="warn"] > .da-icon{color:var(--warn);}
.da-toast[data-tone="info"] > .da-icon{color:var(--info);}
.da-toast-body{flex:1;min-width:0;}
.da-toast-message{overflow-wrap:anywhere;}
.da-toast-detail{font:500 12px var(--mono);color:var(--muted);margin-top:2px;}
.da-error-boundary{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:20px;border:1px solid var(--err);border-radius:var(--radius);background:var(--err-soft);}
.da-error-boundary h3{font-size:15px;}

/* ---- views --------------------------------------------------------------- */
.da-iconbtn.da-on{background:var(--accent-soft);color:var(--accent-2);}
.da-flip{transform:rotate(180deg);}
.da-brand-inline{padding:0;}
.da-feat-init{display:inline-flex;align-items:center;gap:8px;flex:none;max-width:40%;overflow:hidden;}
.da-err-text{font-size:12.5px;color:var(--err);overflow-wrap:anywhere;}
.da-textarea{resize:vertical;min-height:96px;font-family:var(--mono);font-size:12.5px;line-height:1.45;}
.da-clickable{cursor:pointer;}
.da-cell-name{display:flex;align-items:center;gap:10px;min-width:180px;}
.da-cell-icon{display:flex;align-items:center;gap:8px;min-width:160px;}
.da-cell-icon .da-file-name{flex:0 1 auto;min-width:0;}
.da-cell-icon .da-file-path{flex:none;max-width:34%;}
.da-cell-check{width:34px;}
.da-cell-check input{display:block;width:15px;height:15px;margin:0;accent-color:var(--accent);cursor:pointer;}
tr.da-selected td{background:var(--accent-soft);}
.da-kind{display:inline-grid;place-items:center;width:30px;height:30px;flex:none;border-radius:8px;background:var(--panel-2);font-size:16px;line-height:1;}
.da-kind-lg{width:56px;height:56px;font-size:28px;border-radius:12px;}
.da-provider{display:inline-flex;align-items:center;gap:7px;font-weight:550;white-space:nowrap;}
.da-provider-logo{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:6px;font:700 11px/1 system-ui,sans-serif;font-style:normal;color:#fff;background:var(--muted);}
.da-provider-logo[data-type="google"]{background:#4285f4;}
.da-provider-logo[data-type="yandex"]{background:#fc3f1d;}
.da-provider-logo[data-type="mailru"]{background:#0d68f1;}
.da-disc-mini{display:flex;flex-direction:column;gap:8px;}

/* upload */
.da-upload{position:relative;display:flex;flex-direction:column;gap:14px;}
.da-drop-overlay{position:absolute;inset:0;z-index:5;display:grid;place-items:center;border:2px dashed var(--accent);border-radius:12px;background:var(--accent-soft);
  font-size:18px;font-weight:650;color:var(--accent-2);pointer-events:none;}
.da-dropzone{display:flex;align-items:center;gap:16px;padding:26px 22px;border:2px dashed var(--border-2);border-radius:14px;background:var(--panel);cursor:pointer;
  transition:border-color .12s,background .12s;}
.da-dropzone:hover,.da-dropzone.da-over{border-color:var(--accent);background:var(--accent-soft);}
.da-drop-icon{width:52px;height:52px;flex:none;display:grid;place-items:center;border-radius:14px;background:var(--accent-soft);color:var(--accent-2);font-size:26px;}
.da-upload-list{display:flex;flex-direction:column;gap:8px;}
.da-upload-item{display:flex;align-items:flex-start;gap:12px;padding:12px 10px 12px 14px;background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);}
.da-upload-item[data-status="done"]{opacity:.82;}
.da-upload-item[data-status="error"]{border-color:var(--err);}
.da-upload-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;}
.da-upload-name{font-weight:550;}
.da-upload-target .da-select-wrap,.da-upload-target .da-input{width:auto;min-width:130px;max-width:220px;}
.da-upload-actions{display:flex;flex-direction:column;gap:2px;}
.da-pct{width:40px;text-align:right;font-variant-numeric:tabular-nums;}

/* files */
.da-breadcrumbs{font-size:13.5px;}
.da-crumb{padding:3px 7px;border-radius:6px;color:var(--muted);}
.da-crumb:hover{background:var(--panel-2);color:var(--text);text-decoration:none;}
.da-crumb-current{color:var(--text);font-weight:600;}
.da-crumb-sep{color:var(--border-2);}
.da-toolbar .da-check{white-space:nowrap;padding:0 4px;}
.da-toolbar .da-input[type="search"]{flex:1 1 170px;min-width:170px;max-width:320px;}
.da-folders{font-size:13px;}
.da-folder{padding:4px 10px;border-radius:999px;border:1px solid var(--border-2);background:var(--panel);color:var(--text);}
.da-folder:hover{background:var(--panel-2);border-color:var(--accent);}
.da-bulkbar{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:var(--radius);background:var(--accent-soft);border:1px solid var(--accent);}
.da-file-name{font-weight:500;color:var(--text);}
.da-file-name:hover{color:var(--accent-2);}
.da-file-path{font-family:var(--mono);}
.da-file-foot .da-select-wrap{width:auto;}
.da-cell-actions .da-iconbtn{opacity:.55;}
tr:hover .da-cell-actions .da-iconbtn,.da-cell-actions .da-iconbtn:focus-visible{opacity:1;}
.da-file-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;}
.da-file-tile{position:relative;display:flex;flex-direction:column;gap:6px;padding:10px;background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);min-width:0;}
.da-file-tile.da-selected{border-color:var(--accent);background:var(--accent-soft);}
.da-file-tile > input{position:absolute;top:8px;left:8px;z-index:2;width:15px;height:15px;margin:0;accent-color:var(--accent);}
.da-file-thumb{display:grid;place-items:center;width:100%;aspect-ratio:1;border:0;padding:0;border-radius:var(--radius-sm);background:var(--panel-2);overflow:hidden;cursor:pointer;}
.da-file-thumb img{width:100%;height:100%;object-fit:cover;display:block;}
.da-file-tile-name{border:0;background:none;padding:0;text-align:left;font-weight:500;cursor:pointer;}
.da-file-tile-name:hover{color:var(--accent-2);}

/* file details */
.da-preview{display:block;max-width:100%;max-height:420px;margin:0 auto;border-radius:var(--radius-sm);background:var(--panel-2);object-fit:contain;}
.da-preview-pdf{width:100%;height:440px;border:1px solid var(--border);}
.da-preview-audio{width:100%;}
.da-preview-text{max-height:360px;overflow:auto;padding:12px;border-radius:var(--radius-sm);background:var(--panel-2);font:12.5px/1.5 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;}

/* pick disc */
.da-pick-list{display:flex;flex-direction:column;gap:6px;}
.da-pick{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:var(--radius-sm);border:1px solid var(--border-2);background:var(--panel-2);color:var(--text);text-align:left;}
.da-pick:hover:not(:disabled){border-color:var(--accent);background:var(--accent-soft);}
.da-pick:disabled{opacity:.5;}

/* discs */
.da-disc-card{display:flex;flex-direction:column;gap:8px;}
.da-disc-name{font-size:15px;}
.da-disc-actions{margin-top:4px;}
.da-wizard-code{padding:14px;text-align:center;font-size:26px;font-weight:700;letter-spacing:.12em;border-radius:var(--radius);background:var(--panel-2);border:1px dashed var(--border-2);}

/* settings */
.da-slot-row td{background:var(--panel-2);padding:6px 12px;}
.da-key-reveal .da-alert-body{display:flex;flex-direction:column;gap:8px;}
`;
