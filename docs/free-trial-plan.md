# Free trial: try Quick Build before signing up

Status: in progress on branch `free-trial` (decisions made 2026-12-16).

| Phase | State |
|---|---|
| 1. Haiku eval | Done, live in production |
| 2. Database | Migration applied to the hosted database 2026-12-17 (as `add_free_trial`); RLS on, nightly purge scheduled with pg_cron |
| 3. Guest parse | `trial-parse` deployed and tested live (Haiku, ~3s). **Fails closed until `TURNSTILE_SECRET_KEY` is set** |
| 4. Email gate | `trial-request-export`, `trial-verify-email` deployed; verify step tested live. The real email send (Resend) has not been exercised |
| 5. Front end | First slice built: `/try` (upload, review/edit, email step, one free download in PowerPoint, PDF or ProPresenter) and `/trial/verify`. Checked in a browser with a seeded deck; the upload path has not run against a deployed `trial-parse`. Landing page now links to `/try` (hero button, pricing note) and copy lists PDF as an export. Not yet: Turnstile site key (`VITE_TURNSTILE_SITE_KEY`), slide preview |
| 6. Claim on signup | Built: signup pre-fills the confirmed email from browser storage (never the URL); first dashboard load saves the deck to the account and calls `trial-claim` (deployed). Only works in the same browser |
| 7. Abuse/cost controls | Limits and daily budget are in `trial-parse`; alerts and admin view not started |
| 8. Copy and policy | Done as drafts: landing/pricing copy, Privacy Policy (trial section, AWS Bedrock named), Terms. Needs legal review |

## Goal

A visitor drops in their own manuscript, with no signup, and sees and edits the full deck. They get one free download (PowerPoint, PDF or ProPresenter) after verifying an email address. If they sign up afterwards, the verified email carries into signup and the deck lands in their account.

The cost to you is one parse per trial (a few cents). Value is not gated during the try; only the keepable deck is.

## Design rules

1. **No friction until export.** Upload, parse, review and editing need no account and no email.
2. **Cost limits are invisible to normal visitors.** Bot check, per-device/IP limit, daily budget, document length cap.
3. **Soft gate (decided).** The visitor holds the full deck in the browser, and the Export button asks for a verified email. Export is built in the browser (`src/lib/export-pptx.ts`), so a technically determined person could bypass the button. That is accepted: the cost is a few cents and the gate exists to capture a verified lead and nudge conversion, not to be unbreakable. A hard gate (server withholds the deck until verified) was considered and rejected as too heavy.
4. **Never put the email in a URL.** Hand-offs use an opaque, short-lived token.
5. **Do not rely on cookies alone.** A refresh or incognito window resets them. Counts live on the server.

## Phase 0: Decisions to make before building

| Decision | Options | Default in this plan |
|---|---|---|
| Model for trials | Haiku or Sonnet | **Decided: Haiku 4.5** (live in production; Haiku 5.5 is blocked on the AWS account) |
| Preview size | First point only, or whole outline with slide text hidden | **Decided: no preview limit.** Full deck is viewable and editable |
| Free deck formats | PPTX only, or all three | **Decided: all three** (PowerPoint, PDF, ProPresenter). Originally PPTX only; changed by the user on 2026-12-16 |
| File types for trials | docx only, or docx + PDF | **Decided: docx and PDF**, 10 MB cap as in the paid app (a PDF parse measured about 2 cents on Haiku) |
| Marketing consent | Checkbox at email step | Open: unticked checkbox at the email step |
| Trial deck lifetime | 24h to 7 days | Open: 7 days |
| Daily budget cap | Dollar amount | Open: suggest $10/day (about 500 parses on Haiku 4.5) |
| Gate strictness | Soft or hard | **Decided: soft** (see design rule 3) |

## Phase 1: Measure Haiku against the eval (done)

Done 2026-12-16. Haiku 4.5 matched Sonnet 4.6 on the 17-fixture eval (97.6% point recall, 100% precision, 0 false points/refs) after a code guard against full-sentence subpoints. It is live in production and a real sermon parsed correctly. Haiku 5.5 / Sonnet 5.5 are blocked on the AWS account (403 "not available for this account"); revisit once AWS Support unblocks them.

## Phase 2: Database

New migration in `supabase/migrations/` (follow the naming of the existing ones):

- `trial_sessions`: id, token_hash, ip_hash, device_hash, created_at, parse_id, status (`parsed`, `email_verified`, `released`, `claimed`, `expired`), expires_at.
- `trial_emails`: normalized_email (unique), verified_at, session_id, marketing_consent, consent_at, claimed_user_id (nullable).
- `trial_parses`: id, session_id, parsed_structure and form_data (the full result), expires_at. As with `quick_build_parses`, do not store the manuscript text itself.
- `trial_budget`: day, parses_used, cap. Or compute from `trial_sessions`.
- RLS: all tables service-role only. No client reads.
- Daily cleanup: extend the pattern in `cleanup-pending-signups` to delete expired rows.

## Phase 3: Guest parse (server)

New edge function `trial-parse` (do not loosen `parse-sermon-manuscript`, which stays account-only):

1. Verify the Turnstile token (Cloudflare secret).
2. Check limits: per-IP-hash and per-device-hash count in the last 24h, global daily budget, document length cap, docx only. Reject early with a plain message.
3. Call `parseManuscriptWithClaude` from `claudeParser.ts` with the trial model. This needs a small change: accept a `modelId` option instead of reading only the module-level `BEDROCK_MODEL_ID`. No per-user hints.
4. Run the same pipeline as `parse-sermon-manuscript/index.ts`: reference backstop, `pullVersesFromManuscript`, public-domain lookup, `buildSermon`. The cleanest route is to extract that shared middle section into a function both edge functions call.
5. Store the full result in `trial_parses`. Count the trial only after the parse succeeds.
6. Return the full result (soft gate) plus an opaque `trial_token`. The server also keeps the result in `trial_parses` so it can be claimed on signup.

Note: the lookup step in `index.ts` calls `validateReferences` with the caller's `authHeader`. Guests have none, so use the service-role path or a guest-safe call, and keep `publicDomainOnly: true`.

## Phase 4: Email gate for export

New edge functions:

- `trial-request-export`: takes `trial_token` and an email. Normalizes it (lowercase, strip Gmail dots and `+` aliases), blocks disposable domains, rejects emails already used for a trial or already tied to an account (send those to login), then sends a verification link. The link carries a one-time token, not the email.
- `trial-verify-email`: marks the email verified and records one export grant for that session. Returns a signed grant the page uses to enable the downloads.

Rules: one grant per normalized email, and also one per IP/device hash in 24h, so a new address on the same device still counts. The grant covers all three formats (PowerPoint, PDF, ProPresenter). Changed 2026-12-16 from PowerPoint only.

## Phase 5: Front end

- Landing page: entry point to the guest builder. Reuse `QuickBuildUploadCard.tsx` and `QUICK_BUILD_STEPS`. Recover useful UI from git history (`402d39c` "Add GetStartedModal and guest checkout"; removed in `6742f74`), not the old paywall logic.
- Guest review screen: the Sermon Review components working on the in-memory deck (view and edit, nothing saved to an account). No account routes (`/create`, `/dashboard`) are touched, since they stay behind `ProtectedRoute`.
- Email step: shown when the visitor clicks Export. Email field, consent checkbox, "check your inbox" state, then the chosen export (PowerPoint, PDF or ProPresenter) runs in the browser once the grant is valid.
- Closing slide on the free export ("Made with SermonSlidePro"): optional, your call.

## Phase 6: Claim on signup

How signup works today (`src/pages/SignUp.tsx`): `supabase.auth.signUp`, then a confirmation email, then Stripe checkout via `create-signup-checkout`. There is already an `isEmailLocked` path for invites.

- After the free export, a button goes to `/signup?trial=<opaque token>`.
- `SignUp.tsx` exchanges the token on the server (new `trial-claim-lookup` function), fills the email, and locks it using the existing `isEmailLocked` behavior.
- Skipping the confirmation email is the only step that touches auth security, so decide it deliberately. Options: (a) keep the confirmation email, simplest and safest; (b) create the user server-side with `email_confirm: true`, as `confirm-email-change` already does for verified changes. Take (a) first, move to (b) only once the flow works and you are comfortable with it.
- After checkout completes, a small server step copies the held deck into the new account's sermons and sets `claimed_user_id`.
- If the email already has an account: send to login, attach the deck after sign-in.

## Phase 7: Abuse and cost controls

- Turnstile on `trial-parse` and `trial-request-export`.
- Daily budget switch: when the cap is reached, the trial shows a friendly "back tomorrow" message and the landing page falls back to the demo or a signup button.
- Alert (email or Slack) at 50% and 100% of the daily budget.
- Admin view: trials started, parsed, emailed, exported, claimed, converted. This is how you learn whether the trial pays for itself. Extend the existing admin pages rather than adding a new tool.

## Phase 8: Copy and policy

- Landing page: wording like "See your sermon become slides". Avoid advertising "free" in a way that conflicts with your last landing-page commit; this is your call.
- `PrivacyPolicy.tsx`: mention trial manuscripts, how long they are held, and that the manuscript text is not kept.
- Pricing page mentions "AI Quick Builder": keep consistent with whatever model you ship.

## Testing

- Unit tests for email normalization and the disposable-domain block.
- Edge function tests for limits (per-IP, per-device, daily budget), mirroring the existing `*_test.ts` files.
- A manual run of the whole journey in the browser against a local dev server and a test Stripe account. Use only test card numbers and your own test accounts.

## Order of work

1. Phase 1 (eval) and Phase 0 decisions, in parallel.
2. Phase 2 (migration) and Phase 3 (guest parse).
3. Phase 4 (email gate) and Phase 5 (front end).
4. Phase 6 (claim on signup).
5. Phase 7 and 8 before launch.

## Fallbacks kept in the back pocket

- **Interactive demo with a canned sample sermon.** Zero cost, no backend. Can ship before any of the above and stay as the fallback if the daily budget is reached.
- **Deterministic template parser** (no AI). Would remove the cost entirely and could power the demo with a real parse of the sample.


## Update 2026-12-17: single plan and trial offer

- **One plan for new customers:** Sermon Slide Pro, $390/year or $39/month, unlimited users and campuses, Quick Build fair use 200/month. Annual is shown first. Core ($19/$190) and Team ($49/$490) stay for existing subscribers only.
- **Stripe (live):** product `prod_Vp7Oty6rdtBKX4`; prices monthly `price_1UnTA1P2Yr0z0IcsHwOOOepE`, annual `price_1UnTA2P2Yr0z0Icsu5AUmmAu`; coupon `TRIAL_FIRST_YEAR_25` (25% off, once).
- **Database:** new prices map to the existing `team` tier. Campus cap raised 5 to 100 (migration `raise_campus_cap`, applied).
- **Trial offer:** after the free download, `/try` shows 25% off the first year of the annual plan for 48 hours. `create-signup-checkout` verifies the trial token and download time on the server before applying the coupon. Verified live: annual with a token is $292.50; annual without is $390; monthly is never discounted.
- **Deployed:** stripe-webhook, check-subscription, customer-portal, create-checkout, create-signup-checkout, admin-api. NOT deployed: parse-sermon-manuscript (still old code; the 200/month team limit and the shared pipeline go out with the merge).
