# Marib Directory Import

استيراد مشروع دليل مأرب التجاري والخدمي من مستودع GitHub".

**Live app**: https://worker.zeedfawaz75.workers.dev

## Production deployment

The production application is hosted on Cloudflare Workers. Changes pushed to
the GitHub `master` branch are deployed through the connected Cloudflare build.

## Offline/PWA behavior

The installed app caches its public app shell, same-origin build assets, icons,
and a plain offline fallback page. API and Supabase responses are never handled
by the service-worker cache. IndexedDB stores only validated public approved-shop
and category data plus local favorites; public browse data expires after 30 days.
Offline shop URLs fall back to the cached app shell and resolve shop details from
approved local data when available. WhatsApp, rating/comment submissions, and
shop creation or image uploads are blocked offline with a clear toast.
Login, account creation, and password recovery are also blocked offline before
their authentication requests are sent.
The connectivity indicator stays in the page layout rather than overlaying controls,
and waiting views use compact skeletons instead of blocking loading screens.
The localStorage fallback uses the same restricted data keys. Favorite changes
made offline are queued for the signed-in user's next verified connection.
Signing out removes that account's local favorites, pending changes, and local
notifications. Admin data and moderation permissions are never taken from an
offline cache, and no database migration is needed for this feature.

### Sector management

When the `categories` table is empty, the homepage and admin dashboard both use
the bundled sector and subsection list. The first intentional admin save or
the first delete that passes the shop-link check seeds that list with its
existing IDs before applying the change, keeping shop-to-category links intact;
merely opening either page does not write to the database. After that, the
database list is the shared source for the homepage, shop forms, and admin
dashboard.

Sector background images require applying
`supabase/migrations/20261202015500_add_category_sector_images.sql` to Supabase.
The migration adds a nullable image URL column, a public-read/admin-write image
bucket, and a database guard against deleting categories linked to shops. It does
not modify existing category or shop data; until applied, category text management
continues using the existing schema, while image uploads remain unavailable.

### Security event alerts

Apply the SQL migration in `supabase/migrations/20261126050000_security_event_alerts.sql`
to the production Supabase project (for example, with `supabase db push` or the
Supabase SQL Editor). It creates a protected `security_events` table and a
service-role-only recording function. Public roles and the app's service-role
client cannot directly read or write these records. Historical `auth_attempts`
rows are retained but no longer accessible to app roles; the migration does not
delete user data.

The server records missing/invalid authentication and denied admin-role checks.
Browser login failures are labeled as unverified client reports; they contain no
phone, email, password, token, or request body and are not used to block sign-ins.
Events are grouped by a keyed HMAC of Cloudflare's `cf-connecting-ip` header;
the raw address is never stored. Each source/event pair is capped at 20 records
per minute. After 5 matching server events or 8 unverified login-failure reports
from the same source within 10 minutes, the server sends a minimal JSON alert if
configured. Set `SECURITY_ALERT_WEBHOOK_URL` in Cloudflare Worker secrets or
variables; optionally set `SECURITY_ALERT_WEBHOOK_SECRET` for the Bearer header
and `SECURITY_EVENT_HASH_SECRET` as the HMAC key (it falls back to the
server-only Supabase service-role key). The webhook is HTTPS-only, disallows
redirects, and has a 4-second timeout. Database logging continues if the webhook
is unset or unavailable.

To check the deployment, apply the migration, configure the optional Worker
variables, then exercise a protected server action without authentication and
with a valid non-admin session. Verify rows using the Supabase SQL Editor as an
administrator, for example:

```sql
SELECT event_type, source, source_hash, actor_user_id, created_at
FROM public.security_events
ORDER BY created_at DESC
LIMIT 20;
```

To check login alert delivery, use a test account and submit an incorrect
password eight times within ten minutes from the same network, then inspect the
configured webhook receiver. Do not use real passwords or contact details as
test data. Supabase Auth's own rate limits remain the authoritative control for
authentication requests; client-reported failures are telemetry, not proof.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
