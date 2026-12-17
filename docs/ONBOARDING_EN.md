# School Management System — Onboarding Guide (English)

Welcome to the School Management System portal (`https://<your-school-portal>/en`). The portal supports English (`/en`) and Hindi (`/hi`) via the language switcher on the top navigation bar.

---

## 1. School Administrators & Principals

1. **First Login & Mandatory MFA Setup:**
   - Sign in with the temporary invite link or account credentials provided by IT Operations (never share passwords or TOTP secrets).
   - `SUPER_ADMIN`, `PRINCIPAL`, and `ACCOUNTANT` accounts **must enroll TOTP MFA** (scan the QR code using Google Authenticator, 1Password, or Microsoft Authenticator, and store your 10 one-time backup codes offline in a safe place).
2. **Staff Invites & Role Hygiene:**
   - Invite staff via **Staff Management**; invited users set their own password on `/en/accept-invite`.
   - `SUPER_ADMIN` accounts cannot read student medical notes (`students_sensitive`) or raw `grades` by default; time-bound break-glass access is logged at high severity in **Audit Logs**.
3. **Exam Publication & Approvals:**
   - Teachers enter marks while exams are in `DRAFT`. Review grade distributions and click **Publish** only when ready for parents and students to view report cards.
   - Review pending **Maker-Checker** fee adjustments/waivers above threshold and stage-2 **DPDP Erasure** requests in **Privacy / DSAR** (the second approver must differ from the first reviewer).
4. **Pilot Data Imports:**
   - Always test CSV files with `--dry-run` first, fix any reported validation errors in the generated error JSON, keep the `--rollback-manifest` JSON safely after each live batch, and verify totals in the portal before continuing.

---

## 2. Teachers

1. **Signing In & Daily Attendance:**
   - Open **Attendance**, select your assigned class section (you only see classes assigned to you as Class Teacher or Subject Teacher), mark Present / Absent / Late, and submit. Absentee notifications trigger automatically to linked guardians.
2. **Emergency Student Safety Flag (`healthAlert`):**
   - Check the yellow emergency alert badge on your class roster (e.g., severe allergy / asthma inhaler notice). Full medical notes remain restricted to privacy/authorized administration under DPDP minimization rules.
3. **Timetable & Marks Entry:**
   - Check **Academics / Timetable** for daily periods and approved substitutions.
   - Enter subject marks in **Exams** before the coordinator lock deadline; report cards (English & Devanagari Hindi PDFs) remain hidden from families until the Principal publishes the exam.
4. **Notices to Students & Guardians:**
   - Announcements to your classes route to linked parents/guardians by default and respect guardian opt-out settings for non-mandatory notices.

---

## 3. Parents & Guardians

1. **First Sign-In & Bilingual Portal:**
   - Use your school-registered email and password; switch anytime between **English** and **हिन्दी** at the top right.
2. **Viewing Children's Progress & Attendance:**
   - Open **Students**, **Attendance**, and **Exams** to view only your linked child's timetable, daily attendance status, and published report cards (downloadable bilingual PDF).
3. **Paying School Fees & Downloading Receipts:**
   - Open **Fees**, review line-item invoices, and click **Pay Online** to pay via Razorpay Checkout.
   - Once payment is verified, download your official tax/fee **Receipt PDF** (`RCPT-...`) directly from the invoice page.
4. **Your DPDP Act Privacy Rights:**
   - Open **Privacy** to review or withdraw optional minor-data consents (`CORE_EDUCATION` vs optional communications preferences), submit a **Data Export (DSAR)** request (single-use expiring download after identity re-verification), or submit an **Erasure Request** (note: statutory fee receipts and tax ledgers remain retained as required by Indian law).

---

## 4. Need Help or Want to Report a Security Concern?

- **General Portal Help:** Contact the School Helpdesk / IT Coordinator listed inside your school's welcome email.
- **Data Privacy / Grievance Officer:** Reach out via the Grievance Officer contact shown on the **Privacy** page.
- **Suspected Account Compromise:** Change your password immediately and inform your School Principal + IT Helpdesk so active sessions can be revoked.
