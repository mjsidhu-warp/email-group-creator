# Google Groups Sync

Automatically syncs Google Groups membership from a Google Sheet. Runs every 15 minutes on Vercel Cron.

## How it works

1. Reads the Google Sheet with Dock, Email, and Status columns
2. For each Dock, builds a group `dock-name@wearewarp.com`
3. Adds members with "Live" status, removes those without
4. Creates the group if it doesn't exist yet

## Setup

### 1. Share the Google Sheet

Share your Google Sheet with the service account email as a **Viewer**:
```
xdock-management@buoyant-aileron-500318-u7.iam.gserviceaccount.com
```

### 2. Get the Spreadsheet ID

From the sheet URL: `https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit`

### 3. Set environment variables in Vercel

Go to your Vercel project → Settings → Environment Variables:

| Variable | Value |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_KEY` | Paste the entire JSON key file contents |
| `GOOGLE_ADMIN_EMAIL` | `group-bots@wearewarp.com` |
| `SPREADSHEET_ID` | The ID from your sheet URL |
| `CRON_SECRET` | Any random string (Vercel sends this to authenticate cron calls) |
| `DOMAIN` | `wearewarp.com` |

### 4. Deploy

```bash
vercel --prod
```

### 5. Test manually

```bash
curl -H "Authorization: Bearer YOUR_CRON_SECRET" https://your-app.vercel.app/api/sync-groups
```

## Notes

- Runs every 15 minutes (configurable in vercel.json)
- Only syncs rows where Status = "Live"
- Automatically creates groups that don't exist yet
- Vercel Pro plan required for cron intervals under 1 day
