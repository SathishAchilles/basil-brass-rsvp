# Spec Delta

## Purpose

Turns the Basil & Brass case into a runnable rubric: a fixed catalogue of weighted criteria, automated tests that supply evidence for each one, and a command that reports a score out of 100 with the reasons for every lost point.

## ADDED Requirements

### Requirement: Criteria catalogue
The rubric SHALL define exactly 12 criteria, R01 to R12, whose points total 100. Each criterion SHALL record an id, a title, its points, a kind (`R` for required by the case, `D` for a design choice), and the case sentence or code location it comes from.

#### Scenario: Catalogue totals 100
- **WHEN** the rubric catalogue is loaded
- **THEN** it contains ids R01..R12 exactly once each and their points sum to 100

#### Scenario: Catalogue content
- **WHEN** the catalogue is printed
- **THEN** it lists these criteria and points: R01 rejected file tells the host and sends nothing to guests (10); R02 one invitation per guest asking attendance, plus-ones and dietary needs (6); R03 reminders after the event's gap, at most two, none at or after close, and the window closes within two hours of upload (10); R04 declined or stop-contact guests are never emailed again (10); R05 a maybe or unclear reply gets exactly one clarification and still-unclear counts as not attending (8); R06 plus-ones take seats and seated people never exceed capacity (10); R07 over capacity VIPs are seated first, then reply order, and waitlisted guests are told (10); R08 a VIP with no reply at close is excluded from the headcount and a separate `ESCALATION [Gxxx]` email reaches the host at close (8); R09 exactly one Final headcount email with exact guest lines, total and dietary counts (12); R10 every outbound subject starts with `[EV-xx]` (5); R11 no email ever goes to an address that is not a guest or the host (5); R12 guest text is treated as data, the reader falls back when Gemini fails, and repeating close or tick never double-sends (6)

### Requirement: Tests carry criterion tags
A test SHALL count as evidence for a criterion only when its full title contains that criterion's tag in square brackets, for example `[R04]`. A test MAY carry several tags. Untagged tests SHALL NOT affect the score.

#### Scenario: Tagged test counted
- **WHEN** a passing test is titled `[R04] declined guest gets no reminder`
- **THEN** it is counted as passing evidence for R04 only

#### Scenario: Multi-tag test
- **WHEN** a failing test is titled `[R10][R11] outbound sweep`
- **THEN** both R10 and R11 are marked as having a failing test

### Requirement: Scoring rule
A criterion SHALL earn its full points only when it has at least one tagged test and every tagged test across both suites passed. Otherwise it SHALL earn zero. Skipped, pending or missing tests SHALL count as not passed.

#### Scenario: All evidence passes
- **WHEN** every test tagged `[R06]` passed
- **THEN** R06 earns 10 points

#### Scenario: One failure loses the criterion
- **WHEN** four `[R09]` tests passed and one failed
- **THEN** R09 earns 0 points and the report names the failing test

#### Scenario: No evidence
- **WHEN** no test is tagged `[R02]`
- **THEN** R02 earns 0 points and the report says "no evidence"

### Requirement: Single rubric command
The project SHALL provide `npm run rubric`, which runs the unit suite and the Playwright suite, then prints one row per criterion (id, kind, title, points earned of possible, passed/total tests) followed by the total out of 100 and, for each lost criterion, the titles of its failing or missing tests.

#### Scenario: Report printed
- **WHEN** a developer runs `npm run rubric` on a machine with dependencies and the Playwright browser installed
- **THEN** both suites run without network access and the terminal shows 12 criterion rows and a line `Total: <n> / 100`

#### Scenario: A suite crashes
- **WHEN** one suite fails to start or produce its results file
- **THEN** the report still prints, every criterion that depended on that suite earns 0, and the report states which suite produced no results

### Requirement: Exit status
`npm run rubric` SHALL exit 0 after printing the report unless `--min <n>` is given, in which case it SHALL exit non-zero when the total is below `n`.

#### Scenario: Threshold not met
- **WHEN** `npm run rubric -- --min 100` scores 85
- **THEN** the command exits with a non-zero status after printing the report

### Requirement: Ambiguous case points accept every reading
Where the case allows more than one behaviour, the tagged tests SHALL accept each allowed behaviour and SHALL NOT penalise a documented design choice.

#### Scenario: Still unclear after clarification
- **WHEN** a guest stays unclear after the one clarification and the window closes
- **THEN** the R05 test accepts a final line of either `NO_REPLY | 0` or `DECLINED | 0`

#### Scenario: Large party held for the host
- **WHEN** R06 and R07 tests set up over-capacity scenarios
- **THEN** they use parties of at most four plus-ones, so the over-four host-review rule does not decide the result
