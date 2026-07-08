const { google } = require("googleapis");

function colToIndex(col) {
  let index = 0;
  for (const c of col.toUpperCase()) {
    index = index * 26 + c.charCodeAt(0) - 64;
  }
  return index - 1;
}

module.exports = async (req, res) => {
  if (req.headers["authorization"] !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
    const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
    const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
    const DOMAIN = process.env.DOMAIN || "wearewarp.com";
    const SHEET_NAME = process.env.SHEET_NAME || "Sheet1";
    const dockCol = colToIndex(process.env.COL_DOCK || "A");
    const emailCol = colToIndex(process.env.COL_EMAIL || "D");
    const statusCol = colToIndex(process.env.COL_STATUS || "G");

    const sheetsAuth = new google.auth.GoogleAuth({
      credentials,
      scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
    });
    const sheets = google.sheets({ version: "v4", auth: sheetsAuth });

    const adminAuth = new google.auth.JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: [
        "https://www.googleapis.com/auth/admin.directory.group",
        "https://www.googleapis.com/auth/admin.directory.group.member",
      ],
      subject: ADMIN_EMAIL,
    });
    const admin = google.admin({ version: "directory_v1", auth: adminAuth });

    const sheetRes = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `'${SHEET_NAME}'`,
    });

    const rows = sheetRes.data.values || [];
    const data = rows.slice(1);

    const desiredGroups = {};

    for (const row of data) {
      const dock = (row[dockCol] || "").trim().toLowerCase();
      const email = (row[emailCol] || "").trim().toLowerCase();
      const status = (row[statusCol] || "").trim().toLowerCase();

      if (!dock || !email || status !== "live") continue;

      if (!desiredGroups[dock]) {
        desiredGroups[dock] = new Set();
      }
      desiredGroups[dock].add(email);
    }

    const results = [];

    for (const [dock, desiredEmails] of Object.entries(desiredGroups)) {
      const groupEmail = `${dock}@${DOMAIN}`;
      const groupResult = { group: groupEmail, added: [], removed: [], errors: [] };

      try {
        await admin.groups.get({ groupKey: groupEmail });
      } catch (err) {
        if (err.code === 404) {
          try {
            await admin.groups.insert({
              requestBody: {
                email: groupEmail,
                name: dock.toUpperCase(),
                description: `Auto-managed group for ${dock.toUpperCase()}`,
              },
            });
            groupResult.created = true;
            await new Promise((r) => setTimeout(r, 10000));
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
        if (err.code !== 404) {
          groupResult.errors.push(`Failed to list members: ${err.message}`);
        }
      }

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

    const added = results.reduce((n, r) => n + r.added.length, 0);
    const removed = results.reduce((n, r) => n + r.removed.length, 0);
    const errors = results.reduce((n, r) => n + r.errors.length, 0);
    console.log(`Sync complete: ${results.length} groups, +${added} added, -${removed} removed, ${errors} errors`);
    for (const r of results) {
      if (r.added.length || r.removed.length || r.errors.length) {
        console.log(JSON.stringify(r));
      }
    }

    return res.status(200).json({ success: true, synced: results });
  } catch (err) {
    console.error("Sync failed:", err);
    return res.status(500).json({ error: err.message });
  }
};
