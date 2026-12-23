// Schoolink is a fully dynamic, cookie-authenticated app. A persistent ISR/R2
// route cache can serve HTML and server-action IDs from an earlier build, so
// this deployment deliberately uses OpenNext's no-op cache.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Keep the default Cloudflare config. OpenNext controls minification in its
// build CLI, not through an `open-next.config.ts` `default.minify` key.
export default defineCloudflareConfig({});
