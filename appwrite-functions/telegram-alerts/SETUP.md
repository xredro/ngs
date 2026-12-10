# X-Redro Telegram Alerts Function

Sends Telegram messages to sellers and handles the "Connect Telegram" flow. Deploy it the same way you deployed `subscription-admin`.

## Create the function
1. Appwrite Console -> Functions -> **Create function** -> name **X-Redro Telegram Alerts** (ID: `telegram-alerts`).
2. Runtime: **Node.js 20** (or newer). Connect your GitHub repo (or upload this folder). Root directory: `appwrite-functions/telegram-alerts`. Entrypoint: `src/main.js`. Build command: leave empty (no dependencies).
3. **Settings -> Execute access: add the role `Any`.** This is required: customers (not logged in) trigger order alerts and Telegram calls the webhook. The function checks everything itself (database check for alerts, Telegram secret for the webhook, Appwrite login token for sellers).
4. Settings -> **Timeout**: 30 seconds.
5. **Domains** tab: copy the function's domain (https://....appwrite.run). That is your Function URL.

## Environment variables (Settings -> Environment variables)
| Name | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | token from @BotFather (secret) |
| `TELEGRAM_WEBHOOK_SECRET` | random text, letters/numbers/_/- only (secret) |
| `TELEGRAM_BOT_USERNAME` | bot username without @ |
| `XREDRO_TELEGRAM_API_KEY` | Appwrite API key with scopes documents.read + documents.write (secret) |
| `SITE_URL` | https://xredro.pages.dev |
| `ALLOWED_ORIGINS` | optional, comma list, e.g. https://xredro.pages.dev |
| `NOTIFY_SELLER_ACTIONS` | optional. `true` = also alert the seller about their own cancels and payment records |

`APPWRITE_FUNCTION_API_ENDPOINT` and `APPWRITE_FUNCTION_PROJECT_ID` are supplied by Appwrite. Redeploy after adding variables.

## Tell Telegram where the function is (once)
Open in a browser, with your values filled in:
`https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=<FUNCTION_URL>/telegram&secret_token=<WEBHOOK_SECRET>`
Expect `"ok":true`.
