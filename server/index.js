import { createApp } from "./app.js";
import { defaultDbPath, openDatabase } from "./db.js";
import { resolveUploadDir } from "./documents.js";

const dbPath = process.env.DB_PATH || defaultDbPath();
const db = openDatabase(dbPath);
const allowedOrigins = (process.env.APP_ORIGIN || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = createApp(db, {
  trustProxy: process.env.TRUST_PROXY === "1",
  allowedOrigins,
  uploadDir: resolveUploadDir(dbPath),
  webauthn: {
    rpID: process.env.WEBAUTHN_RP_ID,
    origins: process.env.WEBAUTHN_ORIGINS,
    rpName: process.env.WEBAUTHN_RP_NAME,
  },
});

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
app.listen(port, host, () => {
  console.log(`Airmazterz timesheet listening on http://localhost:${port}`);
});
