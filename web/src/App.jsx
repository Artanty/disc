// disc — one React app, two lives:
//   standalone  its own page (sidebar + topbar), served from a VDS slot
//   remote      mounted by the ext host inside a card (compact top nav)
// The same tree renders both; runtime.js says which one this is.
import React, { useEffect } from "./react.js";
import { BUILD } from "./config.js";
import { assetUrl, isRemote } from "./runtime.js";
import { hasAdmin } from "./api/client.js";
import { installFeatGateConfig } from "./feat/feat-gate.js";
import { loadFeatConfig } from "./feat/featStore.js";
import { FeatureSlot } from "./feat/FeatureSlot.jsx";
import { useDiscs } from "./store/discsStore.js";
import { navigate, startRouter, useRoute } from "./store/routerStore.js";
import { useSettings } from "./store/settingsStore.js";
import { Icon } from "./ui/Icon.jsx";
import { ConfirmHost } from "./ui/Modal.jsx";
import { Toaster } from "./ui/Toaster.jsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.jsx";
import { Button } from "./ui/primitives.jsx";
import Overview from "./views/Overview.jsx";
import Upload from "./views/Upload.jsx";
import Files from "./views/Files.jsx";
import Discs from "./views/Discs.jsx";
import { Events, Keys, Transfers } from "./views/Admin.jsx";
import Settings from "./views/Settings.jsx";

// static imports only: the remote build stays one file, nothing to fetch lazily
const ROUTES = [
  { path: "/", title: "Overview", icon: "home", view: Overview },
  { path: "/upload", title: "Upload", icon: "upload", view: Upload },
  { path: "/files", title: "Files", icon: "folder", view: Files },
  { path: "/discs", title: "Discs", icon: "cloud", view: Discs },
  { path: "/transfers", title: "Transfers", icon: "transfer", view: Transfers, admin: true },
  { path: "/events", title: "Events", icon: "activity", view: Events, admin: true },
  { path: "/keys", title: "API keys", icon: "key", view: Keys, admin: true },
  { path: "/settings", title: "Settings", icon: "settings", view: Settings },
];

function NavLink({ to, icon, children }) {
  const { path } = useRoute();
  const active = path === to;
  return (
    <a
      href={isRemote() ? "#" : "#" + to}
      className={active ? "da-active" : undefined}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        if (!isRemote()) return; // standalone: the hash link itself navigates
        e.preventDefault();
        navigate(to);
      }}
    >
      <Icon name={icon} size={16} />
      <span>{children}</span>
    </a>
  );
}

function Nav() {
  const admin = hasAdmin();
  const plain = ROUTES.filter((r) => !r.admin);
  const adminRoutes = ROUTES.filter((r) => r.admin);
  return (
    <nav className="da-nav" aria-label="Sections">
      {plain.slice(0, 4).map((r) => (
        <NavLink key={r.path} to={r.path} icon={r.icon}>
          {r.title}
        </NavLink>
      ))}
      {admin && adminRoutes.length > 0 && <div className="da-nav-group">Admin</div>}
      {admin &&
        adminRoutes.map((r) => (
          <NavLink key={r.path} to={r.path} icon={r.icon}>
            {r.title}
          </NavLink>
        ))}
      {plain.slice(4).map((r) => (
        <NavLink key={r.path} to={r.path} icon={r.icon}>
          {r.title}
        </NavLink>
      ))}
    </nav>
  );
}

function NotFound() {
  return (
    <div className="da-empty">
      <div className="da-empty-icon">
        <Icon name="search" size={26} />
      </div>
      <h3>No such page</h3>
      <div className="da-empty-action">
        <Button variant="primary" onClick={() => navigate("/")}>
          Back to overview
        </Button>
      </div>
    </div>
  );
}

function AppShell() {
  const settings = useSettings();
  const route = useRoute();
  const remote = isRemote();
  const discs = useDiscs();

  useEffect(() => {
    startRouter();
    loadFeatConfig();
  }, []);

  // the gate reads its config object live: a server URL changed in Settings applies at once
  useEffect(() => {
    installFeatGateConfig();
  }, [settings.baseUrl]);

  const current = ROUTES.find((r) => r.path === route.path);
  const View = current ? current.view : NotFound;
  const title = current ? current.title : "Not found";

  useEffect(() => {
    if (!remote && typeof document !== "undefined") document.title = "disc — " + title;
  }, [title, remote]);

  const serverTone = discs.error ? "err" : discs.loading && !discs.loadedAt ? "busy" : "ok";
  let serverHost = settings.baseUrl;
  try {
    serverHost = new URL(settings.baseUrl).host;
  } catch {
    /* keep the raw value */
  }

  return (
    <div className={remote ? "disc-app da-remote" : "disc-app da-standalone"} data-theme={settings.theme}>
      {!remote && (
        <aside className="da-sidebar">
          <div className="da-brand">
            <span className="da-brand-logo" aria-hidden="true">
              <Icon name="cloud" size={17} />
            </span>
            <span>disc</span>
            {BUILD.tag && <small>{BUILD.tag}</small>}
          </div>
          <Nav />
          <div className="da-grow" />
          <div className="da-server" title={settings.baseUrl}>
            <i className="da-dot" data-tone={serverTone} aria-hidden="true" />
            <span>{serverHost}</span>
          </div>
        </aside>
      )}

      <header className="da-topbar">
        {remote && (
          <>
            <span className="da-brand da-brand-inline">
              <span className="da-brand-logo" aria-hidden="true">
                <Icon name="cloud" size={15} />
              </span>
            </span>
            <Nav />
          </>
        )}
        <h1>{title}</h1>
        {!remote && (
          // the wake provider, dormant until the gate asks for it; its badge shows here while waking
          <span className="da-feat-init">
            <FeatureSlot slot="app-init" attrs={{ manual: "true", target: settings.baseUrl, project: "disc" }} />
          </span>
        )}
        <span className="da-spacer" />
        {/* the host page owns boot/infra/version slots when this runs as a remote */}
        {!remote && (
          <span className="da-feat-header">
            <FeatureSlot
              slot="app-version"
              attrs={{
                src: assetUrl("version.json"),
                manifest: BUILD.featUrl ? BUILD.featUrl + "/manifest.json" : undefined,
                project: "disc",
                namespace: "web",
              }}
            />
          </span>
        )}
        <span className="da-feat-header">
          <FeatureSlot slot="project-header" attrs={{ project: "disc", namespace: "web", backend: settings.baseUrl }} />
        </span>
      </header>

      {!remote && <FeatureSlot slot="app-infra" />}

      <main className="da-main" key={current ? current.path : "_404"}>
        <ErrorBoundary>
          <View />
        </ErrorBoundary>
      </main>

      <ConfirmHost />
      <Toaster />
    </div>
  );
}

// The boundary wraps the WHOLE shell: a crash in a view would be caught by the
// view's own boundary, but a crash in the shell itself (nav, a feature slot in
// the header) would otherwise unmount the root and leave a blank page.
export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
