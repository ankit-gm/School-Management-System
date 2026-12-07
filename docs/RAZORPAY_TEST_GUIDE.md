# End-to-End Razorpay Test-Mode Payment Guide (Local Tunnel + Test Cards)

> **Important:** Live keys (`rzp_live_*`) are explicitly blocked by `RazorpayService`. Only Razorpay **Test Mode** (`rzp_test_*`) is permitted in this phase.

---

## 1. Prerequisites

1. Log in to your **Razorpay Dashboard** and switch the top-bar toggle to **Test Mode**.
2. Generate Test API Keys (`Settings -> API Keys -> Generate Test Key`):
   - `RAZORPAY_KEY_ID=rzp_test_...`
   - `RAZORPAY_KEY_SECRET=...`
3. Generate a separate Webhook Secret (`Settings -> Webhooks -> Add New Webhook`):
   - Use a strong random secret distinct from `RAZORPAY_KEY_SECRET`:
     ```bash
     openssl rand -hex 32
     ```
   - Set `RAZORPAY_WEBHOOK_SECRET=<generated_secret>` in `.env`.

---

## 2. Expose Local API via HTTPS Tunnel

Start your local stack (`pnpm dev` or `docker compose up -d`), then expose port `4000`:

### Option A: Cloudflare Tunnel (no account required)
```bash
cloudflared tunnel --url http://localhost:4000
```

### Option B: ngrok
```bash
ngrok http 4000
```

Copy the public HTTPS URL (e.g., `https://abc123.trycloudflare.com`).

---

## 3. Register Webhook in Razorpay Dashboard (Test Mode)

In **Razorpay Dashboard (Test Mode) -> Settings -> Webhooks -> + Add New Webhook**:
- **Webhook URL:** `https://<your-tunnel-domain>/api/v1/fees/webhooks/razorpay`
- **Secret:** Value of `RAZORPAY_WEBHOOK_SECRET` from `.env`
- **Active Events (check all 5):**
  - `payment.captured`
  - `order.paid`
  - `payment.failed`
  - `order.expired`
  - `refund.processed`

---

## 4. Test Payment Flow & Official Razorpay Test Cards

1. Sign in to `http://localhost:3000/en/login` as `parent@school.local` (`DemoPass!2026`).
2. Navigate to **Fees & Payments** and click **Pay Online (Razorpay Test)** on `INV-2026-0001`.
   - The API creates a Razorpay test order for the **server-computed** remaining balance (`1450000` paise).
3. Complete Razorpay Checkout using Razorpay's official Test Cards (no real money is charged):
   - **Success (Visa Test Card):** `4111 1111 1111 1111` | Expiry: any future date | CVV: `123` | OTP: `123456` (or click **Success** in test bank page)
   - **Success (Mastercard Test Card):** `5555 5555 5555 4444` | Expiry: any future date | CVV: `123`
   - **Failure Simulation:** Click **Failure** on the Razorpay test ACS page to trigger `payment.failed`.
4. Razorpay sends signed webhooks (`X-Razorpay-Signature`, `X-Razorpay-Event-Id`) through the tunnel to `/api/v1/fees/webhooks/razorpay`:
   - `payment.captured` settles the invoice atomically and issues a gapless FY receipt (`RCPT-FY26-27-000001`).
   - Subsequent `order.paid` or duplicate `payment.captured` deliveries return `200 OK` (`ALREADY_PROCESSED`) without double-crediting.
5. Download the PDF receipt from the **Fees & Payments** page.
