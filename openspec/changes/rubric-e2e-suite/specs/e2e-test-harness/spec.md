# Spec Delta

## Purpose

Lets the real RSVP agent and dashboard run end to end on a developer machine with no database server, no Gemini account and no email provider, while guaranteeing these seams change nothing in production.

## ADDED Requirements

### Requirement: In-process database option
When `DB_DRIVER=pglite` is set, the app SHALL store all data in an in-process Postgres-compatible database instead of Neon, with the same tables and query behaviour. When it is unset, the app SHALL use `DATABASE_URL` exactly as before.

#### Scenario: Offline run
- **WHEN** the app or a test starts with `DB_DRIVER=pglite` and no `DATABASE_URL`
- **THEN** uploads, replies, ticks and close all work and their data can be read back

#### Scenario: Production unchanged
- **WHEN** `DB_DRIVER` is unset
- **THEN** the app connects with `DATABASE_URL` and fails with "DATABASE_URL is not set" when it is missing, as today

### Requirement: Test isolation
Tests SHALL be able to reset the in-process database to empty between tests so no test sees another test's events, guests, messages or alerts.

#### Scenario: Reset between tests
- **WHEN** one test uploads event EV-01 and the next test uploads EV-01 again after a reset
- **THEN** the second upload succeeds

### Requirement: Configurable Gemini endpoint
The reply reader, dietary grouper and clarification writer SHALL send requests to `GEMINI_BASE_URL` when it is set, and to Google's endpoint otherwise, with the same request and response format.

#### Scenario: Fake Gemini
- **WHEN** `GEMINI_BASE_URL` points at a local fake server that returns a scripted reading
- **THEN** the app records that reading for the reply with source `gemini`

#### Scenario: Gemini down
- **WHEN** the configured endpoint returns HTTP 500
- **THEN** the reply is still recorded using the keyword fallback reader with source `fallback`

### Requirement: Test-only clock advance
When `ENABLE_TEST_ROUTES=1`, the app SHALL expose `POST /api/test/advance` taking an event id and a number of minutes, which moves that event's stored times back by that many minutes and then runs one tick, so reminders and close behave as if that time had passed.

#### Scenario: Advance past close
- **WHEN** a test posts `{ eventId: "EV-01", minutes: 11 }` for an event with a 10-minute window
- **THEN** the event is closed and the host's Final headcount email is in the outbox

#### Scenario: Advance one gap
- **WHEN** a test advances an event by exactly one reminder gap
- **THEN** each silent guest has one reminder in the outbox and replied guests have none

### Requirement: Test seams are off in production
The test-only route SHALL answer 404 and change nothing unless `ENABLE_TEST_ROUTES=1`. None of the seams SHALL be enabled by default or by any production configuration.

#### Scenario: Route disabled
- **WHEN** `ENABLE_TEST_ROUTES` is unset and a client posts to `/api/test/advance`
- **THEN** the response is 404 and no stored times change

### Requirement: No real email in tests
Test runs SHALL leave `RESEND_API_KEY` unset so every outbound email is stored in the outbox with delivery `not_delivered` and nothing leaves the machine.

#### Scenario: Outbox is the evidence
- **WHEN** a test triggers invitations
- **THEN** each invitation can be read back from the stored outbox with its recipient, subject and body, and no network call to an email provider is made
