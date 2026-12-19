import { useEffect, useState } from "react";
import { embeddingRefused } from "../lib/browser";
import { DASHBOARD_SANDBOX, HIBOX_PROVIDER, hiboxDashboard } from "../lib/hibox";
import { openExternal } from "../lib/open";
import { rpc } from "../lib/rpc";
import type { ModelProviderListResponse } from "../protocol/v2/ModelProviderListResponse";
import { Icon } from "./Icon";

/**
 * The HiBox dashboard, shown inside the app: accounts, a key per tool with its limits, models,
 * usage and settings. The address is the one of the `hibox` provider; the dashboard signs in
 * with its management key by itself, the app holds no key.
 */
export function HiboxPage() {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    rpc.request<ModelProviderListResponse>("modelProvider/list", {}).then(
      (r) => live && setUrl(hiboxDashboard(r.data)),
      (e) => live && (setError(String(e?.message ?? e)), setUrl(null)),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!url) return;
    let live = true;
    embeddingRefused(url).then((no) => live && setRefused(no));
    return () => {
      live = false;
    };
  }, [url]);

  if (url === undefined) return <div className="muted small hibox-note">Loading…</div>;
  if (!url) {
    return (
      <div className="empty small">
        <Icon name="server" size={22} />
        {error ? (
          <span className="error">{error}</span>
        ) : (
          <span>
            No provider named <span className="mono">{HIBOX_PROVIDER}</span> with an http(s) address. Add one with{" "}
            <span className="mono">/provider</span> in the hcodex terminal app.
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="hibox">
      <div className="hibox-bar">
        <span className="mono small hibox-url grow" title="The dashboard signs in by itself and keeps its key; the app stores none.">
          {url}
        </span>
        <button className="icon-btn" onClick={() => openExternal(url)} title="Open in the system browser" aria-label="Open the dashboard in the system browser">
          <Icon name="external" size={14} />
        </button>
      </div>
      {loading && !refused && <div className="browser-progress hibox-progress" />}
      {refused ? (
        <div className="empty small">
          <Icon name="globe" size={22} />
          <span>This HiBox does not allow its dashboard to be shown inside another app.</span>
          <button onClick={() => openExternal(url)}>Open in the system browser</button>
        </div>
      ) : (
        <iframe
          className="browser-frame"
          src={url}
          title="HiBox dashboard"
          sandbox={DASHBOARD_SANDBOX}
          allow="clipboard-write"
          referrerPolicy="no-referrer"
          onLoad={() => setLoading(false)}
        />
      )}
    </div>
  );
}
