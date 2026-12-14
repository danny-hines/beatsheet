# Review hosting providers

The Studio reads the registered providers from the engine. The first is [Cloudflare](cloudflare/README.md). Each provider connects to a site owned by the editor. The site runs independently of the app.

To add a host, implement [HostingProvider](../packages/engine/src/hosting.ts) and register it in `HOSTING_PROVIDERS`. Provide the setup links, endpoint validation, key parameters, viewer URL builder and a client factory. Use the optional `setup` field to show prerequisites, deployment instructions and where to find the site address in both Settings and Export. The factory returns a `ReviewHost` with four operations.

| Operation | Contract |
| --- | --- |
| `check` | Check credentials, protocol and storage without publishing a review. |
| `publish` | Stream the provided file handle, report progress and call `beforeCommit` before making a revision visible. Match the expected previous revision. On failure, keep the previous version accessible and clean up partial uploads. |
| `read` | Return the active revision and feedback across all versions. Keep feedback IDs stable. An optional cursor lets the host report an unchanged inbox. Signal when the link has closed to stop polling after the final import. |
| `remove` | Disable access and remove the video and feedback. Retrying after success should be safe. |

[Publishing](../packages/engine/src/publishing.ts) owns local link history, revision numbers, export offsets and deduplication. Keep credentials out of job output, URLs and project files. Scope stored credentials to the provider and validated origin. The engine can render a temporary H.264 MP4, reuse a completed export job or publish a [verified file chosen in the local picker](../packages/engine/src/review-file.ts). A new revision may only reuse a link on the same host for the same cut and format.

The [Cloudflare client](../packages/engine/src/cloudflare.ts) and its [standalone Worker](cloudflare/worker.ts) are an example. The versioned HTTP protocol is specific to that adapter. Other adapters can use different transports. Run `npm run check` at the repository root for the Studio, engine and host tests. The [publishing integration tests](../packages/engine/test/publishing.test.ts) exercise routes, multipart uploads, feedback, disconnect, recovery and revocation without a live account.
