# Store privacy answers: changes for Saker Pro, built-in AI and the weather proxy

As of November 15, 2026, branch `claude/web-pro-legal`. This is a draft for the owner, who enters the answers
by hand in Play Console (App content > Data safety) and App Store Connect (App Privacy). Nothing here has been
submitted. Change the answers on the day Saker Pro goes on sale, together with the privacy policy, terms and refund
page in this branch.

The full current answers live in the app repo at `docs/release/STORE_PRIVACY_ANSWERS.md` (sakerpro-android, last
built on `ef2d699`). This file lists only what changes. The consoles' own definitions take priority over this
draft; re-read each question while entering it.

Sources:

- Purchases: sakerpro-android ADR-0009, and `docs/release/BILLING_RUNBOOK.md` on `claude/pro-entitlements` (PR #147).
- Built-in AI: `docs/release/HOSTED_AI_RUNBOOK.md` and `server/saker-api/src/hosted-ai.ts` on
  `claude/hosted-ai-route` (PR #149).
- Weather: `docs/release/WEATHER_PROXY_RUNBOOK.md` on `claude/weather-proxy`.

## Purchases on saker.fit

Saker Pro can also be bought on saker.fit/pro (RevenueCat Web Billing, Stripe as payment processor). That purchase
happens on the website, not in the app, so it does not change the app's Data safety or App Privacy answers below.
It is covered by the website's privacy policy instead: the buyer enters their email address and card details on
the checkout page, Stripe processes the card (Saker and RevenueCat never receive card numbers), and RevenueCat
receives the Saker account id and Stripe's purchase records. Saker handles refunds for saker.fit purchases; Apple
and Google handle refunds for store purchases. Deleting the Saker account does not cancel a subscription.

These stay as they are:

- the conservative rule that public services (Open Food Facts, Nominatim, OpenWeatherMap) count as third parties;
- "Tracking: No";
- "no ads".

## What changed, in one place

| Feature | Data that newly leaves the device | Who receives it | Kept by Saker |
| --- | --- | --- | --- |
| Saker Pro purchase | Saker account UUID (as RevenueCat `app_user_id`) and the store's purchase records: transaction ids, product, dates, trial and renewal state, price and country. RevenueCat's SDK also sends device type, OS and app version. | Apple or Google (payment), RevenueCat (service provider), the Saker API (webhook) | `private.entitlements`: active flag, product, store, period type, expiry, grace, `sha256:` of the original transaction id. No receipts, tokens or emails. Deleted with the account. |
| Built-in AI | Prompts and conversation, Saker data the assistant reads (per consent), typed or dictated food text, food photos (resized, EXIF stripped on device) | The Saker API, then Anthropic (service provider) | No content. Ledger rows: account, month, model, request count, token counts and fee (13 months; daily totals 35 days). |
| Weather proxy | Profile coordinates (as before), now sent to the Saker API, which rounds them to 2 decimals (about 1 km) | The Saker API, then Apple WeatherKit (first) or OpenWeatherMap (fallback), without account or IP | In-memory cache keyed by the rounded place, not the account: 30 minutes fresh, at most 6 hours stale. Not logged. |

## Google Play: Data safety

### Overview questions

| Question | Answer now | Answer at Pro launch |
| --- | --- | --- |
| Is all user data encrypted in transit? | Yes | Yes. Add `api.saker.fit`, RevenueCat, Anthropic (through the Saker API) and Apple WeatherKit (through the Saker API) to the evidence: all HTTPS. |
| Ways to request deletion | App and web | Unchanged. Entitlement and AI-ledger rows cascade from `auth.users`. Deleting the account does not cancel a store subscription; the privacy policy and terms say so. |

### Data types that change

"Shared" stays **No** wherever the recipient is a service provider acting for Saker: RevenueCat, Anthropic and the
Saker API. Play does not count transfers to service providers as sharing.

| Play category > type | Was | Becomes | Purposes | Notes |
| --- | --- | --- | --- | --- |
| Financial info > Purchase history | No | **Collected: Yes. Shared: No. Ephemeral: No. Optional.** | App functionality, Account management | The RevenueCat SDK and webhook, and the server's entitlement record. |
| Financial info > Credit or debit card number, Other financial info | No | No | — | Google Play Billing takes the payment; neither Saker nor RevenueCat receives card data. |
| Personal info > User IDs | Collected | Collected (unchanged). Add "sent to RevenueCat as the app user id" to the internal notes. | Add Account management if not already ticked | Service provider, so Shared stays No. |
| Health and fitness > Health info, Fitness info | Collected | Collected (unchanged) | Unchanged | The built-in AI sends these to Anthropic only when the assistant reads them, under the consent sheet. Saker keeps no copy of the request. |
| Photos and videos > Photos | Collected | Collected (unchanged) | Unchanged | Food photos for the built-in AI are now also sent off the device. Saker does not store them. |
| App activity > Other user-generated content | Collected | Collected (unchanged) | Unchanged | Add AI prompts and food descriptions to the notes. |
| App activity > Other actions | No | **Collected: Yes. Shared: No. Ephemeral: No. Optional.** | App functionality, Fraud prevention, security and compliance | Per-account AI request and token counts, used to enforce the allowance. |
| Location > Approximate location | Collected; Shared Yes (Nominatim, OpenWeatherMap) | Collected; **Shared Yes (Nominatim, OpenWeatherMap, Apple WeatherKit)** | App functionality | The proxy rounds coordinates before WeatherKit or OpenWeatherMap sees them. It is a third party under this file's conservative rule. |
| Audio | No | No | — | Dictation audio goes only to the platform speech recognizer, never to Saker or Anthropic. |
| Device or other IDs | No | **Owner to verify.** No, unless the RevenueCat SDK version shipped collects an advertising or device id. Saker does not call RevenueCat's attribution APIs. | — | Check RevenueCat's own Data safety guide for the exact SDK version. |

## App Store Connect: App Privacy

All new types: **Linked to the user: Yes. Used for tracking: No.**

| Apple category > type | Was | Becomes | Purposes | Notes |
| --- | --- | --- | --- | --- |
| Purchases > Purchase History | No | **Yes** | App Functionality | RevenueCat and the server's entitlement record. |
| Financial Info > Payment Info | No | No | — | StoreKit takes the payment. |
| Usage Data > Other Usage Data | No | **Yes** | App Functionality | AI request and token counts per account, kept for the allowance. |
| User Content > Photos or Videos | Yes | Yes (unchanged) | Unchanged | Food photos sent to Anthropic for the built-in AI. Anthropic may keep a flagged request for up to 2 years, so this is declared rather than treated as real-time-only processing. |
| User Content > Other User Content | Yes | Yes (unchanged) | Unchanged | Add AI prompts and food descriptions. |
| Health & Fitness > Health, Fitness | Yes | Yes (unchanged) | Unchanged | As above. |
| Location > Coarse Location | Yes | Yes (unchanged) | App Functionality | Add Apple Weather to the notes. |
| Identifiers > User ID | Yes | Yes (unchanged) | Add App Functionality for purchases | The app user id that RevenueCat receives. |
| Identifiers > Device ID | No | **Owner to verify** against RevenueCat's App Privacy guide for the shipped iOS SDK | — | — |

Privacy manifest (`PrivacyInfo.xcprivacy`):

- Add `NSPrivacyCollectedDataTypePurchaseHistory` and `NSPrivacyCollectedDataTypeOtherUsageData` (linked, not
  tracking, App Functionality) to the app's own manifest.
- The RevenueCat SDK ships its own manifest. Check Xcode's privacy report after archiving.

## Other console items for the launch day

- **App Store**, auto-renewable subscriptions:
  - Put the Terms of Use link (`https://saker.fit/terms-of-service`, or Apple's standard EULA) and the privacy
    policy link in the app description or EULA field.
  - Show price, period and trial terms in the purchase screen, as guideline 3.1.2 requires.
- **Google Play**: the subscription purchase screen must state the price, the billing period and the trial
  conversion, as Play's subscriptions policy requires. No Data safety question covers this; it is a store review
  item.
- Both reviewer notes (sakerpro-android `docs/release/STORE_REVIEWER_NOTES_DRAFT.md`):
  - Add a Pro test account, or explain that sandbox testers can buy.
  - State that BYOK and Connect AI stay free.
- Remove Auth0 from both answer sets and from the privacy policy when it retires (around December 7, 2026). It is
  website-only and not in the app's answers today.

## Owner to confirm before entering

1. **Anthropic's terms.** Confirm the retention and training statements against the Commercial Terms and the
   commercial data retention article for the organization that owns the key (HOSTED_AI_RUNBOOK.md, "Owner to
   confirm"). The privacy policy repeats them as of November 15, 2026.
2. **RevenueCat's SDK data.** Confirm the fields its SDK and webhooks receive (price, country, device type, OS, app
   version), and the Device ID answers above, from RevenueCat's own store-privacy guides.
3. **Google Play Billing.** Confirm that the Purchase history answer matches Play's current guidance on data
   handled by Google Play's billing system and passed to the developer.
4. **Weather.** The weather answers apply once `SAKER_WEATHER_PROXY_ENABLED=true` and the app is built with
   `SAKER_WEATHER_PROXY=true`. Until then, Apple WeatherKit receives nothing.
