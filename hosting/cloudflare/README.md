# Beatsheet Review for Cloudflare

Deploy once per editor. A Worker serves the player, a private R2 bucket holds the current MP4 for each link, and D1 stores revisions and feedback. The site works while the editor’s computer is off. It runs in **your** Cloudflare account. Check [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) usage there. Larger exports and more viewers can incur charges.

## Set up your review site

**Beatsheet generates the publishing key. Cloudflare gives you the review site URL.** You’ll copy the key into Cloudflare, then bring the URL back to Beatsheet.

Before you start, [enable R2 in your Cloudflare account](https://developers.cloudflare.com/r2/get-started/). You’ll also need a GitHub or GitLab account for the deploy button.

### 1. In the Beatsheet desktop app — generate the key

1. On Beatsheet’s home screen, click the **Settings** sliders beside **New project**. You can also press **⌘,** on Mac or **Ctrl+,** on Windows. Select **Publishing** in the left sidebar.
2. In the **Cloudflare** panel, click **Generate key** beside the empty `PUBLISH_KEY` field, then **Copy key**.
3. Save a backup in your password manager. Anyone with this key can publish, read feedback and delete reviews. You won’t need a Cloudflare API token.
4. **Keep the Beatsheet form open.** Click [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/danny-hines/beatsheet/tree/main/hosting/cloudflare) to continue in your browser.

### 2. In the Cloudflare dashboard — deploy the site

1. Sign in and choose the account where you enabled R2. Connect GitHub or GitLab so Cloudflare can copy the template into your Git account.
2. Give the Worker a unique name. Choose a new D1 database for `DB` and a new **private** R2 bucket for `VIDEO`.
3. Paste the **key you copied from Beatsheet** into the `PUBLISH_KEY` secret. Keep `npm run deploy` as the deploy command so the database migration runs.
4. Deploy the Worker. Once it’s live, copy its production URL, such as `https://beatsheet-review.your-name.workers.dev`. Copy only the address up to `.workers.dev`. A 404 at that address is normal.

**If Cloudflare didn’t ask for the key**, open the deployed Worker in the [Cloudflare dashboard](https://dash.cloudflare.com/). Under **Settings → Variables and Secrets → Add**, choose **Secret**, name it `PUBLISH_KEY`, paste the Beatsheet key and click **Deploy**.

### 3. Back in the Beatsheet desktop app — connect the site

1. Return to the **Settings → Publishing** form you left open. Leave the publishing key in place.
2. Paste the **Worker URL you copied from Cloudflare** into **Review site URL**. Click **Connect**.
3. Look for **Connected** beside **Cloudflare**. Beatsheet checks the key, database and bucket before saving the key in macOS Keychain or Windows Credential Manager.

## Deploy from a checkout or standalone ZIP

This is an alternative to the [Cloudflare deploy button](https://developers.cloudflare.com/workers/platform/deploy-buttons/), which requires a public template repository. If you already connected your site, skip to [Publish and collect feedback](#publish-and-collect-feedback).

**In Beatsheet**, generate and copy the publishing key as in step 1 above. Leave the form open and skip the deploy button.

**In a terminal**, work in a separate copy of this directory with Node.js 24 or later. These commands create resources in your Cloudflare account. Use fresh names if you already have resources with the defaults.

```sh
npm ci
npx wrangler login
npx wrangler d1 create beatsheet-reviews
npx wrangler r2 bucket create beatsheet-review-videos
```

In `wrangler.jsonc`, replace the all-zero `database_id` with the ID returned by the D1 creation command. Check the Worker name, database name and bucket name. Leave the bindings `DB` and `VIDEO` unchanged. Keep the bucket private and the Worker’s `workers.dev` address enabled.

```sh
npm run deploy
npx wrangler secret put PUBLISH_KEY
```

Paste the key generated in Beatsheet at the terminal prompt. Leave it out of the config file, command line and Git. Copy the Worker URL printed by Wrangler.

**Back in Beatsheet**, paste the Worker URL into **Review site URL** and click **Connect**.

## Publish and collect feedback

- In **Beatsheet → Export**, draft or render an **H.264 MP4**. A marked stretch works too. Select **Publish online**, choose a new link or an existing link for this cut and format, and choose an expiry (1–90 days, default 14). Turn off comments and approvals to make it view-only. Choose **Publish & copy link**.
- Anyone who gets the link can watch the export, see the project and cut title and read the current version’s feedback. They can save or forward what they see. Reviewers supply their own names. An approval records feedback, with no identity verification or automatic action on the edit.
- Publishing sends the title, options and finished video. Source files, local paths, the project document, other notes and generation credentials stay on the editor’s computer. The Worker accepts uploads in 8 MiB parts with a limit of 10,000 parts and 2,000 feedback items per link.
- With the project open, Beatsheet checks for new feedback when idle. Use **Export → Sync feedback** to check immediately. Imported notes show the reviewed revision. Their times refer to the original export, including its starting offset. Subsequent timeline edits can move the material under a note. Feedback stays local until you choose to send it to an agent. Replies and resolutions in Beatsheet stay local.
- Updating a link switches all viewers to the new revision on refresh and resets its expiry. The previous video is removed. Older feedback can still sync to the editor. If publication was interrupted, sync to check the active revision before sharing again. An expired link cannot be reused.
- **Revoke** ends access and deletes hosted feedback. Sync first to keep local copies. Disconnecting the provider, closing the app or deleting a project leaves links online. Revoke before deleting the project. A replacement connection can manage older links again if you reconnect their original Worker.
- Access ends at expiry even if housekeeping runs later. The hourly cleanup removes up to ten queued video objects per run, including abandoned uploads after a day. Feedback remains available to the editor for 30 days after expiry, then gets deleted. The desktop keeps its link history under the app’s settings directory, associated with this project folder on this computer. Moving projects to another computer requires setting up new links.

## Updates and removal

Updating Beatsheet does not redeploy your Worker. To update the site, apply the new template code in your own repository or copy, retaining your Worker name, resource bindings and secret. Run `npm ci` and `npm run deploy` or use the connected Cloudflare build. For a lost key, generate a new one, replace the Worker secret, then **Update connection** in Beatsheet. Changing the publishing key leaves existing viewer links active.

To retire the site, sync and revoke active links, disconnect Beatsheet, then remove the dedicated Worker, bucket and database in Cloudflare. Removing just the Worker leaves stored data and disables its cleanup schedule.

## Local development

`npm ci`, `npm run typecheck` and `npx wrangler deploy --dry-run` check this folder in isolation. For a local Worker, put a disposable 64-character lowercase hexadecimal key in an ignored `.dev.vars` file as `PUBLISH_KEY` and run `npm run dev`. This applies migrations locally. The production Studio connector accepts HTTPS Worker addresses only. The full Beatsheet repository runs the Worker and engine integration tests through `npm test` with temporary storage and no live credentials.
