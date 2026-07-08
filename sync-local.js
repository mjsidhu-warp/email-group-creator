const { google } = require("googleapis");
const path = require("path");

function colToIndex(col) {
  let index = 0;
  for (const c of col.toUpperCase()) {
    index = index * 26 + c.charCodeAt(0) - 64;
  }
  return index - 1;
}

async function syncGroups() {
  const credentials = require(path.resolve("./service-account.json"));
  const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
  const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
  const DOMAIN = "wearewarp.com";
  const SHEET_NAME = process.env.SHEET_NAME || "Sheet1";
  const dockCol = colToIndex(process.env.COL_DOCK || "A");
  const emailCol = colToIndex(process.env.COL_EMAIL || "D");
  const statusCol = colToIndex(process.env.COL_STATUS || "G");

  // Auth for Sheets
  const sheetsAuth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const sheets = google.sheets({ version: "v4", auth: sheetsAuth });

  // Auth for Admin (impersonating group-bots@wearewarp.com)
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

  // 1. Read the sheet
  console.log("Reading sheet...");
  const sheetRes = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${SHEET_NAME}'`,
  });

  const rows = sheetRes.data.values || [];
  const data = rows.slice(1);

  // 2. Build desired state: { "dock-name": Set<email> }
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

  console.log(`Found ${Object.keys(desiredGroups).length} groups to sync\n`);

  // 3. Sync each group
  for (const [dock, desiredEmails] of Object.entries(desiredGroups)) {
    const groupEmail = `${dock}@${DOMAIN}`;
    console.log(`--- ${groupEmail} (${desiredEmails.size} members) ---`);

    // Ensure group exists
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
          console.log(`  CREATED group`);
        } catch (createErr) {
          console.error(`  FAILED to create: ${createErr.message}`);
          continue;
        }
      } else {
        console.error(`  FAILED to check: ${err.message}`);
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
      if (err.code !== 404) {
        console.error(`  FAILED to list members: ${err.message}`);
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
          console.log(`  + ${email}`);
        } catch (err) {
          console.error(`  FAILED to add ${email}: ${err.message}`);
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
          console.log(`  - ${email}`);
        } catch (err) {
          console.error(`  FAILED to remove ${email}: ${err.message}`);
        }
      }
    }
  }

  console.log("\nDone!");
}

syncGroups().catch(console.error);
