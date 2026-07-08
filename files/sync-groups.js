const { google } = require("googleapis");

module.exports = async (req, res) => {
  // Verify request is from Vercel Cron
  if (req.headers["authorization"] !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
    const ADMIN_EMAIL = process.env.GOOGLE_ADMIN_EMAIL; // group-bots@wearewarp.com
    const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
    const DOMAIN = process.env.DOMAIN || "wearewarp.com";

    // Auth for Sheets (service account shared on the sheet, no impersonation needed)
    const sheetsAuth = new google.auth.GoogleAuth({
      credentials,
      scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
    });
    const sheets = google.sheets({ version: "v4", auth: sheetsAuth });

    // Auth for Admin (impersonating group-bots@wearewarp.com)
    const adminAuth = new google.auth.GoogleAuth({
      credentials,
      scopes: [
        "https://www.googleapis.com/auth/admin.directory.group",
        "https://www.googleapis.com/auth/admin.directory.group.member",
      ],
      clientOptions: { subject: ADMIN_EMAIL },
    });
    const admin = google.admin({ version: "directory_v1", auth: adminAuth });

    // 1. Read the sheet
    const sheetRes = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: "A:G", // Dock, Company, POC Name, Email, Phone, Type, Status
    });

    const rows = sheetRes.data.values || [];
    const header = rows[0];
    const data = rows.slice(1);

    // 2. Build desired state: { "dock-name": Set<email> }
    const desiredGroups = {};

    for (const row of data) {
      const dock = (row[0] || "").trim().toLowerCase();
      const email = (row[3] || "").trim().toLowerCase();
      const status = (row[6] || "").trim().toLowerCase();

      if (!dock || !email || status !== "live") continue;

      if (!desiredGroups[dock]) {
        desiredGroups[dock] = new Set();
      }
      desiredGroups[dock].add(email);
    }

    const results = [];

    // 3. Sync each group
    for (const [dock, desiredEmails] of Object.entries(desiredGroups)) {
      const groupEmail = `${dock}@${DOMAIN}`;
      const groupResult = { group: groupEmail, added: [], removed: [], errors: [] };

      // Ensure group exists
      try {
        await admin.groups.get({ groupKey: groupEmail });
      } catch (err) {
        if (err.code === 404) {
          // Create the group
          try {
            await admin.groups.insert({
              requestBody: {
                email: groupEmail,
                name: dock.toUpperCase(),
                description: `Auto-managed group for ${dock.toUpperCase()}`,
              },
            });
            groupResult.created = true;
          } catch (createErr) {
            groupResult.errors.push(`Failed to create group: ${createErr.message}`);
            results.push(groupResult);
            continue;
          }
        } else {
          groupResult.errors.push(`Failed to check group: ${err.message}`);
          results.push(groupResult);
          continue;
        }
      }

      // Get current members
      const currentEmails = new Set();
      try {
        let pageToken = undefined;
        do {
          const membersRes = await admin.members.list({
            groupKey: groupEmail,
            pageToken,
          });
          for (const m of membersRes.data.members || []) {
            currentEmails.add(m.email.toLowerCase());
          }
          pageToken = membersRes.data.nextPageToken;
        } while (pageToken);
      } catch (err) {
        // Group might be empty (404 on members)
        if (err.code !== 404) {
          groupResult.errors.push(`Failed to list members: ${err.message}`);
        }
      }

      // Add missing members
      for (const email of desiredEmails) {
        if (!currentEmails.has(email)) {
          try {
            await admin.members.insert({
              groupKey: groupEmail,
              requestBody: { email, role: "MEMBER" },
            });
            groupResult.added.push(email);
          } catch (err) {
            groupResult.errors.push(`Failed to add ${email}: ${err.message}`);
          }
        }
      }

      // Remove stale members
      for (const email of currentEmails) {
        if (!desiredEmails.has(email)) {
          try {
            await admin.members.delete({
              groupKey: groupEmail,
              memberKey: email,
            });
            groupResult.removed.push(email);
          } catch (err) {
            groupResult.errors.push(`Failed to remove ${email}: ${err.message}`);
          }
        }
      }

      results.push(groupResult);
    }

    return res.status(200).json({ success: true, synced: results });
  } catch (err) {
    console.error("Sync failed:", err);
    return res.status(500).json({ error: err.message });
  }
};
