import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { PageHeader, Card, CardHeader, Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { OfflineStatus } from "./OfflineStatus";

export const metadata = { title: "Offline and device status" };

export default async function OfflineCenterPage() {
  const user = await requireUser();
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Device and network"
        title="Offline center"
        subtitle="See what this device can store, review queued Docs drafts, and retry an authorized sync."
        actions={<Link className="btn btn-sm" href="/docs"><Icon name="docs" /> Open Docs</Link>}
      />
      <div className="row wrap mb-3" style={{ gap: 6 }}>
        <Badge tone="blue">Supabase is the source of truth</Badge>
        <Badge>Local drafts stay on this device</Badge>
        <Badge>No authenticated page cache</Badge>
      </div>

      <OfflineStatus serverTime={new Date().toISOString()} />

      <div className="grid grid-2 mt-3">
        <Card>
          <CardHeader title="What works offline" subtitle="Honest device limits" />
          <div className="card-body stack-sm small">
            <p style={{ margin: 0 }}>The public offline page and static app assets load from the service-worker cache.</p>
            <p style={{ margin: 0 }}>Docs keeps the latest unsaved edit in this browser when a save cannot reach Schoolink.</p>
            <p style={{ margin: 0 }}>The offline center can retry that queued draft when the network returns.</p>
          </div>
        </Card>
        <Card>
          <CardHeader title="What does not work offline" subtitle="No false promises" />
          <div className="card-body stack-sm small">
            <p style={{ margin: 0 }}>Sign-in, dashboard data, comments, sharing and file preview need the network.</p>
            <p style={{ margin: 0 }}>There is no cross-device merge or background server sync. A closed browser cannot upload a draft.</p>
            <p style={{ margin: 0 }}>Clearing site data removes local drafts. Export important work before clearing browser storage.</p>
          </div>
        </Card>
      </div>

      <p className="tiny muted mt-3">
        Signed in as {user.name}. Schoolink V1 · Made By Anyel Gonzalez.
      </p>
    </div>
  );
}
