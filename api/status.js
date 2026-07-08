const { google } = require("googleapis");

module.exports = async (req, res) => {
  if (req.headers["authorization"] !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
    const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
    const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
    const DOMAIN = process.env.DOMAIN || "wearewarp.com";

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
      range: "A:G",
    });

    const rows = sheetRes.data.values || [];
    const data = rows.slice(1);

    const desiredGroups = {};
    for (const row of data) {
      const dock = (row[0] || "").trim().toLowerCase();
      const email = (row[3] || "").trim().toLowerCase();
      const status = (row[6] || "").trim().toLowerCase();
      if (!dock || !email || status !== "live") continue;
      if (!desiredGroups[dock]) desiredGroups[dock] = new Set();
      desiredGroups[dock].add(email);
    }

    const groups = [];
    for (const [dock, desiredEmails] of Object.entries(desiredGroups)) {
      const groupEmail = `${dock}@${DOMAIN}`;
      const group = { group: groupEmail, desired: desiredEmails.size, current: 0, missing: [], extra: [], errors: [] };

      const currentEmails = new Set();
      try {
        let pageToken = undefined;
        do {
          const membersRes = await admin.members.list({ groupKey: groupEmail, pageToken });
          for (const m of membersRes.data.members || []) {
            currentEmails.add(m.email.toLowerCase());
          }
          pageToken = membersRes.data.nextPageToken;
        } while (pageToken);
      } catch (err) {
        if (err.code === 404) {
          group.errors.push("Group does not exist");
        } else {
          group.errors.push(err.message);
        }
      }

      group.current = currentEmails.size;
      for (const e of desiredEmails) {
        if (!currentEmails.has(e)) group.missing.push(e);
      }
      for (const e of currentEmails) {
        if (!desiredEmails.has(e)) group.extra.push(e);
      }
      group.inSync = group.missing.length === 0 && group.extra.length === 0;
      groups.push(group);
    }

    const synced = groups.filter(g => g.inSync).length;
    const outOfSync = groups.filter(g => !g.inSync).length;

    return res.status(200).json({
      timestamp: new Date().toISOString(),
      totalGroups: groups.length,
      inSync: synced,
      outOfSync,
      groups: groups.filter(g => !g.inSync || g.errors.length > 0),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
