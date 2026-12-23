"use client";

import { useActionState, useState } from "react";
import { createApiKeyAction, createWebhookAction, type SecretState } from "@/app/actions/integrations";
import { API_SCOPES, WEBHOOK_EVENTS } from "@/lib/integrations";
import { Icon } from "@/components/icons";

const initial: SecretState = { ok: false };

function CopySecret({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn btn-sm"
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          setCopied(false);
        }
      }}
    >
      <Icon name={copied ? "check" : "file"} /> {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function WebhookCreateForm() {
  const [state, action, pending] = useActionState(createWebhookAction, initial);
  return (
    <form action={action} className="card-body stack-sm">
      <div className="form-grid">
        <div className="field">
          <label htmlFor="webhook-name">Name <span style={{ color: "#dc2626" }}>*</span></label>
          <input id="webhook-name" name="name" required maxLength={120} placeholder="e.g. District event relay" />
        </div>
        <div className="field">
          <label htmlFor="webhook-url">HTTPS endpoint <span style={{ color: "#dc2626" }}>*</span></label>
          <input id="webhook-url" name="url" type="url" required placeholder="https://example.org/schoolink/events" />
          <div className="hint">Public HTTPS only. Local, private and reserved addresses are rejected.</div>
        </div>
      </div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small strong" style={{ marginBottom: 6 }}>Events <span style={{ color: "#dc2626" }}>*</span></legend>
        <div className="grid grid-2" style={{ gap: 6 }}>
          {WEBHOOK_EVENTS.map((event) => (
            <label className="check" key={event.key}>
              <input type="checkbox" name="events" value={event.key} /> {event.label}
            </label>
          ))}
        </div>
      </fieldset>
      {state.error ? <div className="alert alert-danger" role="alert">{state.error}</div> : null}
      {state.secret ? (
        <div className="alert alert-success" role="status">
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>Webhook created. Copy the secret now.</strong>
            <div className="tiny" style={{ marginTop: 4 }}>It is stored only as a hash and cannot be shown again.</div>
            <code style={{ display: "block", overflowWrap: "anywhere", marginTop: 8 }}>{state.secret}</code>
            <div className="row wrap" style={{ marginTop: 8, gap: 6 }}>
              <CopySecret value={state.secret} />
              {state.id ? <a className="btn btn-sm" href={`/integrations/webhooks/${state.id}`}>Open webhook</a> : null}
            </div>
          </div>
        </div>
      ) : null}
      <button className="btn btn-primary" type="submit" disabled={pending}>
        <Icon name="plus" /> {pending ? "Creating…" : "Create webhook"}
      </button>
    </form>
  );
}

export function ApiKeyCreateForm() {
  const [state, action, pending] = useActionState(createApiKeyAction, initial);
  return (
    <form action={action} className="card-body stack-sm">
      <div className="field">
        <label htmlFor="key-label">Key label <span style={{ color: "#dc2626" }}>*</span></label>
        <input id="key-label" name="label" required maxLength={120} placeholder="e.g. District data warehouse" />
      </div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small strong" style={{ marginBottom: 6 }}>Scopes <span style={{ color: "#dc2626" }}>*</span></legend>
        <div className="grid grid-2" style={{ gap: 6 }}>
          {API_SCOPES.map((scope) => (
            <label className="check" key={scope.key}>
              <input type="checkbox" name="scopes" value={scope.key} /> {scope.label}
            </label>
          ))}
        </div>
      </fieldset>
      {state.error ? <div className="alert alert-danger" role="alert">{state.error}</div> : null}
      {state.secret ? (
        <div className="alert alert-success" role="status">
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>API key created. Copy it now.</strong>
            <div className="tiny" style={{ marginTop: 4 }}>Only a hash is stored. This key cannot be shown again.</div>
            <code style={{ display: "block", overflowWrap: "anywhere", marginTop: 8 }}>{state.secret}</code>
            <div className="row wrap" style={{ marginTop: 8, gap: 6 }}>
              <CopySecret value={state.secret} />
              <a className="btn btn-sm" href="/integrations?tab=keys">View keys</a>
            </div>
          </div>
        </div>
      ) : null}
      <button className="btn btn-primary" type="submit" disabled={pending}>
        <Icon name="plus" /> {pending ? "Creating…" : "Create API key"}
      </button>
    </form>
  );
}
